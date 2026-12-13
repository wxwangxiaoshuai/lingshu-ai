import { asc, eq } from 'drizzle-orm';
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
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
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
  readonly status: 'PLANNED' | 'DISPATCHED' | 'COMPLETED';
  readonly recoveryPolicy?: ToolRecoveryPolicy | null;
  readonly billingHoldId?: string | null;
  readonly toolCallId?: string | null;
  readonly toolName?: string | null;
  readonly waitKind?: string | null;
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
};
