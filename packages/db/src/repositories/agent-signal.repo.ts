import { desc, eq, inArray } from 'drizzle-orm';
import type {
  AgentLedgerEntryId,
  AgentRunId,
  AgentThreadId,
  AgentTurnId,
  AgentTurnStatus,
  SessionId,
  TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentLedgerEntries, agentTurns } from '../schema/agent-durable.js';

export interface SignalTurnInput {
  readonly signalKey: string;
  readonly idempotencyKey: string;
  /** 目标账本态：正常完成 COMPLETED / 失败或超时 FAILED / 取消 CANCELLED / 重放 DISPATCHED(仅 RETRY) */
  readonly targetStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'DISPATCHED';
  readonly resultJson?: Record<string, unknown> | null;
  readonly evidenceRefsJson?: Record<string, unknown> | null;
  /** RETRY 重放时清空等待元信息，避免重复被 Deadline 扫到 */
  readonly clearWaitMeta?: boolean;
  readonly now?: Date;
}

export interface SignalTurnResult {
  readonly applied: boolean;
  readonly idempotentReplay: boolean;
  readonly reason?: 'NOT_FOUND' | 'ALREADY_RESOLVED';
  readonly turnId?: AgentTurnId;
  readonly sessionId?: SessionId;
  readonly threadId?: AgentThreadId;
  readonly runId?: AgentRunId | null;
  readonly entryId?: AgentLedgerEntryId;
  readonly turnStatus?: AgentTurnStatus;
  /** 仅当事务内成功将 Turn 置 QUEUED 时为 true；调用方必须在事务提交后发布 Redis turn_wake */
  readonly shouldPublishWake: boolean;
}

export const agentSignalRepository = {
  /**
   * 统一信号唤醒原语（TenantTx，显式必填 tenantId）：
   * 固定锁序：先 FOR UPDATE agent_turns(turnId)，再 FOR UPDATE agent_ledger_entries(entryId)
   * 与控制面（Cancel/Pause/Resume）保持完全一致的锁序，彻底消除并发死锁（D2）。
   */
  async signalTurn(
    tx: TenantTx,
    tenantId: TenantId,
    input: SignalTurnInput,
  ): Promise<SignalTurnResult> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();

    // Step 1: 轻查定位 entryId 与 turnId（命中 idx_agent_ledger_tenant_signal）
    const located = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.signalKey, input.signalKey))
      .orderBy(desc(agentLedgerEntries.createdAt))
      .limit(1);
    const hint = located[0];
    if (!hint) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 2: 固定锁序 1 —— 先锁 Turn 行
    const lockedTurns = await scope
      .selectFrom(agentTurns, eq(agentTurns.id, hint.turnId))
      .for('update')
      .limit(1);
    const turn = lockedTurns[0];
    if (!turn) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 3: 固定锁序 2 —— 再锁 Ledger 行
    const lockedEntries = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.id, hint.id))
      .for('update')
      .limit(1);
    const entry = lockedEntries[0];
    if (!entry) {
      return { applied: false, idempotentReplay: false, reason: 'NOT_FOUND', shouldPublishWake: false };
    }

    // Step 4: 按 (tenantId, ledgerEntryId, idempotencyKey) 校验幂等（支持 RETRY 复用原 executionId 后再收新信号）
    const baseMeta = {
      turnId: turn.id as AgentTurnId,
      sessionId: turn.sessionId as SessionId,
      threadId: turn.threadId as AgentThreadId,
      runId: (entry.originRunId as AgentRunId | null) ?? null,
      entryId: entry.id as AgentLedgerEntryId,
    };
    const consumedKeys = Array.isArray(entry.signalIdemKeysJson) ? entry.signalIdemKeysJson : [];
    if (consumedKeys.includes(input.idempotencyKey)) {
      return {
        applied: false,
        idempotentReplay: true,
        ...baseMeta,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    if (entry.status !== 'WAITING' && entry.status !== 'NEEDS_RECONCILE') {
      return {
        applied: false,
        idempotentReplay: false,
        reason: 'ALREADY_RESOLVED',
        ...baseMeta,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    // Step 5: 推进账本状态并记录已消费幂等键
    const nextIdemKeys = [...consumedKeys, input.idempotencyKey];
    await scope.update(
      agentLedgerEntries,
      {
        status: input.targetStatus,
        signalIdemKeysJson: nextIdemKeys,
        ...(input.resultJson !== undefined ? { resultJson: input.resultJson } : {}),
        ...(input.evidenceRefsJson !== undefined ? { evidenceRefsJson: input.evidenceRefsJson } : {}),
        ...(input.clearWaitMeta ? { waitKind: null, signalKey: null, deadlineAt: null } : {}),
        updatedAt: now,
      },
      eq(agentLedgerEntries.id, entry.id),
    );

    // Step 6: 判定同 Turn 同 stepSeq 是否仍有未决等待项
    const pendingInStep = await scope.selectFrom(
      agentLedgerEntries,
      eq(agentLedgerEntries.turnId, turn.id),
      eq(agentLedgerEntries.stepSeq, entry.stepSeq),
      inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
    );

    // 分支 A: Turn 处于 CANCELLING，检查全 Turn 是否已无任何在途 Hands/核实项 -> 自动收敛 CANCELLED
    if (turn.status === 'CANCELLING') {
      const remainingInTurn = await scope.selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.turnId, turn.id),
        inArray(agentLedgerEntries.status, ['DISPATCHED', 'WAITING', 'NEEDS_RECONCILE']),
      );
      if (remainingInTurn.length === 0) {
        await scope.update(
          agentTurns,
          { status: 'CANCELLED', leaseOwner: null, leaseExpiresAt: null, finishedAt: now, updatedAt: now },
          eq(agentTurns.id, turn.id),
        );
        return {
          applied: true,
          idempotentReplay: false,
          ...baseMeta,
          turnStatus: 'CANCELLED',
          shouldPublishWake: false,
        };
      }
      return {
        applied: true,
        idempotentReplay: false,
        ...baseMeta,
        turnStatus: 'CANCELLING',
        shouldPublishWake: false,
      };
    }

    // 分支 B: Turn 处于 PAUSED（BR-06）或仍有同批等待项 -> 仅入账，不唤醒
    if (
      turn.status !== 'WAITING' ||
      turn.pausedAt !== null ||
      turn.cancelRequestedAt !== null ||
      pendingInStep.length > 0
    ) {
      return {
        applied: true,
        idempotentReplay: false,
        ...baseMeta,
        turnStatus: turn.status,
        shouldPublishWake: false,
      };
    }

    // 分支 C: 同批所有必等项齐备且未暂停/取消 -> 原子置 QUEUED，返回唤醒标志
    await scope.update(
      agentTurns,
      {
        status: 'QUEUED',
        scheduledAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
      eq(agentTurns.id, turn.id),
    );
    return {
      applied: true,
      idempotentReplay: false,
      ...baseMeta,
      turnStatus: 'QUEUED',
      shouldPublishWake: true,
    };
  },
};
