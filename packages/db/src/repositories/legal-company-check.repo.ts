import { and, desc, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import type {
  LegalCompanyCheckId,
  LegalCompanyRiskLevel,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalCompanyChecks } from '../schema/legal.js';

export type LegalCompanyCheckRow = typeof legalCompanyChecks.$inferSelect;

/** 合作方工商与司法风控背调多租户仓储 */
export const legalCompanyCheckRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: {
      readonly id: LegalCompanyCheckId;
      readonly storeId?: StoreId | null;
      readonly createdBy: UserId;
      readonly companyName: string;
      readonly creditCode?: string | null;
      readonly isNaturalPerson: boolean;
      readonly riskLevel: LegalCompanyRiskLevel;
      readonly trademarkChecked?: boolean;
      readonly trademarkSummary?: {
        status: string;
        classMatched: boolean;
        holderMatchesCounterparty: boolean;
        notes?: string;
      } | null;
      readonly riskSnapshot: Record<string, unknown>;
      readonly triggers: string[];
      readonly suggestedTerms: string[];
      readonly degraded?: boolean;
      readonly chargedPoints?: number;
      readonly cacheFreeUntil: Date;
    },
  ): Promise<LegalCompanyCheckRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(legalCompanyChecks)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        createdBy: input.createdBy,
        companyName: input.companyName,
        creditCode: input.creditCode ?? null,
        isNaturalPerson: input.isNaturalPerson,
        riskLevel: input.riskLevel,
        trademarkChecked: input.trademarkChecked ?? false,
        trademarkSummary: input.trademarkSummary ?? null,
        riskSnapshot: input.riskSnapshot,
        triggers: input.triggers,
        suggestedTerms: input.suggestedTerms,
        degraded: input.degraded ?? false,
        chargedPoints: input.chargedPoints ?? 0,
        checkedAt: now,
        cacheFreeUntil: input.cacheFreeUntil,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    checkId: LegalCompanyCheckId,
  ): Promise<LegalCompanyCheckRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalCompanyChecks, eq(legalCompanyChecks.id, checkId), isNull(legalCompanyChecks.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 查找同租户 24 小时免费回看窗口内的有效背调记录 */
  async findRecentFreeCache(
    tx: AnyDbTx,
    tenantId: TenantId,
    companyName: string,
    now = new Date(),
  ): Promise<LegalCompanyCheckRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(
        legalCompanyChecks,
        eq(legalCompanyChecks.companyName, companyName),
        gte(legalCompanyChecks.cacheFreeUntil, now),
        isNull(legalCompanyChecks.deletedAt),
      )
      .orderBy(desc(legalCompanyChecks.checkedAt))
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
  ): Promise<{ readonly items: LegalCompanyCheckRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalCompanyChecks.deletedAt)];
    if (filter.storeIds) {
      const storeScopeCond =
        filter.storeIds.length > 0 && filter.createdByFallback
          ? or(
              inArray(legalCompanyChecks.storeId, [...filter.storeIds]),
              and(isNull(legalCompanyChecks.storeId), eq(legalCompanyChecks.createdBy, filter.createdByFallback)),
            )!
          : filter.createdByFallback
            ? eq(legalCompanyChecks.createdBy, filter.createdByFallback)
            : sql`FALSE`;
      conds.push(storeScopeCond);
    }
    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalCompanyChecks, ...conds)
        .orderBy(desc(legalCompanyChecks.checkedAt))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalCompanyChecks)
        .where(scope.where(legalCompanyChecks, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },
};
