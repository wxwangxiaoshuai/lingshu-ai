import { and, asc, desc, eq, inArray, lte, or } from 'drizzle-orm';
import {
  IdFactory,
  type AgentThreadId,
  type AgentTurnId,
  type HandoffId,
  type HandoffStatus,
  type HandoffType,
  type HitlApprovalId,
  type SessionId,
  type StoreId,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { agentHandoffs, type AgentHandoffRow } from '../schema/agent-durable.js';

export type { AgentHandoffRow };

export interface CreateAgentHandoffInput {
  readonly id?: HandoffId;
  readonly storeId?: StoreId | null;
  readonly bizEntityType?: string | null;
  readonly bizEntityId?: string | null;
  readonly sourceSessionId?: SessionId | null;
  readonly sourceThreadId?: AgentThreadId | null;
  readonly sourceTurnId?: AgentTurnId | null;
  readonly targetSessionId?: SessionId | null;
  readonly targetThreadId?: AgentThreadId | null;
  readonly rootSessionId?: SessionId | null;
  readonly parentHandoffId?: HandoffId | null;
  readonly rootTraceId: TraceId;
  readonly handoffType: HandoffType;
  readonly status: HandoffStatus;
  readonly hopCount: number;
  readonly visitedAgentsJson: readonly string[];
  readonly fromAgentCode: string;
  readonly toAgentCode: string;
  readonly triggeredBy: UserId;
  readonly approvalId?: HitlApprovalId | null;
  readonly idempotencyKey: string;
  readonly packetJson: Record<string, unknown>;
  readonly outcomeJson?: Record<string, unknown> | null;
  readonly expiresAt: Date;
  readonly now?: Date;
}

export interface TransitionHandoffInput {
  readonly handoffId: HandoffId;
  readonly status: HandoffStatus;
  readonly targetSessionId?: SessionId | null;
  readonly targetThreadId?: AgentThreadId | null;
  readonly approvalId?: HitlApprovalId | null;
  readonly outcomeJson?: Record<string, unknown> | null;
  readonly acceptedAt?: Date | null;
  readonly completedAt?: Date | null;
  readonly now?: Date;
}

/** 跨会话 9 态防环交接仓储（租户侧强制 TenantTx + tenantId；管理端/扫表严格 *Platform + PlatformTx） */
export const agentHandoffRepository = {
  async create(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateAgentHandoffInput,
  ): Promise<AgentHandoffRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const id = input.id ?? IdFactory.handoff();

    const inserted = await scope.tx
      .insert(agentHandoffs)
      .values({
        id,
        tenantId,
        storeId: input.storeId ?? null,
        bizEntityType: input.bizEntityType ?? null,
        bizEntityId: input.bizEntityId ?? null,
        sourceSessionId: input.sourceSessionId ?? null,
        sourceThreadId: input.sourceThreadId ?? null,
        sourceTurnId: input.sourceTurnId ?? null,
        targetSessionId: input.targetSessionId ?? null,
        targetThreadId: input.targetThreadId ?? null,
        rootSessionId: input.rootSessionId ?? null,
        parentHandoffId: input.parentHandoffId ?? null,
        rootTraceId: input.rootTraceId,
        handoffType: input.handoffType,
        status: input.status,
        hopCount: input.hopCount,
        visitedAgentsJson: [...input.visitedAgentsJson],
        fromAgentCode: input.fromAgentCode,
        toAgentCode: input.toAgentCode,
        triggeredBy: input.triggeredBy,
        approvalId: input.approvalId ?? null,
        idempotencyKey: input.idempotencyKey,
        packetJson: input.packetJson,
        outcomeJson: input.outcomeJson ?? null,
        expiresAt: input.expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted[0]) return inserted[0];
    const existing = await this.findByIdempotencyKey(tx, tenantId, input.idempotencyKey);
    if (!existing) {
      throw new Error(`交接单幂等插入回查失败: idempotencyKey=${input.idempotencyKey}`);
    }
    return existing;
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    handoffId: HandoffId,
  ): Promise<AgentHandoffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.id, handoffId))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    handoffId: HandoffId,
  ): Promise<AgentHandoffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.id, handoffId))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async findByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<AgentHandoffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByTargetSessionId(
    tx: TenantTx,
    tenantId: TenantId,
    targetSessionId: SessionId,
  ): Promise<AgentHandoffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.targetSessionId, targetSessionId))
      .orderBy(desc(agentHandoffs.createdAt))
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async listByRootSession(
    tx: TenantTx,
    tenantId: TenantId,
    rootSessionId: SessionId,
  ): Promise<AgentHandoffRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.rootSessionId, rootSessionId))
      .orderBy(asc(agentHandoffs.createdAt));
  },

  async listBySourceSession(
    tx: TenantTx,
    tenantId: TenantId,
    sourceSessionId: SessionId,
  ): Promise<AgentHandoffRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(agentHandoffs, eq(agentHandoffs.sourceSessionId, sourceSessionId))
      .orderBy(desc(agentHandoffs.createdAt));
  },

  /** 按通用业务实体（如 LEAD + leadId）查询交接链路，供无源会话防环与详情溯源 */
  async listByBizEntity(
    tx: TenantTx,
    tenantId: TenantId,
    bizEntityType: string,
    bizEntityId: string,
  ): Promise<AgentHandoffRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        agentHandoffs,
        eq(agentHandoffs.bizEntityType, bizEntityType),
        eq(agentHandoffs.bizEntityId, bizEntityId),
      )
      .orderBy(asc(agentHandoffs.createdAt));
  },

  async transitionStatus(
    tx: TenantTx,
    tenantId: TenantId,
    input: TransitionHandoffInput,
  ): Promise<AgentHandoffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = input.now ?? new Date();
    const patch: Partial<typeof agentHandoffs.$inferInsert> = {
      status: input.status,
      updatedAt: now,
    };
    if (input.targetSessionId !== undefined) patch.targetSessionId = input.targetSessionId;
    if (input.targetThreadId !== undefined) patch.targetThreadId = input.targetThreadId;
    if (input.approvalId !== undefined) patch.approvalId = input.approvalId;
    if (input.outcomeJson !== undefined) patch.outcomeJson = input.outcomeJson;
    if (input.acceptedAt !== undefined) patch.acceptedAt = input.acceptedAt;
    if (input.completedAt !== undefined) patch.completedAt = input.completedAt;

    const rows = await scope
      .update(agentHandoffs, patch, eq(agentHandoffs.id, input.handoffId))
      .returning();
    return rows[0] ?? null;
  },

  /** 管理端：按会话查询关联的整条 Handoff 血缘链 */
  async listBySessionLineagePlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    sessionId: SessionId,
    rootSessionId?: SessionId | null,
  ): Promise<AgentHandoffRow[]> {
    const matchCond = rootSessionId
      ? or(
          eq(agentHandoffs.rootSessionId, rootSessionId),
          eq(agentHandoffs.sourceSessionId, sessionId),
          eq(agentHandoffs.targetSessionId, sessionId),
        )!
      : or(
          eq(agentHandoffs.rootSessionId, sessionId),
          eq(agentHandoffs.sourceSessionId, sessionId),
          eq(agentHandoffs.targetSessionId, sessionId),
        )!;
    return tx
      .select()
      .from(agentHandoffs)
      .where(and(eq(agentHandoffs.tenantId, tenantId), matchCond))
      .orderBy(asc(agentHandoffs.createdAt));
  },

  /** job-worker：扫描所有非终态且已过期的交接单（命中 idx_agent_handoffs_status_expires） */
  async listExpiredHandoffsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 200,
  ): Promise<AgentHandoffRow[]> {
    return tx
      .select()
      .from(agentHandoffs)
      .where(
        and(
          inArray(agentHandoffs.status, ['CREATED', 'PENDING_GATE', 'DISPATCHED', 'ACCEPTED']),
          lte(agentHandoffs.expiresAt, now),
        ),
      )
      .orderBy(asc(agentHandoffs.expiresAt))
      .limit(Math.max(1, Math.min(500, limit)));
  },

  /** job-worker：将过期交接单置为 EXPIRED（条件更新防并发覆盖终态） */
  async markExpired(
    tx: TenantTx,
    tenantId: TenantId,
    handoffId: HandoffId,
    now: Date = new Date(),
  ): Promise<boolean> {
    const rows = await tx
      .update(agentHandoffs)
      .set({
        status: 'EXPIRED',
        completedAt: now,
        outcomeJson: { errorCode: 'HANDOFF_EXPIRED', summary: '交接单超过 24 小时未完成已自动失效' },
        updatedAt: now,
      })
      .where(
        and(
          eq(agentHandoffs.tenantId, tenantId),
          eq(agentHandoffs.id, handoffId),
          lte(agentHandoffs.expiresAt, now),
          inArray(agentHandoffs.status, ['CREATED', 'PENDING_GATE', 'DISPATCHED', 'ACCEPTED']),
        ),
      )
      .returning({ id: agentHandoffs.id });
    return rows.length > 0;
  },
};
