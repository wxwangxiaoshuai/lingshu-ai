import { and, asc, count, desc, eq, gt, ilike, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import type {
  AgentRunId,
  AgentTurnId,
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
import { agentSessions, hitlApprovals } from '../schema/agent.js';

export type HitlApprovalRow = typeof hitlApprovals.$inferSelect;

export interface CreateHitlApprovalInput {
  readonly id: HitlApprovalId;
  readonly storeId?: StoreId | null;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly turnId?: AgentTurnId | null;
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
  readonly keyword?: string;
  readonly sort?: 'created_desc' | 'expires_asc';
  readonly cursor?: { readonly createdAt: Date; readonly id: HitlApprovalId };
  readonly offset?: number;
  readonly limit: number;
  readonly now?: Date;
}

function buildHitlListConditions(filter: Omit<ListHitlApprovalsFilter, 'limit' | 'offset' | 'sort'>): SQL[] {
  const conds: SQL[] = [];
  if (filter.status) {
    conds.push(eq(hitlApprovals.status, filter.status));
    if (filter.status === 'PENDING') {
      // 与 pending-count 保持一致：未惰性过期的超期单不计入 PENDING 列表与分页总数（F-09）
      conds.push(gt(hitlApprovals.expiresAt, filter.now ?? new Date()));
    }
  }
  if (filter.sessionId) conds.push(eq(hitlApprovals.sessionId, filter.sessionId));
  if (filter.storeId) conds.push(eq(hitlApprovals.storeId, filter.storeId));
  if (filter.requestedBy) conds.push(eq(hitlApprovals.requestedBy, filter.requestedBy));
  const kw = filter.keyword?.trim();
  if (kw) {
    const pattern = `%${kw}%`;
    conds.push(or(ilike(hitlApprovals.title, pattern), ilike(hitlApprovals.summary, pattern))!);
  }
  if (filter.cursor) {
    conds.push(
      or(
        lt(hitlApprovals.createdAt, filter.cursor.createdAt),
        and(eq(hitlApprovals.createdAt, filter.cursor.createdAt), lt(hitlApprovals.id, filter.cursor.id)),
      )!,
    );
  }
  return conds;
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
  ): Promise<{
    readonly created: HitlApprovalRow;
    readonly cancelledCount: number;
    readonly cancelledApprovalIds: readonly HitlApprovalId[];
  }> {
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
        turnId: input.turnId ?? null,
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

    return {
      created: rows[0]!,
      cancelledCount: cancelled.length,
      cancelledApprovalIds: cancelled.map((c) => c.id as HitlApprovalId),
    };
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

  /** 租户侧按 ID 列表批量查询审批单（供跨会话审批卡刷新回放批量水合） */
  async findByIds(
    tx: TenantTx,
    tenantId: TenantId,
    approvalIds: readonly HitlApprovalId[],
  ): Promise<HitlApprovalRow[]> {
    const uniqueIds = [...new Set(approvalIds)];
    if (uniqueIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(hitlApprovals, inArray(hitlApprovals.id, uniqueIds));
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
    const conds = buildHitlListConditions(filter);
    const orderByClauses =
      filter.sort === 'expires_asc'
        ? [asc(hitlApprovals.expiresAt), desc(hitlApprovals.createdAt), desc(hitlApprovals.id)]
        : [desc(hitlApprovals.createdAt), desc(hitlApprovals.id)];
    const query = scope
      .selectFrom(hitlApprovals, ...conds)
      .orderBy(...orderByClauses)
      .limit(Math.max(1, Math.min(100, filter.limit)));
    if (filter.offset && filter.offset > 0) {
      return query.offset(filter.offset);
    }
    return query;
  },

  /** 同筛选条件统计审批单总数，供分页器使用 */
  async count(
    tx: TenantTx,
    tenantId: TenantId,
    filter: Omit<ListHitlApprovalsFilter, 'limit' | 'offset' | 'sort' | 'cursor'>,
  ): Promise<number> {
    const conds = buildHitlListConditions(filter);
    const rows = await tx
      .select({ value: count() })
      .from(hitlApprovals)
      .where(and(eq(hitlApprovals.tenantId, tenantId), ...conds));
    return Number(rows[0]?.value ?? 0);
  },

  /** 租户侧按会话查询全部审批单（供 getSessionDetail 回放终态合并） */
  async listBySession(
    tx: TenantTx,
    tenantId: TenantId,
    sessionId: SessionId,
  ): Promise<HitlApprovalRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(hitlApprovals, eq(hitlApprovals.sessionId, sessionId))
      .orderBy(asc(hitlApprovals.createdAt));
  },

  /** 批量查询多个会话下尚未过期的 PENDING 审批单所属 sessionId（供会话轨道徽标） */
  async listPendingBySessionIds(
    tx: TenantTx,
    tenantId: TenantId,
    sessionIds: readonly SessionId[],
    now: Date = new Date(),
  ): Promise<SessionId[]> {
    if (sessionIds.length === 0) return [];
    const rows = await tx
      .select({ sessionId: hitlApprovals.sessionId })
      .from(hitlApprovals)
      .where(
        and(
          eq(hitlApprovals.tenantId, tenantId),
          inArray(hitlApprovals.sessionId, [...sessionIds]),
          eq(hitlApprovals.status, 'PENDING'),
          gt(hitlApprovals.expiresAt, now),
        ),
      );
    return [...new Set(rows.map((r) => r.sessionId as SessionId))];
  },

  /** 轻量投影查询未过期 PENDING 审批单，供 pending-count 权限精确计数 */
  async listActivePendingForCount(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly storeId?: StoreId; readonly now?: Date } = {},
  ): Promise<
    Array<
      Pick<
        HitlApprovalRow,
        'id' | 'status' | 'storeId' | 'requestedBy' | 'requiredPermission' | 'checkpointRef' | 'expiresAt'
      >
    >
  > {
    const conds: SQL[] = [
      eq(hitlApprovals.tenantId, tenantId),
      eq(hitlApprovals.status, 'PENDING'),
      gt(hitlApprovals.expiresAt, filter.now ?? new Date()),
    ];
    if (filter.storeId) conds.push(eq(hitlApprovals.storeId, filter.storeId));
    return tx
      .select({
        id: hitlApprovals.id,
        status: hitlApprovals.status,
        storeId: hitlApprovals.storeId,
        requestedBy: hitlApprovals.requestedBy,
        requiredPermission: hitlApprovals.requiredPermission,
        checkpointRef: hitlApprovals.checkpointRef,
        expiresAt: hitlApprovals.expiresAt,
      })
      .from(hitlApprovals)
      .where(and(...conds));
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

  /**
   * 受限补偿跃迁（仅限临时雇佣已落账但审批仍停在 PENDING / EXPIRED 时的恢复场景）
   * 严禁用于通用审批裁决。
   */
  async transitionPendingOrExpiredForTempHireRecovery(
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
          status: 'APPROVED',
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
        eq(hitlApprovals.actionType, 'agent.temp_hire'),
        inArray(hitlApprovals.status, ['PENDING', 'EXPIRED']),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 取消 Turn 时单事务精确作废该 Turn 关联的所有 PENDING 审批单并返回被作废 ID 列表（P1-5B） */
  async cancelPendingByTurnIdReturningIds(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<readonly HitlApprovalId[]> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        hitlApprovals,
        {
          status: 'CANCELLED',
          decisionReason: '任务已取消，关联审批单自动作废',
          decidedAt: now,
          updatedAt: now,
        },
        eq(hitlApprovals.turnId, turnId),
        eq(hitlApprovals.status, 'PENDING'),
      )
      .returning({ id: hitlApprovals.id });
    return rows.map((r) => r.id as HitlApprovalId);
  },

  /** 取消 Turn 时单事务精确作废该 Turn 关联的所有 PENDING 审批单 */
  async cancelPendingByTurnId(
    tx: TenantTx,
    tenantId: TenantId,
    turnId: AgentTurnId,
    now: Date = new Date(),
  ): Promise<number> {
    const ids = await this.cancelPendingByTurnIdReturningIds(tx, tenantId, turnId, now);
    return ids.length;
  },

  /** 统一 Deadline 守护调用：幂等将指定审批单置 EXPIRED（已过期时不报错） */
  async markExpiredByIdIdempotent(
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

  /** 草稿修改或删除时，批量取消该版本在平台试跑租户下的所有 PENDING 审批（PRD §11-3） */
  async cancelPendingByPresetVersionPlatform(
    tx: PlatformTx,
    tenantId: TenantId,
    agentCode: string,
    presetVersion: number,
    reason: string,
    now: Date = new Date(),
  ): Promise<number> {
    const sessionRows = await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.tenantId, tenantId),
          eq(agentSessions.agentCode, agentCode),
          eq(agentSessions.presetVersion, presetVersion),
          isNull(agentSessions.deletedAt),
        ),
      );
    const sessionIds = sessionRows.map((r) => r.id);
    if (sessionIds.length === 0) return 0;

    const updated = await tx
      .update(hitlApprovals)
      .set({
        status: 'CANCELLED',
        decisionReason: reason,
        decidedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(hitlApprovals.tenantId, tenantId),
          inArray(hitlApprovals.sessionId, sessionIds),
          eq(hitlApprovals.status, 'PENDING'),
        ),
      )
      .returning({ id: hitlApprovals.id });
    return updated.length;
  },
};
