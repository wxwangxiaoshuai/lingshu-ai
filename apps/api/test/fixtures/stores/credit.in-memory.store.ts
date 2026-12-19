import { asPgTimestamptz, type BucketId, type HoldId, type LedgerId, type PgTimestamptz, type TenantId } from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../in-memory-db.js';
import type {
  CreditAccountEntity,
  CreditBucketEntity,
  CreditHoldEntity,
  CreditLedgerAllocationEntity,
  CreditLedgerEntity,
  CreditStorePort,
  CreditTxHandle,
} from '@lingshu/core-domains/credit';

const IN_MEM_TX: CreditTxHandle = { __inMemoryCreditTx: true };

/** 无 PG 单测用内存 CreditStorePort（带事务回滚快照与按租户串行锁模拟） */
export function createInMemoryCreditStore(state: InMemoryDatabaseState): CreditStorePort {
  const tenantChains = new Map<TenantId, Promise<unknown>>();

  function runSerialized<T>(tenantId: TenantId, fn: () => Promise<T>): Promise<T> {
    const prev = tenantChains.get(tenantId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    tenantChains.set(tenantId, next);
    return next;
  }

  return {
    async withTenantTx<T>(tenantId: TenantId, fn: (tx: CreditTxHandle) => Promise<T>): Promise<T> {
      return runSerialized(tenantId, async () => {
        const snapAccounts = new Map(state.creditAccounts);
        const snapBuckets = new Map(state.creditBuckets);
        const snapHolds = new Map(state.creditHolds);
        const snapLedger = new Map(state.creditLedger);
        const snapAllocs = new Map(state.creditLedgerAllocations);
        const snapAuditsLen = state.auditLogs.length;
        try {
          return await fn(IN_MEM_TX);
        } catch (err) {
          state.creditAccounts.clear();
          snapAccounts.forEach((v, k) => state.creditAccounts.set(k, v));
          state.creditBuckets.clear();
          snapBuckets.forEach((v, k) => state.creditBuckets.set(k, v));
          state.creditHolds.clear();
          snapHolds.forEach((v, k) => state.creditHolds.set(k, v));
          state.creditLedger.clear();
          snapLedger.forEach((v, k) => state.creditLedger.set(k, v));
          state.creditLedgerAllocations.clear();
          snapAllocs.forEach((v, k) => state.creditLedgerAllocations.set(k, v));
          state.auditLogs.length = snapAuditsLen;
          throw err;
        }
      });
    },

    async withAdminTx<T>(fn: (tx: CreditTxHandle) => Promise<T>): Promise<T> {
      return fn(IN_MEM_TX);
    },

    async findAccount(_tx, tenantId) {
      return state.creditAccounts.get(tenantId) ?? null;
    },

    async ensureAndLockAccount(_tx, tenantId) {
      let acc = state.creditAccounts.get(tenantId);
      if (!acc) {
        const now = new Date();
        acc = {
          tenantId,
          status: 'ACTIVE',
          totalRemainingPoints: 0,
          heldPoints: 0,
          overdraftPoints: 0,
          version: 0,
          frozenReason: null,
          frozenAt: null,
          createdAt: now,
          updatedAt: now,
        };
        state.creditAccounts.set(tenantId, acc);
      }
      return acc;
    },

    async updateAccountSnapshot(_tx, tenantId, input) {
      const acc = state.creditAccounts.get(tenantId)!;
      const updated: CreditAccountEntity = {
        ...acc,
        totalRemainingPoints: input.totalRemainingPoints,
        heldPoints: input.heldPoints,
        overdraftPoints: input.overdraftPoints,
        version: input.incrementVersion ? acc.version + 1 : acc.version,
        updatedAt: new Date(),
      };
      state.creditAccounts.set(tenantId, updated);
      return updated;
    },

    async updateAccountStatus(_tx, tenantId, input) {
      const acc = state.creditAccounts.get(tenantId)!;
      const updated: CreditAccountEntity = {
        ...acc,
        status: input.status,
        frozenReason: input.frozenReason,
        frozenAt: input.frozenAt,
        version: acc.version + 1,
        updatedAt: new Date(),
      };
      state.creditAccounts.set(tenantId, updated);
      return updated;
    },

    async insertBucket(_tx, row) {
      const now = new Date();
      const entity: CreditBucketEntity = { ...row, createdAt: now, updatedAt: now };
      state.creditBuckets.set(entity.id, entity);
      return entity;
    },

    async listActiveBuckets(_tx, tenantId) {
      return [...state.creditBuckets.values()]
        .filter((b) => b.tenantId === tenantId && b.status === 'ACTIVE')
        .sort((a, b) => {
          if (a.priority !== b.priority) return a.priority - b.priority;
          const ae = a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
          const be = b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
          if (ae !== be) return ae - be;
          return a.createdAt.getTime() - b.createdAt.getTime();
        });
    },

    async findExpiredActiveBuckets(_tx, tenantId, now) {
      const nowMs = typeof now === 'string' ? Date.parse(now) : now.getTime();
      return [...state.creditBuckets.values()]
        .filter((b) => b.tenantId === tenantId && b.status === 'ACTIVE' && b.expiresAt !== null && b.expiresAt.getTime() <= nowMs)
        .sort((a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0) || a.id.localeCompare(b.id));
    },

    async markBucketExpired(_tx, tenantId, bucketId) {
      const b = state.creditBuckets.get(bucketId);
      if (b && b.tenantId === tenantId) {
        state.creditBuckets.set(bucketId, { ...b, remainingPoints: 0, status: 'EXPIRED', updatedAt: new Date() });
      }
    },

    async updateBucketBalance(_tx, tenantId, bucketId, remainingPoints, status) {
      const b = state.creditBuckets.get(bucketId);
      if (b && b.tenantId === tenantId) {
        state.creditBuckets.set(bucketId, { ...b, remainingPoints, status, updatedAt: new Date() });
      }
    },

    async findBucketsByIds(_tx, tenantId, ids) {
      const map = new Map<BucketId, CreditBucketEntity>();
      for (const id of ids) {
        const b = state.creditBuckets.get(id);
        if (b && b.tenantId === tenantId) map.set(id, b);
      }
      return map;
    },

    async findBucketsBySource(_tx, tenantId, sourceDomain, sourceRefId) {
      return [...state.creditBuckets.values()]
        .filter((b) => b.tenantId === tenantId && b.sourceDomain === sourceDomain && b.sourceRefId === sourceRefId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
    },

    async insertHold(_tx, row) {
      const now = new Date();
      const entity: CreditHoldEntity = {
        ...row,
        actualPoints: null,
        lateCommitted: false,
        ledgerId: null,
        releaseReason: null,
        createdAt: now,
        updatedAt: now,
        settledAt: null,
      };
      state.creditHolds.set(entity.id, entity);
      return entity;
    },

    async findHoldById(_tx, tenantId, holdId) {
      const h = state.creditHolds.get(holdId);
      return h && h.tenantId === tenantId ? h : null;
    },

    async findHoldForUpdate(_tx, tenantId, holdId) {
      const h = state.creditHolds.get(holdId);
      return h && h.tenantId === tenantId ? h : null;
    },

    async updateHoldExpiresAt(_tx, tenantId, holdId, expiresAt) {
      const h = state.creditHolds.get(holdId);
      if (h && h.tenantId === tenantId) {
        state.creditHolds.set(holdId, { ...h, expiresAt, updatedAt: new Date() });
      }
    },

    async findHoldByIdempotencyKey(_tx, tenantId, idempotencyKey) {
      for (const h of state.creditHolds.values()) {
        if (h.tenantId === tenantId && h.idempotencyKey === idempotencyKey) return h;
      }
      return null;
    },

    async countActiveHolds(_tx, tenantId) {
      let count = 0;
      for (const h of state.creditHolds.values()) {
        if (h.tenantId === tenantId && h.status === 'HELD') count += 1;
      }
      return count;
    },

    async markHoldCommitted(_tx, tenantId, input) {
      const h = state.creditHolds.get(input.holdId);
      if (h && h.tenantId === tenantId) {
        state.creditHolds.set(input.holdId, {
          ...h,
          status: 'COMMITTED',
          actualPoints: input.actualPoints,
          ledgerId: input.ledgerId,
          lateCommitted: input.lateCommitted,
          settledAt: input.settledAt,
          updatedAt: new Date(),
        });
      }
    },

    async listPendingFeeEvidencePlatform() {
      // 历史账本夹具只覆盖普通 Hold；待核费用仍必须由真机用例验证。
      if ([...state.creditHolds.values()].some((hold) => hold.meta?.pendingFee)) {
        throw new Error('待核费用需要真实 PostgreSQL');
      }
      return [];
    },
    async bindModelDispatch() {
      throw new Error('模型派发保护需要真实 PostgreSQL');
    },
    async pendingFeeClock() {
      throw new Error('待核费用需要真实 PostgreSQL');
    },
    async updatePendingFee() {
      throw new Error('待核费用需要真实 PostgreSQL');
    },
    async markHoldReleased(_tx, tenantId, holdId, reason, settledAt) {
      const h = state.creditHolds.get(holdId);
      if (h && h.tenantId === tenantId) {
        state.creditHolds.set(holdId, {
          ...h,
          status: 'RELEASED',
          releaseReason: reason,
          settledAt,
          updatedAt: new Date(),
        });
      }
    },

    async markHoldExpiredIfStillHeld(_tx, tenantId, holdId, now) {
      const h = state.creditHolds.get(holdId);
      if (!h || h.tenantId !== tenantId || h.status !== 'HELD' || h.expiresAt.getTime() > now.getTime()) {
        return null;
      }
      const updated: CreditHoldEntity = {
        ...h,
        status: 'EXPIRED',
        releaseReason: 'HOLD_TIMEOUT_SWEEP',
        settledAt: now,
        updatedAt: now,
      };
      state.creditHolds.set(holdId, updated);
      return updated;
    },

    async insertLedger(_tx, row) {
      const entity: CreditLedgerEntity = {
        id: row.id,
        tenantId: row.tenantId,
        idempotencyKey: row.idempotencyKey,
        requestFingerprint: row.requestFingerprint,
        entryType: row.entryType,
        meterKey: row.meterKey,
        deltaPoints: row.deltaPoints,
        overdraftDelta: row.overdraftDelta,
        balanceAfterPoints: row.balanceAfterPoints,
        overdraftAfterPoints: row.overdraftAfterPoints,
        costCnyMicros: row.costCnyMicros,
        revenueCnyMicros: row.revenueCnyMicros,
        holdId: row.holdId ?? null,
        relatedLedgerId: row.relatedLedgerId ?? null,
        sourceDomain: row.sourceDomain ?? null,
        sourceType: row.sourceType ?? null,
        sourceRefId: row.sourceRefId ?? null,
        storeId: row.storeId ?? null,
        actorId: row.actorId ?? null,
        meta: row.meta,
        createdAt: new Date(),
      };
      state.creditLedger.set(entity.id, entity);
      return entity;
    },

    async findLedgerById(_tx, tenantId, ledgerId) {
      const l = state.creditLedger.get(ledgerId);
      return l && l.tenantId === tenantId ? l : null;
    },

    async findLedgerByIdempotencyKey(_tx, tenantId, idempotencyKey) {
      for (const l of state.creditLedger.values()) {
        if (l.tenantId === tenantId && l.idempotencyKey === idempotencyKey) return l;
      }
      return null;
    },

    async findLedgersByIdempotencyKeys(_tx, tenantId, keys) {
      const keySet = new Set(keys);
      return [...state.creditLedger.values()].filter((l) => l.tenantId === tenantId && keySet.has(l.idempotencyKey));
    },

    async sumRefundedByRelatedLedgerId(_tx, tenantId, relatedLedgerId) {
      let sum = 0;
      for (const l of state.creditLedger.values()) {
        if (l.tenantId === tenantId && l.relatedLedgerId === relatedLedgerId && l.entryType === 'REFUND') {
          sum += l.deltaPoints;
        }
      }
      return sum;
    },

    async sumOverdraftRepaidBySource(_tx, tenantId, sourceDomain, sourceRefId) {
      let sum = 0;
      for (const l of state.creditLedger.values()) {
        if (
          l.tenantId === tenantId &&
          l.sourceDomain === sourceDomain &&
          l.sourceRefId === sourceRefId &&
          l.entryType === 'OVERDRAFT_REPAY'
        ) {
          sum += l.deltaPoints;
        }
      }
      return sum;
    },

    async insertAllocations(_tx, rows) {
      const now = new Date();
      for (const r of rows) {
        const entity: CreditLedgerAllocationEntity = { ...r, createdAt: now };
        state.creditLedgerAllocations.set(entity.id, entity);
      }
    },

    async listAllocationsByLedgerId(_tx, tenantId, ledgerId) {
      return [...state.creditLedgerAllocations.values()]
        .filter((a) => a.tenantId === tenantId && a.ledgerId === ledgerId)
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async listAllocationsByLedgerIds(_tx, tenantId, ledgerIds) {
      const idSet = new Set<LedgerId>(ledgerIds);
      return [...state.creditLedgerAllocations.values()]
        .filter((a) => idSet.has(a.ledgerId) && (!tenantId || a.tenantId === tenantId))
        .sort((a, b) => a.id.localeCompare(b.id));
    },

    async computeInvariantAggregates(_tx, tenantId) {
      let activeBucketsSum = 0;
      for (const b of state.creditBuckets.values()) {
        if (b.tenantId === tenantId && b.status === 'ACTIVE') activeBucketsSum += b.remainingPoints;
      }
      let activeHoldsSum = 0;
      for (const h of state.creditHolds.values()) {
        if (h.tenantId === tenantId && h.status === 'HELD') activeHoldsSum += h.estimatedPoints;
      }
      let ledgerDeltaSum = 0;
      for (const l of state.creditLedger.values()) {
        if (l.tenantId === tenantId) ledgerDeltaSum += l.deltaPoints;
      }
      return { activeBucketsSum, activeHoldsSum, ledgerDeltaSum };
    },

    async findExpiredHoldKeys(_tx, input) {
      const nowMs = input.now.getTime();
      return [...state.creditHolds.values()]
        .filter((h) => h.status === 'HELD' && h.expiresAt.getTime() <= nowMs && (!input.tenantId || h.tenantId === input.tenantId))
        .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
        .slice(0, input.limit)
        .map((h) => ({ tenantId: h.tenantId, holdId: h.id as HoldId }));
    },

    async findTenantIdsWithExpiredBuckets(_tx, now, limit) {
      const nowMs = now.getTime();
      const set = new Set<TenantId>();
      for (const b of state.creditBuckets.values()) {
        if (b.status === 'ACTIVE' && b.expiresAt !== null && b.expiresAt.getTime() <= nowMs) {
          set.add(b.tenantId);
          if (set.size >= limit) break;
        }
      }
      return [...set];
    },

    async readPlatformNowText() {
      return asPgTimestamptz(new Date().toISOString());
    },

    async readCarryoverWindowStart(_tx, freezeAt) {
      return asPgTimestamptz(new Date(Date.parse(freezeAt) - 35 * 86_400_000).toISOString());
    },

    async listAccountCursorsPlatform(_tx, input) {
      const freezeMs = Date.parse(input.freezeAt);
      const rows = [...state.creditAccounts.values()]
        .filter((a) => a.createdAt.getTime() <= freezeMs)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.tenantId.localeCompare(b.tenantId));
      const after = input.after;
      const sliced = after
        ? rows.filter(
            (a) =>
              a.createdAt.getTime() > Date.parse(after.createdAt) ||
              (a.createdAt.getTime() === Date.parse(after.createdAt) && a.tenantId > after.tenantId),
          )
        : rows;
      return sliced.slice(0, input.limit).map((a) => ({
        tenantId: a.tenantId,
        createdAt: asPgTimestamptz(a.createdAt.toISOString()),
      }));
    },

    async countAccountCursorsAfterPlatform(_tx, input) {
      const freezeMs = Date.parse(input.freezeAt);
      const rows = [...state.creditAccounts.values()].filter((a) => a.createdAt.getTime() <= freezeMs);
      const after = input.after;
      if (!after) return rows.length;
      return rows.filter(
        (a) =>
          a.createdAt.getTime() > Date.parse(after.createdAt) ||
          (a.createdAt.getTime() === Date.parse(after.createdAt) && a.tenantId > after.tenantId),
      ).length;
    },

    async listAccountsPaged(_tx, filter) {
      const all = [...state.creditAccounts.values()]
        .filter((a) => !filter.tenantId || a.tenantId === filter.tenantId)
        .filter((a) => !filter.status || a.status === filter.status)
        .filter((a) => filter.hasOverdraft === undefined || (filter.hasOverdraft ? a.overdraftPoints > 0 : a.overdraftPoints === 0))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      const start = (filter.page - 1) * filter.pageSize;
      return { items: all.slice(start, start + filter.pageSize), total: all.length };
    },

    async listBucketsPaged(_tx, filter) {
      const all = [...state.creditBuckets.values()]
        .filter((b) => !filter.tenantId || b.tenantId === filter.tenantId)
        .filter((b) => !filter.bucketCategory || b.bucketCategory === filter.bucketCategory)
        .filter((b) => !filter.status || b.status === filter.status)
        .filter((b) => !filter.sourceDomain || b.sourceDomain === filter.sourceDomain)
        .filter((b) => !filter.sourceRefId || b.sourceRefId === filter.sourceRefId)
        .sort((a, b) => a.priority - b.priority || b.createdAt.getTime() - a.createdAt.getTime());
      const start = (filter.page - 1) * filter.pageSize;
      return { items: all.slice(start, start + filter.pageSize), total: all.length };
    },

    async listLedgerPaged(_tx, filter) {
      const all = [...state.creditLedger.values()]
        .filter((l) => !filter.tenantId || l.tenantId === filter.tenantId)
        .filter((l) => !filter.entryType || l.entryType === filter.entryType)
        .filter((l) => !filter.meterKey || l.meterKey === filter.meterKey)
        .filter((l) => !filter.storeId || l.storeId === filter.storeId)
        .filter((l) => !filter.sourceDomain || l.sourceDomain === filter.sourceDomain)
        .filter((l) => !filter.sourceRefId || l.sourceRefId === filter.sourceRefId)
        .filter((l) => !filter.from || l.createdAt.getTime() >= filter.from.getTime())
        .filter((l) => !filter.to || l.createdAt.getTime() <= filter.to.getTime())
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
      const start = (filter.page - 1) * filter.pageSize;
      return { items: all.slice(start, start + filter.pageSize), total: all.length };
    },

    async listHoldsPaged(_tx, filter) {
      const all = [...state.creditHolds.values()]
        .filter((h) => !filter.tenantId || h.tenantId === filter.tenantId)
        .filter((h) => !filter.status || h.status === filter.status)
        .filter((h) => !filter.meterKey || h.meterKey === filter.meterKey)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const start = (filter.page - 1) * filter.pageSize;
      return { items: all.slice(start, start + filter.pageSize), total: all.length };
    },

    async sumAvailablePointsByTenantIds(_tx, tenantIds) {
      const nowMs = Date.now();
      const map = new Map<TenantId, number>();
      for (const id of tenantIds) map.set(id, 0);
      for (const b of state.creditBuckets.values()) {
        if (!map.has(b.tenantId)) continue;
        if (b.status !== 'ACTIVE' || b.remainingPoints <= 0) continue;
        if (b.expiresAt !== null && b.expiresAt.getTime() <= nowMs) continue;
        map.set(b.tenantId, (map.get(b.tenantId) ?? 0) + b.remainingPoints);
      }
      return map;
    },

    async aggregateDailyTrend(_tx, _tenantId, _fromUtc, _toUtc) {
      return [];
    },

    async listExpiredBucketsBySourcePlatform(_tx, filter) {
      const after = filter.after ?? null;
      return [...state.creditBuckets.values()]
        .filter((b) => b.sourceDomain === filter.sourceDomain && b.sourceType === filter.sourceType)
        .filter((b) => b.status === 'ACTIVE' || b.status === 'EXPIRED')
        .filter((b) => !filter.tenantIds || filter.tenantIds.includes(b.tenantId))
        .filter(
          (b) =>
            b.expiresAt !== null &&
            b.expiresAt.getTime() >= Date.parse(filter.expiredAfter) &&
            b.expiresAt.getTime() <= Date.parse(filter.expiredBefore),
        )
        .filter((b) => !filter.excludeMetaFlag || b.meta[filter.excludeMetaFlag] !== true)
        .filter((b) => {
          if (!after || !b.expiresAt) return true;
          const exp = b.expiresAt.getTime();
          const afterMs = Date.parse(after.expiresAt);
          return exp > afterMs || (exp === afterMs && b.id > after.id);
        })
        .sort((a, b) => (a.expiresAt?.getTime() ?? 0) - (b.expiresAt?.getTime() ?? 0) || a.id.localeCompare(b.id))
        .slice(0, filter.limit)
        .map((b) => ({ ...b, expiresAtText: asPgTimestamptz((b.expiresAt ?? new Date()).toISOString()) }));
    },

    async countExpiredBucketsBySourceAfterPlatform(_tx, filter) {
      const after = filter.after ?? null;
      return [...state.creditBuckets.values()]
        .filter((b) => b.sourceDomain === filter.sourceDomain && b.sourceType === filter.sourceType)
        .filter((b) => b.status === 'ACTIVE' || b.status === 'EXPIRED')
        .filter((b) => !filter.tenantIds || filter.tenantIds.includes(b.tenantId))
        .filter(
          (b) =>
            b.expiresAt !== null &&
            b.expiresAt.getTime() >= Date.parse(filter.expiredAfter) &&
            b.expiresAt.getTime() <= Date.parse(filter.expiredBefore),
        )
        .filter((b) => !filter.excludeMetaFlag || b.meta[filter.excludeMetaFlag] !== true)
        .filter((b) => {
          if (!after || !b.expiresAt) return true;
          const exp = b.expiresAt.getTime();
          const afterMs = Date.parse(after.expiresAt);
          return exp > afterMs || (exp === afterMs && b.id > after.id);
        }).length;
    },

    async findExpiredBucketLedgerPoints(_tx, tenantId, bucketIds) {
      const result = new Map<BucketId, number>();
      const keys = new Set(bucketIds.map((id) => `sys:expire:${id}`));
      for (const l of state.creditLedger.values()) {
        if (l.tenantId === tenantId && l.entryType === 'EXPIRE' && keys.has(l.idempotencyKey)) {
          const bid = l.idempotencyKey.replace(/^sys:expire:/, '') as BucketId;
          result.set(bid, Math.abs(l.deltaPoints));
        }
      }
      return result;
    },

    async appendAuditLog(_tx, input) {
      state.auditLogs.push({ ...input, createdAt: new Date() });
    },
  };
}
