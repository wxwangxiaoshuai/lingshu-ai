import { and, asc, desc, eq, inArray, isNotNull, lte, or, sql } from 'drizzle-orm';
import {
  IdFactory,
  type AgentLedgerEntryId,
  type AgentLedgerEntryKind,
  type AgentLedgerEntryStatus,
  type AgentRunId,
  type AgentThreadId,
  type AgentTurnId,
  type SessionId,
  type TenantId,
  type ToolRecoveryPolicy,
  type WaitKind,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentLedgerEntries, type AgentLedgerEntryRow } from '../schema/agent-durable.js';

export type { AgentLedgerEntryRow };

export interface CreateLedgerEntryInput {
  readonly id?: AgentLedgerEntryId;
  readonly sessionId: SessionId;
  readonly threadId: AgentThreadId;
  readonly turnId: AgentTurnId;
  readonly originRunId: AgentRunId;
  readonly stepSeq: number;
  readonly entryKind: AgentLedgerEntryKind;
  readonly idempotencyKey: string;
  readonly status: 'PLANNED' | 'DISPATCHED' | 'WAITING' | 'COMPLETED';
  readonly recoveryPolicy?: ToolRecoveryPolicy | null;
  readonly billingHoldId?: string | null;
  readonly toolCallId?: string | null;
  readonly toolName?: string | null;
  readonly waitKind?: WaitKind | null;
  readonly signalKey?: string | null;
  readonly deadlineAt?: Date | null;
  readonly inputHash?: string | null;
  readonly inputJson?: Record<string, unknown> | null;
  readonly resultJson?: Record<string, unknown> | null;
  readonly evidenceRefsJson?: Record<string, unknown> | null;
  readonly appliedAtEventSeq?: number | null;
  readonly now?: Date;
}

export interface UpdateLedgerEntryMutation {
  readonly entryId: AgentLedgerEntryId;
  readonly status?: AgentLedgerEntryStatus;
  readonly billingHoldId?: string | null;
  readonly waitKind?: WaitKind | null;
  readonly signalKey?: string | null;
  readonly deadlineAt?: Date | null;
  readonly resultJson?: Record<string, unknown> | null;
  readonly evidenceRefsJson?: Record<string, unknown> | null;
  readonly appliedAtEventSeq?: number | null;
  readonly now?: Date;
}

export const agentLedgerRepository = {
  /** 创建账本条目（若 idempotencyKey 已存在则幂等返回原记录） */
  async createPlannedOrDispatched(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateLedgerEntryInput,
  ): Promise<AgentLedgerEntryRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const id = input.id ?? IdFactory.agentLedgerEntry();

    const inserted = await scope.tx
      .insert(agentLedgerEntries)
      .values({
        id,
        tenantId,
        sessionId: input.sessionId,
        threadId: input.threadId,
        turnId: input.turnId,
        originRunId: input.originRunId,
        stepSeq: input.stepSeq,
        entryKind: input.entryKind,
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        recoveryPolicy: input.recoveryPolicy ?? null,
        billingHoldId: input.billingHoldId ?? null,
        toolCallId: input.toolCallId ?? null,
        toolName: input.toolName ?? null,
        waitKind: input.waitKind ?? null,
        signalKey: input.signalKey ?? null,
        deadlineAt: input.deadlineAt ?? null,
        inputHash: input.inputHash ?? null,
        inputJson: input.inputJson ?? null,
        resultJson: input.resultJson ?? null,
        evidenceRefsJson: input.evidenceRefsJson ?? null,
        appliedAtEventSeq: input.appliedAtEventSeq ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) return inserted[0];

    const existing = await this.findByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (!existing) {
      throw new Error(`账本幂等插入回查失败: idempotencyKey=${input.idempotencyKey}`);
    }
    return existing;
  },

  /** 更新账本状态/结果/事件应用游标（调用方须在同一事务内前置完成 Turn Fencing 校验） */
  async applyMutation(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpdateLedgerEntryMutation,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const setValues: Partial<typeof agentLedgerEntries.$inferInsert> = { updatedAt: now };
    if (input.status !== undefined) setValues.status = input.status;
    if (input.billingHoldId !== undefined) setValues.billingHoldId = input.billingHoldId;
    if (input.waitKind !== undefined) setValues.waitKind = input.waitKind;
    if (input.signalKey !== undefined) setValues.signalKey = input.signalKey;
    if (input.deadlineAt !== undefined) setValues.deadlineAt = input.deadlineAt;
    if (input.resultJson !== undefined) setValues.resultJson = input.resultJson;
    if (input.evidenceRefsJson !== undefined) setValues.evidenceRefsJson = input.evidenceRefsJson;
    if (input.appliedAtEventSeq !== undefined) setValues.appliedAtEventSeq = input.appliedAtEventSeq;

    const rows = await scope
      .update(agentLedgerEntries, setValues, eq(agentLedgerEntries.id, input.entryId))
      .returning();
    return rows[0] ?? null;
  },

  async findByTurnId(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<AgentLedgerEntryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.turnId, turnId))
      .orderBy(asc(agentLedgerEntries.stepSeq), asc(agentLedgerEntries.createdAt));
  },

  async findByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: AgentLedgerEntryId,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.id, entryId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: AgentLedgerEntryId,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.id, entryId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  /** 租户侧批量按 ID 查询账本条目（供会话快照批量水合 media_generation，严禁循环单查） */
  async findByIds(
    tx: TenantTx,
    tenantId: TenantId,
    ids: readonly AgentLedgerEntryId[],
  ): Promise<AgentLedgerEntryRow[]> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(agentLedgerEntries, inArray(agentLedgerEntries.id, uniqueIds));
  },

  async findBySignalKey(
    tx: TenantTx,
    tenantId: TenantId,
    signalKey: string,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentLedgerEntries, eq(agentLedgerEntries.signalKey, signalKey))
      .orderBy(desc(agentLedgerEntries.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 平台级按 executionId 定位账本（供免登录 Webhook 验签前定位租户归属，严格 PlatformTx） */
  async findByIdPlatform(
    tx: PlatformTx,
    entryId: AgentLedgerEntryId,
  ): Promise<AgentLedgerEntryRow | null> {
    const rows = await tx
      .select()
      .from(agentLedgerEntries)
      .where(eq(agentLedgerEntries.id, entryId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 统一 Wait Deadline 守护跨租户扫描到期账本（命中 idx_agent_ledger_deadline 部分索引） */
  async listOverdueWaitEntriesPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 200,
  ): Promise<AgentLedgerEntryRow[]> {
    return tx
      .select()
      .from(agentLedgerEntries)
      .where(
        and(
          inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
          isNotNull(agentLedgerEntries.deadlineAt),
          lte(agentLedgerEntries.deadlineAt, now),
        ),
      )
      .orderBy(asc(agentLedgerEntries.deadlineAt))
      .limit(Math.max(1, Math.min(500, limit)));
  },

  /** 查询同 Turn 下所有在途异步 Hands 账本 */
  async listActiveHandsByTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<AgentLedgerEntryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      agentLedgerEntries,
      eq(agentLedgerEntries.turnId, turnId),
      inArray(agentLedgerEntries.status, ['DISPATCHED', 'WAITING']),
      eq(agentLedgerEntries.waitKind, 'ASYNC_TOOL_HANDS'),
    );
  },

  /** Cancel 进入 CANCELLING 时收紧在途 Hands 账本 deadline_at 至 30s 上限 */
  async tightenHandsDeadlinesForCancel(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    deadlineAt: Date,
    now: Date = new Date(),
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const deadlineIso = deadlineAt.toISOString();
    const rows = await scope
      .update(
        agentLedgerEntries,
        {
          deadlineAt: sql`LEAST(COALESCE(${agentLedgerEntries.deadlineAt}, ${deadlineIso}::timestamptz), ${deadlineIso}::timestamptz)`,
          updatedAt: now,
        },
        eq(agentLedgerEntries.turnId, turnId),
        inArray(agentLedgerEntries.status, ['DISPATCHED', 'WAITING']),
        eq(agentLedgerEntries.waitKind, 'ASYNC_TOOL_HANDS'),
      )
      .returning({ id: agentLedgerEntries.id });
    return rows.length;
  },

  /**
   * 仅在账本仍处于 WAITING 时更新截止时间，并可选清除 evidence_refs_json 中的 desktopOfflineQueued 标记
   * （供桌面端离线任务上线 ack 收紧超时与 NEED_HUMAN 暂停延展复用）
   */
  async updateWaitDeadlineIfWaiting(
    tx: TenantTx,
    tenantId: TenantId,
    entryId: AgentLedgerEntryId,
    deadlineAt: Date,
    opts?: { readonly clearDesktopOfflineQueued?: boolean; readonly now?: Date },
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const now = opts?.now ?? new Date();
    const setValues: Record<string, unknown> = {
      deadlineAt,
      updatedAt: now,
    };
    if (opts?.clearDesktopOfflineQueued) {
      setValues.evidenceRefsJson = sql`COALESCE(${agentLedgerEntries.evidenceRefsJson}, '{}'::jsonb) - 'desktopOfflineQueued'`;
    }
    const rows = await scope
      .update(
        agentLedgerEntries,
        setValues,
        eq(agentLedgerEntries.id, entryId),
        eq(agentLedgerEntries.status, 'WAITING'),
      )
      .returning({ id: agentLedgerEntries.id });
    return rows.length > 0;
  },

  /** 取消 Turn 时收敛所有非 Hands 的 WAITING/NEEDS_RECONCILE 账本，返回需事务外释放的 Hold 列表 */
  async cancelWaitingByTurnId(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<Array<{ readonly entryId: AgentLedgerEntryId; readonly holdId: string }>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        agentLedgerEntries,
        {
          status: 'CANCELLED',
          deadlineAt: null,
          updatedAt: now,
        },
        eq(agentLedgerEntries.turnId, turnId),
        inArray(agentLedgerEntries.status, ['WAITING', 'NEEDS_RECONCILE']),
      )
      .returning({ id: agentLedgerEntries.id, billingHoldId: agentLedgerEntries.billingHoldId });
    return rows
      .filter((r) => typeof r.billingHoldId === 'string' && r.billingHoldId.length > 0)
      .map((r) => ({ entryId: r.id as AgentLedgerEntryId, holdId: r.billingHoldId! }));
  },

  /** 查询会话下所有异常核实相关账本（含待核实与已落盘 reconcileDecision 的历史条目，供快照回放合并终态） */
  async listReconcileEntriesBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<AgentLedgerEntryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.sessionId, sessionId),
        or(
          eq(agentLedgerEntries.waitKind, 'MANUAL_RECONCILE'),
          eq(agentLedgerEntries.status, 'NEEDS_RECONCILE'),
          sql`${agentLedgerEntries.resultJson} ? 'reconcileDecision'`,
        )!,
      )
      .orderBy(desc(agentLedgerEntries.updatedAt));
  },

  /** 统计同一父 Turn 下在途的 DELEGATION 账本数（并发上限 5 校验） */
  async countActiveDelegationsInTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<number> {
    const rows = await this.listActiveDelegationsByTurn(tx, tenantId, turnId);
    return rows.length;
  },

  /** 查询同一父 Turn 下在途的 DELEGATION 账本（供级联取消与并发校验） */
  async listActiveDelegationsByTurn(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
  ): Promise<AgentLedgerEntryRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.turnId, turnId),
        eq(agentLedgerEntries.entryKind, 'DELEGATION'),
        inArray(agentLedgerEntries.status, ['PLANNED', 'DISPATCHED', 'WAITING']),
      )
      .orderBy(asc(agentLedgerEntries.createdAt));
  },

  /** 按 delegationId 定位父 DELEGATION 账本条目 */
  async findDelegationByDelegationId(
    tx: TenantTx,
    tenantId: TenantId,
    delegationId: string,
  ): Promise<AgentLedgerEntryRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        agentLedgerEntries,
        eq(agentLedgerEntries.entryKind, 'DELEGATION'),
        sql`${agentLedgerEntries.inputJson}->>'delegationId' = ${delegationId}`,
      )
      .orderBy(desc(agentLedgerEntries.createdAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 子 Thread 触发 HITL/OAuth 审批时，同事务顺延父 DELEGATION 账本 deadlineAt（取两者较大值） */
  async extendParentDelegationDeadline(
    tx: TenantTx,
    tenantId: TenantId,
    delegationId: string,
    newDeadlineAt: Date,
    now: Date = new Date(),
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const newIso = newDeadlineAt.toISOString();
    const rows = await scope
      .update(
        agentLedgerEntries,
        {
          deadlineAt: sql`GREATEST(COALESCE(${agentLedgerEntries.deadlineAt}, ${newIso}::timestamptz), ${newIso}::timestamptz)`,
          updatedAt: now,
        },
        eq(agentLedgerEntries.entryKind, 'DELEGATION'),
        sql`${agentLedgerEntries.inputJson}->>'delegationId' = ${delegationId}`,
        inArray(agentLedgerEntries.status, ['DISPATCHED', 'WAITING']),
      )
      .returning({ id: agentLedgerEntries.id });
    return rows.length > 0;
  },
};
