import { and, count, eq, gt, gte, isNull, lt, lte, sql } from 'drizzle-orm';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { creditLedger } from '../schema/credit.js';
import { hitlApprovals } from '../schema/agent.js';
import { kbDocuments } from '../schema/kb.js';

export interface PeriodBriefStats {
  readonly periodConsumedPoints: number;
  readonly pendingApprovalsCount: number;
  readonly kbUpdatedCount: number;
}

export interface ExpiringApprovalSummary {
  readonly id: string;
  readonly title: string;
  readonly storeId: StoreId | null;
  readonly requestedBy: UserId;
  readonly expiresAt: Date;
}

/** 主动托管简报与 0 积分阈值探针专用只读聚合仓储（强制显式 tenantId + createTenantScope） */
export const proactiveMetricsRepository = {
  /** 聚合自然周期内的能量点消耗、当前待办审批数与知识库更新数 */
  async getPeriodBriefStats(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly startUtc: Date;
      readonly endUtc: Date;
      readonly storeId?: StoreId | null;
      readonly ownerUserId?: UserId;
      readonly includeCredits: boolean;
    },
  ): Promise<PeriodBriefStats> {
    const scope = createTenantScope(tx, tenantId);

    let periodConsumedPoints = 0;
    if (input.includeCredits) {
      const creditConds = [
        eq(creditLedger.entryType, 'CONSUME'),
        gte(creditLedger.createdAt, input.startUtc),
        lt(creditLedger.createdAt, input.endUtc),
      ];
      if (input.storeId) creditConds.push(eq(creditLedger.storeId, input.storeId));
      const creditRows = await tx
        .select({
          total: sql<number>`COALESCE(SUM(ABS(${creditLedger.deltaPoints})), 0)::bigint`,
        })
        .from(creditLedger)
        .where(scope.where(creditLedger, ...creditConds));
      periodConsumedPoints = Number(creditRows[0]?.total ?? 0);
    }

    const approvalConds = [
      eq(hitlApprovals.status, 'PENDING'),
      gt(hitlApprovals.expiresAt, new Date()),
    ];
    if (input.storeId) approvalConds.push(eq(hitlApprovals.storeId, input.storeId));
    if (input.ownerUserId) approvalConds.push(eq(hitlApprovals.requestedBy, input.ownerUserId));
    const approvalRows = await tx
      .select({ total: count() })
      .from(hitlApprovals)
      .where(scope.where(hitlApprovals, ...approvalConds));
    const pendingApprovalsCount = Number(approvalRows[0]?.total ?? 0);

    const kbConds = [
      isNull(kbDocuments.deletedAt),
      gte(kbDocuments.updatedAt, input.startUtc),
      lt(kbDocuments.updatedAt, input.endUtc),
    ];
    const kbRows = await tx
      .select({ total: count() })
      .from(kbDocuments)
      .where(scope.where(kbDocuments, ...kbConds));
    const kbUpdatedCount = Number(kbRows[0]?.total ?? 0);

    return {
      periodConsumedPoints,
      pendingApprovalsCount,
      kbUpdatedCount,
    };
  },

  /** 查询距超时不足阈值小时数的 PENDING 审批单 */
  async listExpiringPendingApprovals(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly nowUtc: Date;
      readonly deadlineBeforeUtc: Date;
      readonly storeId?: StoreId | null;
      readonly ownerUserId?: UserId;
      readonly limit?: number;
    },
  ): Promise<ExpiringApprovalSummary[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [
      eq(hitlApprovals.status, 'PENDING'),
      gt(hitlApprovals.expiresAt, input.nowUtc),
      lte(hitlApprovals.expiresAt, input.deadlineBeforeUtc),
    ];
    if (input.storeId) conds.push(eq(hitlApprovals.storeId, input.storeId));
    if (input.ownerUserId) conds.push(eq(hitlApprovals.requestedBy, input.ownerUserId));

    const rows = await scope
      .selectFrom(hitlApprovals, ...conds)
      .orderBy(hitlApprovals.expiresAt)
      .limit(input.limit ?? 20);

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      storeId: (r.storeId as StoreId | null) ?? null,
      requestedBy: r.requestedBy as UserId,
      expiresAt: r.expiresAt,
    }));
  },
};
