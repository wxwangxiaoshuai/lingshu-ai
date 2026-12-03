import type {
  ListCreditAccountsFilter,
  ListCreditBucketsFilter,
  ListCreditHoldsFilter,
  ListCreditLedgerFilter,
} from '@lingshu/db';
import { computeSignedNetAvailable } from '@lingshu/billing';
import { PagedResult, type LedgerId, type TenantContext, type TenantId } from '@lingshu/shared';
import type { CreditStorePort } from './credit.store.js';
import type {
  CreditAccountEntity,
  CreditAccountSummary,
  CreditBucketEntity,
  CreditHoldEntity,
  CreditLedgerAllocationEntity,
  CreditLedgerWithAllocations,
  SourceBatchUsage,
} from './domain/credit.types.js';

const SEVEN_DAYS_MS = 7 * 86_400_000;

export interface CreditQueryPort {
  getAccountSummary(ctx: TenantContext): Promise<CreditAccountSummary>;
  getAccountSummaryByTenantId(tenantId: TenantId): Promise<CreditAccountSummary>;
  listBuckets(
    ctx: TenantContext,
    filter: Omit<ListCreditBucketsFilter, 'tenantId'>,
  ): Promise<PagedResult<CreditBucketEntity>>;
  listLedgerEntries(
    ctx: TenantContext,
    filter: Omit<ListCreditLedgerFilter, 'tenantId'>,
  ): Promise<PagedResult<CreditLedgerWithAllocations>>;
  getSourceBatchUsage(ctx: TenantContext, sourceDomain: string, sourceRefId: string): Promise<SourceBatchUsage>;

  // 管理端跨租户只读视图
  listAccountsAdmin(filter: ListCreditAccountsFilter): Promise<PagedResult<CreditAccountEntity>>;
  listBucketsAdmin(filter: ListCreditBucketsFilter): Promise<PagedResult<CreditBucketEntity>>;
  listLedgerAdmin(filter: ListCreditLedgerFilter): Promise<PagedResult<CreditLedgerWithAllocations>>;
  listHoldsAdmin(filter: ListCreditHoldsFilter): Promise<PagedResult<CreditHoldEntity>>;
  getBalancesByTenantIds(tenantIds: readonly TenantId[]): Promise<Map<TenantId, number>>;
}

export function createCreditQueryPort(store: CreditStorePort): CreditQueryPort {
  async function loadSummary(tenantId: TenantId, asAdmin: boolean): Promise<CreditAccountSummary> {
    const now = new Date();
    const sevenDaysLater = now.getTime() + SEVEN_DAYS_MS;
    const runTx = async (tx: import('./domain/credit.types.js').CreditTxHandle): Promise<CreditAccountSummary> => {
      const acc = await store.findAccount(tx, tenantId);
      if (!acc) {
        return {
          tenantId,
          status: 'ACTIVE',
          availablePoints: 0,
          signedNetAvailablePoints: 0,
          heldPoints: 0,
          overdraftPoints: 0,
          expiringWithin7DaysPoints: 0,
          frozenReason: null,
          frozenAt: null,
          updatedAt: null,
        };
      }

      const activeBuckets = await store.listActiveBuckets(tx, tenantId);
      const liveBuckets = activeBuckets.filter(
        (b) => b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > now.getTime()),
      );
      const availablePoints = liveBuckets.reduce((s, b) => s + b.remainingPoints, 0);
      const expiringWithin7DaysPoints = liveBuckets
        .filter((b) => b.expiresAt !== null && b.expiresAt.getTime() <= sevenDaysLater)
        .reduce((s, b) => s + b.remainingPoints, 0);
      const signedNetAvailablePoints = computeSignedNetAvailable({
        activeBuckets,
        heldPoints: acc.heldPoints,
        overdraftPoints: acc.overdraftPoints,
        now,
      });

      return {
        tenantId,
        status: acc.status,
        availablePoints,
        signedNetAvailablePoints,
        heldPoints: acc.heldPoints,
        overdraftPoints: acc.overdraftPoints,
        expiringWithin7DaysPoints,
        frozenReason: acc.frozenReason,
        frozenAt: acc.frozenAt,
        updatedAt: acc.updatedAt,
      };
    };

    return asAdmin ? store.withAdminTx(runTx) : store.withTenantTx(tenantId, runTx);
  }

  function attachAllocations(
    ledgers: readonly import('./domain/credit.types.js').CreditLedgerEntity[],
    allocations: readonly CreditLedgerAllocationEntity[],
  ): CreditLedgerWithAllocations[] {
    const grouped = new Map<LedgerId, CreditLedgerAllocationEntity[]>();
    for (const a of allocations) {
      const list = grouped.get(a.ledgerId) ?? [];
      list.push(a);
      grouped.set(a.ledgerId, list);
    }
    return ledgers.map((l) => ({ ...l, allocations: grouped.get(l.id) ?? [] }));
  }

  return {
    getAccountSummary: (ctx) => loadSummary(ctx.tenantId, false),
    getAccountSummaryByTenantId: (tenantId) => loadSummary(tenantId, true),

    async listBuckets(ctx, filter) {
      const res = await store.withTenantTx(ctx.tenantId, (tx) =>
        store.listBucketsPaged(tx, { ...filter, tenantId: ctx.tenantId }),
      );
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async listLedgerEntries(ctx, filter) {
      const res = await store.withTenantTx(ctx.tenantId, async (tx) => {
        const paged = await store.listLedgerPaged(tx, { ...filter, tenantId: ctx.tenantId });
        const allocs = await store.listAllocationsByLedgerIds(
          tx,
          ctx.tenantId,
          paged.items.map((l) => l.id),
        );
        return { items: attachAllocations(paged.items, allocs), total: paged.total };
      });
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async getSourceBatchUsage(ctx, sourceDomain, sourceRefId) {
      const now = new Date();
      return store.withTenantTx(ctx.tenantId, async (tx) => {
        const [buckets, repaidOverdraftPoints] = await Promise.all([
          store.findBucketsBySource(tx, ctx.tenantId, sourceDomain, sourceRefId),
          store.sumOverdraftRepaidBySource(tx, ctx.tenantId, sourceDomain, sourceRefId),
        ]);
        const bucketTotal = buckets.reduce((s, b) => s + b.totalPoints, 0);
        const remainingPoints = buckets
          .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > now.getTime()))
          .reduce((s, b) => s + b.remainingPoints, 0);
        const grantedPoints = bucketTotal + repaidOverdraftPoints;
        return {
          sourceDomain,
          sourceRefId,
          grantedPoints,
          repaidOverdraftPoints,
          consumedPoints: Math.max(0, bucketTotal - remainingPoints),
          remainingPoints,
        };
      });
    },

    async listAccountsAdmin(filter) {
      const res = await store.withAdminTx((tx) => store.listAccountsPaged(tx, filter));
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async listBucketsAdmin(filter) {
      const res = await store.withAdminTx((tx) => store.listBucketsPaged(tx, filter));
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async listLedgerAdmin(filter) {
      const res = await store.withAdminTx(async (tx) => {
        const paged = await store.listLedgerPaged(tx, filter);
        const allocs = await store.listAllocationsByLedgerIds(
          tx,
          filter.tenantId,
          paged.items.map((l) => l.id),
        );
        return { items: attachAllocations(paged.items, allocs), total: paged.total };
      });
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async listHoldsAdmin(filter) {
      const res = await store.withAdminTx((tx) => store.listHoldsPaged(tx, filter));
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async getBalancesByTenantIds(tenantIds) {
      if (tenantIds.length === 0) return new Map();
      return store.withAdminTx((tx) => store.sumAvailablePointsByTenantIds(tx, tenantIds));
    },
  };
}
