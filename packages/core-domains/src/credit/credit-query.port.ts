import type {
  TenantTx,
  ListCreditAccountsFilter,
  ListCreditBucketsFilter,
  ListCreditHoldsFilter,
  ListCreditLedgerFilter,
} from '@lingshu/db';
import { computeSignedNetAvailable } from '@lingshu/billing';
import { PagedResult, type BucketId, type HoldId, type LedgerId, type PgTimestamptz, type TenantContext, type TenantId } from '@lingshu/shared';
import type { CreditStorePort } from './credit.store.js';
import type {
  CreditAccountEntity,
  CreditAccountSummary,
  CreditBucketEntity,
  ExpiredBucketCursorRow,
  ExpiredBucketSourceFilter,
  CreditHoldEntity,
  CreditLedgerAllocationEntity,
  CreditLedgerEntity,
  CreditLedgerWithAllocations,
  CreditUsageTrendPoint,
  CreditUsageTrendResult,
  SourceBatchUsage,
} from './domain/credit.types.js';
import { bucketsSpendableDuringRefundPause } from './credit-spend-guard.js';

/** 与 consumeDirect 同口径的只读可花余额摘要（用于前置预检） */
export interface CreditSpendableSummary {
  readonly tenantId: TenantId;
  readonly status: CreditAccountEntity['status'];
  readonly availablePoints: number;
  readonly spendableNetAvailablePoints: number;
  readonly totalNetAvailablePoints: number;
  readonly hasRefundPausedBuckets: boolean;
  readonly heldPoints: number;
  readonly overdraftPoints: number;
}

const SEVEN_DAYS_MS = 7 * 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;

/** 将时间戳格式化为东八区自然日 YYYY-MM-DD */
function toShanghaiDayString(tsMs: number): string {
  const shifted = new Date(tsMs + SHANGHAI_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface CreditQueryPort {
  getAccountSummary(ctx: TenantContext): Promise<CreditAccountSummary>;
  getAccountSummaryByTenantId(tenantId: TenantId): Promise<CreditAccountSummary>;
  /** 与 consumeDirect 同口径的只读可花余额预检摘要（校验 FROZEN / 退款暂停桶 / 净可用余额） */
  getSpendableSummary(ctx: TenantContext): Promise<CreditSpendableSummary>;
  /** 租户隔离只读查询：按幂等键检索账本流水（支撑 D-04 补偿重入与一致性核对） */
  findLedgerByIdempotencyKey(ctx: TenantContext, idempotencyKey: string): Promise<CreditLedgerEntity | null>;
  listBuckets(
    ctx: TenantContext,
    filter: Omit<ListCreditBucketsFilter, 'tenantId'>,
  ): Promise<PagedResult<CreditBucketEntity>>;
  listLedgerEntries(
    ctx: TenantContext,
    filter: Omit<ListCreditLedgerFilter, 'tenantId'>,
  ): Promise<PagedResult<CreditLedgerWithAllocations>>;
  lockRefundAccount(tx: TenantTx, tenantId: TenantId): Promise<CreditAccountEntity>;
  getSourceBatchUsage(ctx: TenantContext, sourceDomain: string, sourceRefId: string, tx?: TenantTx): Promise<SourceBatchUsage>;
  /** 按来源列出积分桶（退款试算按服务月/额外赠分拆分净消耗，P1-2） */
  listSourceBuckets(ctx: TenantContext, sourceDomain: string, sourceRefId: string, tx?: TenantTx): Promise<CreditBucketEntity[]>;
  getUsageTrend(ctx: TenantContext, days: 7 | 30): Promise<CreditUsageTrendResult>;
  getHoldById(ctx: TenantContext, holdId: HoldId): Promise<CreditHoldEntity | null>;

  // 管理端跨租户只读视图
  listAccountsAdmin(filter: ListCreditAccountsFilter): Promise<PagedResult<CreditAccountEntity>>;
  listBucketsAdmin(filter: ListCreditBucketsFilter): Promise<PagedResult<CreditBucketEntity>>;
  listLedgerAdmin(filter: ListCreditLedgerFilter): Promise<PagedResult<CreditLedgerWithAllocations>>;
  listHoldsAdmin(filter: ListCreditHoldsFilter): Promise<PagedResult<CreditHoldEntity>>;
  getBalancesByTenantIds(tenantIds: readonly TenantId[]): Promise<Map<TenantId, number>>;

  /** 平台级通用到期桶扫描（业务无关，支撑下游守护任务检索到期来源桶） */
  listExpiredBucketsBySourcePlatform(filter: ExpiredBucketSourceFilter): Promise<ExpiredBucketCursorRow[]>;
  countExpiredBucketsBySourceAfterPlatform(
    filter: Omit<ExpiredBucketSourceFilter, 'limit'>,
  ): Promise<number>;
  readPlatformNowText(): Promise<PgTimestamptz>;
  readCarryoverWindowStart(freezeAt: PgTimestamptz): Promise<PgTimestamptz>;

  /** 查询租户指定桶对应的不可变 EXPIRE 核销流水真实过期点数（显式 tenantId 过滤） */
  findExpiredBucketLedgerPoints(
    tenantId: TenantId,
    bucketIds: readonly BucketId[],
  ): Promise<Map<BucketId, number>>;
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

    async getSpendableSummary(ctx) {
      const now = new Date();
      return store.withTenantTx(ctx.tenantId, async (tx) => {
        const acc = await store.findAccount(tx, ctx.tenantId);
        if (!acc) {
          return {
            tenantId: ctx.tenantId,
            status: 'ACTIVE',
            availablePoints: 0,
            spendableNetAvailablePoints: 0,
            totalNetAvailablePoints: 0,
            hasRefundPausedBuckets: false,
            heldPoints: 0,
            overdraftPoints: 0,
          };
        }
        const activeBuckets = await store.listActiveBuckets(tx, ctx.tenantId);
        const spendable = await bucketsSpendableDuringRefundPause(tx, ctx.tenantId, activeBuckets);
        const availablePoints = activeBuckets
          .filter((b) => b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > now.getTime()))
          .reduce((s, b) => s + b.remainingPoints, 0);
        const spendableNetAvailablePoints = computeSignedNetAvailable({
          activeBuckets: spendable,
          heldPoints: acc.heldPoints,
          overdraftPoints: acc.overdraftPoints,
          now,
        });
        const totalNetAvailablePoints = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: acc.heldPoints,
          overdraftPoints: acc.overdraftPoints,
          now,
        });
        return {
          tenantId: ctx.tenantId,
          status: acc.status,
          availablePoints,
          spendableNetAvailablePoints,
          totalNetAvailablePoints,
          hasRefundPausedBuckets: spendable.length < activeBuckets.length,
          heldPoints: acc.heldPoints,
          overdraftPoints: acc.overdraftPoints,
        };
      });
    },

    async findLedgerByIdempotencyKey(ctx, idempotencyKey) {
      return store.withTenantTx(ctx.tenantId, (tx) =>
        store.findLedgerByIdempotencyKey(tx, ctx.tenantId, idempotencyKey),
      );
    },

    async listBuckets(ctx, filter) {
      const res = await store.withTenantTx(ctx.tenantId, (tx) =>
        store.listBucketsPaged(tx, {
          sortBy: 'deduction_order',
          ...filter,
          tenantId: ctx.tenantId,
        }),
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

    lockRefundAccount: (tx, tenantId) => store.ensureAndLockAccount(tx, tenantId),
    async getSourceBatchUsage(ctx, sourceDomain, sourceRefId, currentTx) {
      const now = new Date();
      const read = async (tx: import('./domain/credit.types.js').CreditTxHandle) => {
        const buckets = await store.findBucketsBySource(tx, ctx.tenantId, sourceDomain, sourceRefId);
        const repaidOverdraftPoints = await store.sumOverdraftRepaidBySource(tx, ctx.tenantId, sourceDomain, sourceRefId);
        const bucketTotal = buckets.reduce((s, b) => s + b.totalPoints, 0);
        const remainingPoints = buckets
          .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0 && (b.expiresAt === null || b.expiresAt.getTime() > now.getTime()))
          .reduce((s, b) => s + b.remainingPoints, 0);
        const grantedPoints = bucketTotal + repaidOverdraftPoints;
        // 899 B-12：已过期未用积分与已回收桶不是真实消耗；通过 EXPIRE 流水反查已过期核销点数并排除 REVOKED 桶
        const expiredBucketIds = buckets.filter((b) => b.status === 'EXPIRED').map((b) => b.id);
        const expiredLedgerPointsMap =
          expiredBucketIds.length > 0
            ? await store.findExpiredBucketLedgerPoints(tx, ctx.tenantId, expiredBucketIds)
            : new Map<BucketId, number>();
        const consumedPoints = buckets.reduce((s, b) => {
          if (b.status === 'REVOKED') return s;
          const expiredUnspent = b.status === 'EXPIRED' ? (expiredLedgerPointsMap.get(b.id) ?? 0) : 0;
          return s + Math.max(0, b.totalPoints - b.remainingPoints - expiredUnspent);
        }, 0);
        return {
          sourceDomain,
          sourceRefId,
          grantedPoints,
          repaidOverdraftPoints,
          consumedPoints,
          remainingPoints,
        };
      };
      return currentTx ? read(currentTx) : store.withTenantTx(ctx.tenantId, read);
    },

    async listSourceBuckets(ctx, sourceDomain, sourceRefId, currentTx) {
      const read = (tx: import('./domain/credit.types.js').CreditTxHandle) =>
        store.findBucketsBySource(tx, ctx.tenantId, sourceDomain, sourceRefId);
      return currentTx ? read(currentTx) : store.withTenantTx(ctx.tenantId, read);
    },

    async getUsageTrend(ctx, days) {
      const nowMs = Date.now();
      const todayDay = toShanghaiDayString(nowMs);
      const startDay = toShanghaiDayString(nowMs - (days - 1) * 86_400_000);
      const fromUtc = new Date(`${startDay}T00:00:00.000+08:00`);
      const toUtc = new Date(`${todayDay}T23:59:59.999+08:00`);

      const aggregated = await store.withTenantTx(ctx.tenantId, (tx) =>
        store.aggregateDailyTrend(tx, ctx.tenantId, fromUtc, toUtc),
      );
      const map = new Map(aggregated.map((r) => [r.day, r]));
      const points: CreditUsageTrendPoint[] = [];
      let totalConsumedPoints = 0;
      let totalGrantedPoints = 0;

      for (let i = days - 1; i >= 0; i -= 1) {
        const day = toShanghaiDayString(nowMs - i * 86_400_000);
        const row = map.get(day);
        const consumedPoints = row?.consumedPoints ?? 0;
        const grantedPoints = row?.grantedPoints ?? 0;
        totalConsumedPoints += consumedPoints;
        totalGrantedPoints += grantedPoints;
        points.push({ date: day, consumedPoints, grantedPoints });
      }

      return { days, totalConsumedPoints, totalGrantedPoints, points };
    },

    async getHoldById(ctx, holdId) {
      return store.withTenantTx(ctx.tenantId, (tx) => store.findHoldById(tx, ctx.tenantId, holdId));
    },

    async listAccountsAdmin(filter) {
      const res = await store.withAdminTx((tx) => store.listAccountsPaged(tx, filter));
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async listBucketsAdmin(filter) {
      const res = await store.withAdminTx((tx) =>
        store.listBucketsPaged(tx, { sortBy: 'created_desc', ...filter }),
      );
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

    async listExpiredBucketsBySourcePlatform(filter) {
      return store.withAdminTx((tx) => store.listExpiredBucketsBySourcePlatform(tx, filter));
    },

    async countExpiredBucketsBySourceAfterPlatform(filter) {
      return store.withAdminTx((tx) => store.countExpiredBucketsBySourceAfterPlatform(tx, filter));
    },

    async readPlatformNowText() {
      return store.withAdminTx((tx) => store.readPlatformNowText(tx));
    },

    async readCarryoverWindowStart(freezeAt) {
      return store.withAdminTx((tx) => store.readCarryoverWindowStart(tx, freezeAt));
    },

    async findExpiredBucketLedgerPoints(tenantId, bucketIds) {
      if (bucketIds.length === 0) return new Map();
      return store.withTenantTx(tenantId, (tx) =>
        store.findExpiredBucketLedgerPoints(tx, tenantId, bucketIds),
      );
    },
  };
}
