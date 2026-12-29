import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  LegalContractDiffId,
  LegalContractReviewId,
  LegalSourceFileItem,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalContractDiffs } from '../schema/legal.js';

export type LegalContractDiffRow = typeof legalContractDiffs.$inferSelect;

/** 合同防篡改语义比对多租户仓储 */
export const legalContractDiffRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalContractDiffId;
      readonly storeId?: StoreId | null;
      readonly createdBy: UserId;
      readonly title: string;
      readonly v1SourceReviewId?: LegalContractReviewId | null;
      readonly v1SourceMode: 'UPLOAD' | 'CLEAN_SNAPSHOT' | 'ORIGINAL';
      readonly v1FileIds: LegalSourceFileItem[];
      readonly v1TextSnapshot: string[];
      readonly v2FileIds: LegalSourceFileItem[];
      readonly billingHoldId?: string | null;
      readonly isTrialFree?: boolean;
    },
  ): Promise<LegalContractDiffRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(legalContractDiffs)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        createdBy: input.createdBy,
        title: input.title,
        v1SourceReviewId: input.v1SourceReviewId ?? null,
        v1SourceMode: input.v1SourceMode,
        v1FileIds: input.v1FileIds,
        v1TextSnapshot: input.v1TextSnapshot,
        v2FileIds: input.v2FileIds,
        status: 'QUEUED',
        billingHoldId: input.billingHoldId ?? null,
        isTrialFree: input.isTrialFree ?? false,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    diffId: LegalContractDiffId,
  ): Promise<LegalContractDiffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalContractDiffs, eq(legalContractDiffs.id, diffId), isNull(legalContractDiffs.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter: {
      readonly storeIds?: readonly StoreId[];
      readonly createdByFallback?: UserId;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalContractDiffRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalContractDiffs.deletedAt)];
    if (filter.storeIds) {
      const storeScopeCond =
        filter.storeIds.length > 0 && filter.createdByFallback
          ? or(
              inArray(legalContractDiffs.storeId, [...filter.storeIds]),
              and(isNull(legalContractDiffs.storeId), eq(legalContractDiffs.createdBy, filter.createdByFallback)),
            )!
          : filter.createdByFallback
            ? eq(legalContractDiffs.createdBy, filter.createdByFallback)
            : sql`FALSE`;
      conds.push(storeScopeCond);
    }
    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalContractDiffs, ...conds)
        .orderBy(desc(legalContractDiffs.createdAt))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalContractDiffs)
        .where(scope.where(legalContractDiffs, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  async updateFields(
    tx: AnyDbTx,
    tenantId: TenantId,
    diffId: LegalContractDiffId,
    patch: Partial<typeof legalContractDiffs.$inferInsert>,
  ): Promise<LegalContractDiffRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        legalContractDiffs,
        { ...patch, updatedAt: new Date() },
        eq(legalContractDiffs.id, diffId),
        isNull(legalContractDiffs.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 检查是否有在途（QUEUED/RUNNING）比对正在引用待删除审查的原件 */
  async hasActiveRefToReview(
    tx: AnyDbTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
  ): Promise<boolean> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .select({ cnt: sql<number>`COUNT(*)::int` })
      .from(legalContractDiffs)
      .where(
        and(
          eq(legalContractDiffs.tenantId, tenantId),
          eq(legalContractDiffs.v1SourceReviewId, reviewId),
          inArray(legalContractDiffs.status, ['QUEUED', 'RUNNING']),
          isNull(legalContractDiffs.deletedAt),
        ),
      );
    return (rows[0]?.cnt ?? 0) > 0;
  },
};
