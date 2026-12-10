import { and, asc, desc, eq, inArray, lt, or } from 'drizzle-orm';
import type {
  AgentRunId,
  HitlApprovalId,
  HitlApprovalStatus,
  HitlLevel,
  PermissionCode,
  SessionId,
  StoreId,
  TenantId,
  UserId,
  UserRole,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { hitlApprovals } from '../schema/agent.js';

export type HitlApprovalRow = typeof hitlApprovals.$inferSelect;

export interface CreateHitlApprovalInput {
  readonly id: HitlApprovalId;
  readonly storeId?: StoreId | null;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly agentCode: string;
  readonly actionType: string;
  readonly toolName: string;
  readonly toolCallId: string;
  readonly level: Exclude<HitlLevel, 'L1_AUTO'>;
  readonly requiredPermission: PermissionCode;
  readonly title: string;
  readonly summary: string;
  readonly originalArgs: Record<string, unknown>;
  readonly checkpointRef?: Record<string, unknown> | null;
  readonly requestedBy: UserId;
  readonly expiresAt: Date;
}

export interface TransitionHitlApprovalInput {
  readonly status: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED';
  readonly decidedBy: UserId;
  readonly decidedByRole: UserRole;
  readonly decisionReason: string | null;
  readonly decisionIdempotencyKey: string;
  readonly editedArgs: Record<string, unknown> | null;
  readonly editDiff: Record<string, unknown> | null;
  readonly editDistanceBps: number | null;
  readonly decidedAt?: Date;
}

export interface ListHitlApprovalsFilter {
  readonly status?: HitlApprovalStatus;
  readonly sessionId?: SessionId;
  readonly storeId?: StoreId;
  readonly requestedBy?: UserId;
  readonly cursor?: { readonly createdAt: Date; readonly id: HitlApprovalId };
  readonly limit: number;
}

export const hitlApprovalRepository = {
  /**
   * 方案 A+ 并发去重写入：
   * 先在同事务内作废同会话同 actionType 的旧 PENDING 审批单，再插入新审批单。
   */
  async replacePendingAndCreate(
    tx: TenantTx,
    tenantId: TenantId,
    input: CreateHitlApprovalInput,
  ): Promise<{ readonly created: HitlApprovalRow; readonly cancelledCount: number }> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const cancelled = await scope
      .update(
        hitlApprovals,
        {
          status: 'CANCELLED',
          decisionReason: '同会话触发了新的同类操作审批，已自动作废旧审批单',
          decidedAt: now,
          updatedAt: now,
        },
        eq(hitlApprovals.sessionId, input.sessionId),
        eq(hitlApprovals.actionType, input.actionType),
        eq(hitlApprovals.status, 'PENDING'),
      )
      .returning({ id: hitlApprovals.id });

    const rows = await scope.tx
      .insert(hitlApprovals)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        sessionId: input.sessionId,
        runId: input.runId,
        agentCode: input.agentCode,
        actionType: input.actionType,
        toolName: input.toolName,
        toolCallId: input.toolCallId,
        level: input.level,
        requiredPermission: input.requiredPermission,
        title: input.title,
        summary: input.summary,
        status: 'PENDING',
        originalArgs: input.originalArgs,
        checkpointRef: input.checkpointRef ?? null,
        requestedBy: input.requestedBy,
        expiresAt: input.expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return { created: rows[0]!, cancelledCount: cancelled.length };
  },

  async findById(
    tx: TenantTx,
    tenantId: TenantId,
    approvalId: HitlApprovalId,
  ): Promise<HitlApprovalRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(hitlApprovals, eq(hitlApprovals.id, approvalId)).limit(1);
    return rows[0] ?? null;
  },

  async findByDecisionIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    decisionIdempotencyKey: string,
  ): Promise<HitlApprovalRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(hitlApprovals, eq(hitlApprovals.decisionIdempotencyKey, decisionIdempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: TenantTx,
    tenantId: TenantId,
    filter: ListHitlApprovalsFilter,
  ): Promise<HitlApprovalRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [];
    if (filter.status) conds.push(eq(hitlApprovals.status, filter.status));
    if (filter.sessionId) conds.push(eq(hitlApprovals.sessionId, filter.sessionId));
    if (filter.storeId) conds.push(eq(hitlApprovals.storeId, filter.storeId));
    if (filter.requestedBy) conds.push(eq(hitlApprovals.requestedBy, filter.requestedBy));
    if (filter.cursor) {
      conds.push(
        or(
          lt(hitlApprovals.createdAt, filter.cursor.createdAt),
          and(eq(hitlApprovals.createdAt, filter.cursor.createdAt), lt(hitlApprovals.id, filter.cursor.id)),
        )!,
      );
    }
    return scope
      .selectFrom(hitlApprovals, ...conds)
      .orderBy(desc(hitlApprovals.createdAt), desc(hitlApprovals.id))
      .limit(Math.max(1, Math.min(100, filter.limit)));
  },

  /** 乐观状态跃迁：仅当原状态为 PENDING 时更新为裁决终态 */
  async transitionFromPending(
    tx: TenantTx,
    tenantId: TenantId,
    approvalId: HitlApprovalId,
    input: TransitionHitlApprovalInput,
  ): Promise<HitlApprovalRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const decidedAt = input.decidedAt ?? new Date();
    const rows = await scope
      .update(
        hitlApprovals,
        {
          status: input.status,
          decidedBy: input.decidedBy,
          decidedByRole: input.decidedByRole,
          decisionReason: input.decisionReason,
          decisionIdempotencyKey: input.decisionIdempotencyKey,
          editedArgs: input.editedArgs,
          editDiff: input.editDiff,
          editDistanceBps: input.editDistanceBps,
          decidedAt,
          updatedAt: decidedAt,
        },
        eq(hitlApprovals.id, approvalId),
        eq(hitlApprovals.status, 'PENDING'),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 回填触发续跑的 Resume Run ID */
  async attachResumeRunId(
    tx: TenantTx,
    tenantId: TenantId,
    approvalId: HitlApprovalId,
    resumeRunId: AgentRunId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        hitlApprovals,
        { resumeRunId, updatedAt: new Date() },
        eq(hitlApprovals.id, approvalId),
      )
      .returning({ id: hitlApprovals.id });
    return rows.length > 0;
  },

  /** 惰性过期标记：租户侧查询或裁决发现已超期时原子置为 EXPIRED */
  async markExpired(
    tx: TenantTx,
    tenantId: TenantId,
    approvalId: HitlApprovalId,
    now: Date = new Date(),
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        hitlApprovals,
        { status: 'EXPIRED', decidedAt: now, updatedAt: now },
        eq(hitlApprovals.id, approvalId),
        eq(hitlApprovals.status, 'PENDING'),
        lt(hitlApprovals.expiresAt, now),
      )
      .returning({ id: hitlApprovals.id });
    return rows.length > 0;
  },

  /** 惰性过期批量标记：单次 SQL 将同租户多个已超期 PENDING 审批单置为 EXPIRED */
  async markExpiredBatch(
    tx: TenantTx,
    tenantId: TenantId,
    approvalIds: readonly HitlApprovalId[],
    now: Date = new Date(),
  ): Promise<number> {
    if (approvalIds.length === 0) return 0;
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        hitlApprovals,
        { status: 'EXPIRED', decidedAt: now, updatedAt: now },
        inArray(hitlApprovals.id, [...approvalIds]),
        eq(hitlApprovals.status, 'PENDING'),
        lt(hitlApprovals.expiresAt, now),
      )
      .returning({ id: hitlApprovals.id });
    return rows.length;
  },

  /** 平台回放查询：按租户+会话列出全部审批记录（含 diff） */
  async listBySessionPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<HitlApprovalRow[]> {
    return tx
      .select()
      .from(hitlApprovals)
      .where(and(eq(hitlApprovals.tenantId, tenantId), eq(hitlApprovals.sessionId, sessionId)))
      .orderBy(asc(hitlApprovals.createdAt));
  },

  /** 981 守护任务：跨租户批量清扫超期 PENDING 审批单（走部分索引） */
  async expireOverduePendingPlatform(
    tx: PlatformTx,
    now: Date = new Date(),
    limit = 200,
  ): Promise<number> {
    const candidates = await tx
      .select({ id: hitlApprovals.id })
      .from(hitlApprovals)
      .where(and(eq(hitlApprovals.status, 'PENDING'), lt(hitlApprovals.expiresAt, now)))
      .orderBy(asc(hitlApprovals.expiresAt))
      .limit(Math.max(1, Math.min(500, limit)));
    if (candidates.length === 0) return 0;

    const candidateIds = candidates.map((row) => row.id);
    const res = await tx
      .update(hitlApprovals)
      .set({ status: 'EXPIRED', decidedAt: now, updatedAt: now })
      .where(and(inArray(hitlApprovals.id, candidateIds), eq(hitlApprovals.status, 'PENDING')))
      .returning({ id: hitlApprovals.id });
    return res.length;
  },
};
