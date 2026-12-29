import { and, desc, eq, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type {
  LegalBillingStage,
  LegalContractClause,
  LegalContractFinding,
  LegalContractReviewId,
  LegalContractReviewStatus,
  LegalContractType,
  LegalCoreElements,
  LegalDealStatus,
  LegalFileFormat,
  LegalOffPaperPitfall,
  LegalSourceFileItem,
  LegalStrictness,
  StoreId,
  TenantId,
  UserId,
  VerifiedLegalCitation,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import { legalContractReviews } from '../schema/legal.js';

export type LegalContractReviewRow = typeof legalContractReviews.$inferSelect;

export interface CreateLegalContractReviewInput {
  readonly id: LegalContractReviewId;
  readonly storeId?: StoreId | null;
  readonly createdBy: UserId;
  readonly sourceChannel?: 'LEGAL_PAGE' | 'WORKBENCH';
  readonly fileFormat: LegalFileFormat;
  readonly sourceFileIds: LegalSourceFileItem[];
  readonly title: string;
  readonly contractType?: LegalContractType;
  readonly myPartyRole?: string | null;
  readonly counterpartyName?: string | null;
  readonly isNaturalPerson?: boolean;
  readonly strictness?: LegalStrictness;
  readonly enabledChecklist?: string[];
  readonly customFocus?: string | null;
  readonly status?: LegalContractReviewStatus;
  readonly coreElements?: LegalCoreElements;
  readonly offPaperPitfalls?: LegalOffPaperPitfall[];
  readonly clauses?: LegalContractClause[];
}

/** 合同审查多租户仓储（全部租户方法强制显式传入 tenantId） */
export const legalContractReviewRepository = {
  async create(
    tx: AnyDbTx,
    tenantId: TenantId,
    input: CreateLegalContractReviewInput,
  ): Promise<LegalContractReviewRow> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope.tx
      .insert(legalContractReviews)
      .values({
        id: input.id,
        tenantId,
        storeId: input.storeId ?? null,
        createdBy: input.createdBy,
        sourceChannel: input.sourceChannel ?? 'LEGAL_PAGE',
        fileFormat: input.fileFormat,
        sourceFileIds: input.sourceFileIds,
        title: input.title,
        contractType: input.contractType ?? 'OTHER',
        myPartyRole: input.myPartyRole ?? null,
        counterpartyName: input.counterpartyName ?? null,
        isNaturalPerson: input.isNaturalPerson ?? false,
        strictness: input.strictness ?? 'BALANCED',
        enabledChecklist: input.enabledChecklist ?? [],
        customFocus: input.customFocus ?? null,
        status: input.status ?? 'QUICK_SCANNED',
        coreElements: input.coreElements ?? {},
        offPaperPitfalls: input.offPaperPitfalls ?? [],
        clauses: input.clauses ?? [],
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    return rows[0]!;
  },

  async findById(
    tx: AnyDbTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
  ): Promise<LegalContractReviewRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .selectFrom(legalContractReviews, eq(legalContractReviews.id, reviewId), isNull(legalContractReviews.deletedAt))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 行锁读取：消除 Worker 阶段跃迁与用户取消接口的并发竞态 */
  async lockByIdForUpdate(
    tx: TenantTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
  ): Promise<LegalContractReviewRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.tx
      .select()
      .from(legalContractReviews)
      .where(
        and(
          eq(legalContractReviews.tenantId, tenantId),
          eq(legalContractReviews.id, reviewId),
          isNull(legalContractReviews.deletedAt),
        ),
      )
      .for('update')
      .limit(1);
    return rows[0] ?? null;
  },

  async list(
    tx: AnyDbTx,
    tenantId: TenantId,
    filter: {
      readonly storeIds?: readonly StoreId[];
      readonly createdByFallback?: UserId;
      readonly storeId?: StoreId;
      readonly dealStatus?: LegalDealStatus;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    },
  ): Promise<{ readonly items: LegalContractReviewRow[]; readonly total: number }> {
    const scope = createTenantScope(tx, tenantId);
    const conds = [isNull(legalContractReviews.deletedAt)];
    if (filter.storeIds !== undefined) {
      // 门店隔离强约束：若同时传入 filter.storeId，必须与允许的 storeIds 求交集，防止店长传 ?storeId=他店 越权
      if (filter.storeId) {
        if (!filter.storeIds.includes(filter.storeId)) {
          return { items: [], total: 0 };
        }
        conds.push(eq(legalContractReviews.storeId, filter.storeId));
      } else {
        const storeScopeCond =
          filter.storeIds.length > 0 && filter.createdByFallback
            ? or(
                inArray(legalContractReviews.storeId, [...filter.storeIds]),
                and(isNull(legalContractReviews.storeId), eq(legalContractReviews.createdBy, filter.createdByFallback)),
              )!
            : filter.createdByFallback
              ? eq(legalContractReviews.createdBy, filter.createdByFallback)
              : sql`FALSE`;
        conds.push(storeScopeCond);
      }
    } else if (filter.storeId) {
      conds.push(eq(legalContractReviews.storeId, filter.storeId));
    }
    if (filter.dealStatus) conds.push(eq(legalContractReviews.dealStatus, filter.dealStatus));
    const kw = filter.keyword?.trim();
    if (kw) {
      const p = `%${kw}%`;
      conds.push(or(ilike(legalContractReviews.title, p), ilike(legalContractReviews.counterpartyName, p))!);
    }
    const [items, countRows] = await Promise.all([
      scope
        .selectFrom(legalContractReviews, ...conds)
        .orderBy(desc(legalContractReviews.createdAt))
        .limit(filter.pageSize)
        .offset((filter.page - 1) * filter.pageSize),
      scope.tx
        .select({ cnt: sql<number>`COUNT(*)::int` })
        .from(legalContractReviews)
        .where(scope.where(legalContractReviews, ...conds)),
    ]);
    return { items, total: countRows[0]?.cnt ?? 0 };
  },

  async updateFields(
    tx: AnyDbTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
    patch: Partial<{
      storeId: StoreId | null;
      title: string;
      contractType: LegalContractType;
      myPartyRole: string | null;
      counterpartyName: string | null;
      isNaturalPerson: boolean;
      strictness: LegalStrictness;
      enabledChecklist: string[];
      customFocus: string | null;
      status: LegalContractReviewStatus;
      currentStep: number;
      dealStatus: LegalDealStatus;
      billingStage: LegalBillingStage;
      billingHoldId: string | null;
      heldPoints: number;
      qccStagePoints: number;
      chargedPoints: number;
      isTrialFree: boolean;
      authorityDegraded: boolean;
      companyCheckId: string | null;
      counterpartyCandidates: Array<{ name: string; creditCode?: string; regStatus?: string; legalRep?: string }>;
      awaitingConfirmUntil: Date | null;
      coreElements: LegalCoreElements;
      offPaperPitfalls: LegalOffPaperPitfall[];
      clauses: LegalContractClause[];
      findings: LegalContractFinding[];
      citations: VerifiedLegalCitation[];
      summary: string | null;
      errorMessage: string | null;
      followupUsedCount: number;
      retryCompanyCount: number;
      cancelRequestedAt: Date | null;
    }>,
  ): Promise<LegalContractReviewRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        legalContractReviews,
        { ...patch, updatedAt: new Date() },
        eq(legalContractReviews.id, reviewId),
        isNull(legalContractReviews.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  async softDelete(
    tx: AnyDbTx,
    tenantId: TenantId,
    reviewId: LegalContractReviewId,
  ): Promise<LegalContractReviewRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const rows = await scope
      .update(
        legalContractReviews,
        { deletedAt: now, updatedAt: now },
        eq(legalContractReviews.id, reviewId),
        isNull(legalContractReviews.deletedAt),
      )
      .returning();
    return rows[0] ?? null;
  },

  /** 平台后台扫描：查找已过 30 分钟确认窗口的暂挂记录 */
  async listExpiredAwaitingConfirmPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 50,
  ): Promise<LegalContractReviewRow[]> {
    return tx
      .select()
      .from(legalContractReviews)
      .where(
        and(
          eq(legalContractReviews.status, 'AWAITING_COUNTERPARTY_CONFIRM'),
          lte(legalContractReviews.awaitingConfirmUntil, now),
          isNull(legalContractReviews.deletedAt),
        ),
      )
      .limit(limit);
  },
};
