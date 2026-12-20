import { eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  AppError,
  type AgentThreadId,
  type AgentTurnId,
  type AgentTurnStatus,
  type FileId,
  type PendingSteerItem,
  type TenantId,
  type TurnInputSegment,
  type UserId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentLedgerEntries, agentThreads, agentTurns, type AgentTurnRow } from '../schema/agent-durable.js';

export interface TurnControlSnapshot {
  readonly cancelRequested: boolean;
  readonly paused: boolean;
  readonly consumedSteers: readonly PendingSteerItem[];
}

export interface ResumeTurnTxResult {
  readonly turnStatus: AgentTurnStatus;
  readonly resumed: boolean;
  readonly shouldPublishWake: boolean;
}

/** 运行中控制面原子仓储方法（供 agentTurnRepository 聚合导出，调用方在同事务内先锁 Turn） */
export const agentTurnControlOps = {
  async findByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<AgentTurnRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentTurns, eq(agentTurns.id, turnId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 幂等追加 Steer 纠偏指令（按 steerId 去重，返回是否幂等重放） */
  async appendPendingSteer(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    item: PendingSteerItem,
    now: Date = new Date(),
  ): Promise<{ readonly idempotentReplay: boolean; readonly turnStatus: AgentTurnStatus } | null> {
    const scope = createTenantScope(tx, tenantId);
    const turn = await this.findByIdForUpdate(tx, tenantId, turnId);
    if (!turn) return null;

    const existing = Array.isArray(turn.pendingSteersJson) ? turn.pendingSteersJson : [];
    if (existing.some((s) => s.steerId === item.steerId)) {
      return { idempotentReplay: true, turnStatus: turn.status };
    }

    await scope.update(
      agentTurns,
      {
        pendingSteersJson: [...existing, item],
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
    return { idempotentReplay: false, turnStatus: turn.status };
  },

  /** Step 边界原子读取控制状态并消费 pending_steers_json（校验 fencingToken 防脑裂） */
  async consumePendingSteersFenced(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly turnId: AgentTurnId; readonly fencingToken: number; readonly now?: Date },
  ): Promise<TurnControlSnapshot | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const rows = await scope
      .selectFrom(
        agentTurns,
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
      )
      .for('update')
      .limit(1);
    const turn = rows[0];
    if (!turn) return null;

    const cancelRequested = turn.cancelRequestedAt !== null || turn.status === 'CANCELLING' || turn.status === 'CANCELLED';
    const paused = turn.pausedAt !== null || turn.status === 'PAUSED';
    const steers = Array.isArray(turn.pendingSteersJson) ? turn.pendingSteersJson : [];

    // 仅在未取消且未暂停且存在 Steer 时原子清空
    if (!cancelRequested && !paused && steers.length > 0) {
      await scope.update(
        agentTurns,
        { pendingSteersJson: [], updatedAt: now },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.leaseFencingToken, input.fencingToken),
      );
      return { cancelRequested: false, paused: false, consumedSteers: steers };
    }

    return { cancelRequested, paused, consumedSteers: [] };
  },

  /** 标记 Turn 暂停：QUEUED/WAITING 直接转 PAUSED，RUNNING 置 pausedAt 待 Step 边界安全暂停 */
  async markPaused(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    currentStatus: AgentTurnStatus,
    now: Date = new Date(),
  ): Promise<AgentTurnStatus> {
    const scope = createTenantScope(tx, tenantId);
    const nextStatus: AgentTurnStatus = currentStatus === 'RUNNING' ? 'RUNNING' : 'PAUSED';
    await scope.update(
      agentTurns,
      {
        status: nextStatus,
        pausedAt: now,
        ...(nextStatus === 'PAUSED' ? { leaseOwner: null, leaseExpiresAt: null } : {}),
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
    return nextStatus;
  },

  /** 清除暂停标记：若 Turn 为 PAUSED 或携带 pausedAt 的 WAITING，检查未决账本后转 QUEUED 唤醒或保持 WAITING */
  async clearPausedAndMaybeQueue(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    currentStatus: AgentTurnStatus,
    now: Date = new Date(),
  ): Promise<ResumeTurnTxResult> {
    const scope = createTenantScope(tx, tenantId);
    if (currentStatus === 'RUNNING') {
      await scope.update(agentTurns, { pausedAt: null, updatedAt: now }, eq(agentTurns.id, turnId));
      return { turnStatus: 'RUNNING', resumed: true, shouldPublishWake: false };
    }
    if (currentStatus !== 'PAUSED' && currentStatus !== 'WAITING') {
      return { turnStatus: currentStatus, resumed: false, shouldPublishWake: false };
    }
    if (currentStatus === 'WAITING') {
      const locked = await this.findByIdForUpdate(tx, tenantId, turnId);
      if (!locked || locked.pausedAt === null) {
        return { turnStatus: 'WAITING', resumed: false, shouldPublishWake: false };
      }
    }

    const pendingWaits = await scope.selectFrom(
      agentLedgerEntries,
      eq(agentLedgerEntries.turnId, turnId),
      inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
    );
    if (pendingWaits.length > 0) {
      await scope.update(
        agentTurns,
        { status: 'WAITING', pausedAt: null, updatedAt: now },
        eq(agentTurns.id, turnId),
      );
      return { turnStatus: 'WAITING', resumed: true, shouldPublishWake: false };
    }

    await scope.update(
      agentTurns,
      {
        status: 'QUEUED',
        pausedAt: null,
        scheduledAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
    return { turnStatus: 'QUEUED', resumed: true, shouldPublishWake: true };
  },

  /** 置 CANCELLING 并递增 fencingToken，从源头剥夺在途旧 Worker 写权限（P0-3） */
  async markCancelling(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      agentTurns,
      {
        status: 'CANCELLING',
        cancelRequestedAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
  },

  /** 置 CANCELLED 并递增 fencingToken，剥夺旧 Worker 写权限并记录 finishedAt（P0-3） */
  async markCancelled(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      agentTurns,
      {
        status: 'CANCELLED',
        cancelRequestedAt: now,
        leaseOwner: null,
        leaseExpiresAt: null,
        leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
        finishedAt: now,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
  },

  /** CANCELLING 30s 取消核实超时降级为 NEEDS_RECONCILE 时，将 Turn 明确转为 WAITING 并释放租约 */
  async markWaitingForReconcile(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      agentTurns,
      {
        status: 'WAITING',
        pausedAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
  },

  /** 等人工类等待超时等确定性收口：直接置 COMPLETED（零 LLM 推理）并清空租约 */
  async markCompletedDeterministically(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      agentTurns,
      {
        status: 'COMPLETED',
        leaseOwner: null,
        leaseExpiresAt: null,
        leaseFencingToken: sql`${agentTurns.leaseFencingToken} + 1`,
        finishedAt: now,
        updatedAt: now,
      },
      eq(agentTurns.id, turnId),
    );
  },

  /** 编辑工作台未认领排队消息（仅 status='QUEUED' AND leaseOwner IS NULL） */
  async editQueuedTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    input: {
      readonly text: string;
      readonly fileIds?: readonly FileId[];
      readonly triggeredBy: UserId;
      readonly clientRequestId: string;
      readonly now?: Date;
    },
  ): Promise<AgentTurnRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const segment: TurnInputSegment = {
      clientRequestId: input.clientRequestId,
      content: input.text,
      fileIds: input.fileIds ? [...input.fileIds] : [],
      receivedAtIso: now.toISOString(),
      triggeredBy: input.triggeredBy,
    };
    const rows = await scope
      .update(
        agentTurns,
        {
          inputSegmentsJson: [segment],
          totalInputChars: input.text.length,
          updatedAt: now,
        },
        eq(agentTurns.id, turnId),
        eq(agentTurns.status, 'QUEUED'),
        isNull(agentTurns.leaseOwner),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 撤回未认领排队消息（工作台与私域均允许，置 CANCELLED + coalesceSealed = true） */
  async withdrawQueuedTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentTurns,
        {
          status: 'CANCELLED',
          coalesceSealed: true,
          cancelRequestedAt: now,
          finishedAt: now,
          updatedAt: now,
        },
        eq(agentTurns.id, turnId),
        eq(agentTurns.status, 'QUEUED'),
        isNull(agentTurns.leaseOwner),
      )
      .returning({ id: agentTurns.id });
    return rows.length === 1;
  },

  /** 失败 Turn 原位重置为 QUEUED（清空失败态与毒丸计数，并同步维护 agent_threads.activeTurnId） */
  async resetFailedTurnToQueued(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly turnId: AgentTurnId; readonly threadId: AgentThreadId; readonly now: Date },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    const [updated] = await scope
      .update(
        agentTurns,
        {
          status: 'QUEUED',
          errorCode: null,
          finishedAt: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          retryCount: 0,
          scheduledAt: input.now,
          updatedAt: input.now,
        },
        eq(agentTurns.id, input.turnId),
        eq(agentTurns.status, 'FAILED'),
      )
      .returning({ id: agentTurns.id });
    if (!updated) {
      throw AppError.of({
        code: 'TURN_NOT_RETRYABLE',
        httpStatus: 409,
        message: '该轮次状态已变化，无法重试',
      });
    }

    await scope.update(
      agentThreads,
      { activeTurnId: input.turnId, updatedAt: input.now },
      eq(agentThreads.id, input.threadId),
      isNull(agentThreads.activeTurnId),
    );
  },
};
