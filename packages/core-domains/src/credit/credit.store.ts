import {
  auditRepository,
  creditRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AppendAuditLogInput,
  type CreditAccountRow,
  type CreditBucketRow,
  type CreditHoldRow,
  type CreditLedgerAllocationRow,
  type CreditLedgerRow,
  type LingShuDb,
  type ListCreditAccountsFilter,
  type ListCreditBucketsFilter,
  type ListCreditHoldsFilter,
  type ListCreditLedgerFilter,
  type PlatformTx,
  type TenantTx,
} from '@lingshu/db';
import type {
  BucketId,
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
  HoldId,
  LedgerAllocationId,
  LedgerId,
  PgTimestamptz,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type {
  AccountCursorRow,
  CreditAccountEntity,
  CreditBucketEntity,
  CreditExpireClock,
  CreditHoldEntity,
  CreditLedgerAllocationEntity,
  CreditLedgerEntity,
  CreditTxHandle,
  ExpiredBucketCursorRow,
  ExpiredBucketSourceFilter,
} from './domain/credit.types.js';

export interface InsertBucketRecord {
  readonly id: BucketId;
  readonly tenantId: TenantId;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly totalPoints: number;
  readonly remainingPoints: number;
  readonly status: CreditBucketStatus;
  readonly expiresAt: Date | null;
  readonly refundable: boolean;
  readonly unitValueMicros: number;
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly sourceRefId: string;
  readonly storeId: StoreId | null;
  readonly actorId: UserId | null;
  readonly meta: Record<string, unknown>;
}

export interface InsertHoldRecord {
  readonly id: HoldId;
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly meterKey: string;
  readonly estimatedPoints: number;
  readonly status: CreditHoldStatus;
  readonly allowOverdraft: boolean;
  readonly overdraftLimitPoints: number;
  readonly expiresAt: Date;
  readonly storeId: StoreId | null;
  readonly actorId: UserId | null;
  readonly bizRefId: string | null;
  readonly meta: Record<string, unknown>;
}

export interface InsertLedgerRecord {
  readonly id: LedgerId;
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly entryType: CreditLedgerEntryType;
  readonly meterKey: string;
  readonly deltaPoints: number;
  readonly overdraftDelta: number;
  readonly balanceAfterPoints: number;
  readonly overdraftAfterPoints: number;
  readonly costCnyMicros: number;
  readonly revenueCnyMicros: number;
  readonly holdId?: HoldId | null;
  readonly relatedLedgerId?: LedgerId | null;
  readonly sourceDomain?: string | null;
  readonly sourceType?: string | null;
  readonly sourceRefId?: string | null;
  readonly storeId?: StoreId | null;
  readonly actorId?: UserId | null;
  readonly meta: Record<string, unknown>;
}

export interface InsertAllocationRecord {
  readonly id: LedgerAllocationId;
  readonly tenantId: TenantId;
  readonly ledgerId: LedgerId;
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
  readonly unitValueMicros: number;
  readonly revenueCnyMicros: number;
}

export interface CreditStorePort {
  withTenantTx<T>(tenantId: TenantId, fn: (tx: CreditTxHandle) => Promise<T>): Promise<T>;
  withAdminTx<T>(fn: (tx: CreditTxHandle) => Promise<T>): Promise<T>;

  findAccount(tx: CreditTxHandle, tenantId: TenantId): Promise<CreditAccountEntity | null>;
  ensureAndLockAccount(tx: CreditTxHandle, tenantId: TenantId): Promise<CreditAccountEntity>;
  updateAccountSnapshot(
    tx: CreditTxHandle,
    tenantId: TenantId,
    input: {
      readonly totalRemainingPoints: number;
      readonly heldPoints: number;
      readonly overdraftPoints: number;
      readonly incrementVersion: boolean;
    },
  ): Promise<CreditAccountEntity>;
  updateAccountStatus(
    tx: CreditTxHandle,
    tenantId: TenantId,
    input: { readonly status: CreditAccountStatus; readonly frozenReason: string | null; readonly frozenAt: Date | null },
  ): Promise<CreditAccountEntity>;

  insertBucket(tx: CreditTxHandle, row: InsertBucketRecord): Promise<CreditBucketEntity>;
  listActiveBuckets(tx: CreditTxHandle, tenantId: TenantId): Promise<CreditBucketEntity[]>;
  findExpiredActiveBuckets(tx: CreditTxHandle, tenantId: TenantId, now: CreditExpireClock): Promise<CreditBucketEntity[]>;
  markBucketExpired(tx: CreditTxHandle, tenantId: TenantId, bucketId: BucketId): Promise<void>;
  updateBucketBalance(
    tx: CreditTxHandle,
    tenantId: TenantId,
    bucketId: BucketId,
    remainingPoints: number,
    status: CreditBucketStatus,
  ): Promise<void>;
  findBucketsByIds(
    tx: CreditTxHandle,
    tenantId: TenantId,
    ids: readonly BucketId[],
  ): Promise<Map<BucketId, CreditBucketEntity>>;
  findBucketsBySource(
    tx: CreditTxHandle,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<CreditBucketEntity[]>;

  insertHold(tx: CreditTxHandle, row: InsertHoldRecord): Promise<CreditHoldEntity>;
  findHoldById(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldEntity | null>;
  findHoldForUpdate(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldEntity | null>;
  updateHoldExpiresAt(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId, expiresAt: Date): Promise<void>;
  findHoldByIdempotencyKey(
    tx: CreditTxHandle,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditHoldEntity | null>;
  countActiveHolds(tx: CreditTxHandle, tenantId: TenantId): Promise<number>;
  markHoldCommitted(
    tx: CreditTxHandle,
    tenantId: TenantId,
    input: {
      readonly holdId: HoldId;
      readonly actualPoints: number;
      readonly ledgerId: LedgerId;
      readonly lateCommitted: boolean;
      readonly settledAt: Date;
    },
  ): Promise<void>;
  bindModelDispatch(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId, actionId: string): Promise<boolean>;
  pendingFeeClock(tx: CreditTxHandle): Promise<Date>;
  updatePendingFee(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId,
    pendingFee: Record<string, unknown>, expiresAt: Date): Promise<void>;
  appendLatePendingFeeEvidence(tx: CreditTxHandle, tenantId: TenantId, holdId: HoldId,
    lateEvidence: readonly Record<string, unknown>[]): Promise<void>;
  markHoldReleased(
    tx: CreditTxHandle,
    tenantId: TenantId,
    holdId: HoldId,
    reason: string,
    settledAt: Date,
  ): Promise<void>;
  markHoldExpiredIfStillHeld(
    tx: CreditTxHandle,
    tenantId: TenantId,
    holdId: HoldId,
    now: Date,
  ): Promise<CreditHoldEntity | null>;

  insertLedger(tx: CreditTxHandle, row: InsertLedgerRecord): Promise<CreditLedgerEntity>;
  findLedgerById(tx: CreditTxHandle, tenantId: TenantId, ledgerId: LedgerId): Promise<CreditLedgerEntity | null>;
  findLedgerByIdempotencyKey(
    tx: CreditTxHandle,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditLedgerEntity | null>;
  findLedgersByIdempotencyKeys(
    tx: CreditTxHandle,
    tenantId: TenantId,
    keys: readonly string[],
  ): Promise<CreditLedgerEntity[]>;
  sumRefundedByRelatedLedgerId(tx: CreditTxHandle, tenantId: TenantId, relatedLedgerId: LedgerId): Promise<number>;
  sumOverdraftRepaidBySource(
    tx: CreditTxHandle,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<number>;

  insertAllocations(tx: CreditTxHandle, rows: readonly InsertAllocationRecord[]): Promise<void>;
  listAllocationsByLedgerId(
    tx: CreditTxHandle,
    tenantId: TenantId,
    ledgerId: LedgerId,
  ): Promise<CreditLedgerAllocationEntity[]>;
  listAllocationsByLedgerIds(
    tx: CreditTxHandle,
    tenantId: TenantId | undefined,
    ledgerIds: readonly LedgerId[],
  ): Promise<CreditLedgerAllocationEntity[]>;

  computeInvariantAggregates(
    tx: CreditTxHandle,
    tenantId: TenantId,
  ): Promise<{ activeBucketsSum: number; activeHoldsSum: number; ledgerDeltaSum: number }>;

  listPendingFeeEvidencePlatform(tx: CreditTxHandle, limit: number, tenantId?: TenantId): Promise<CreditHoldEntity[]>;
  findExpiredHoldKeys(
    tx: CreditTxHandle,
    input: { readonly now: Date; readonly limit: number; readonly tenantId?: TenantId },
  ): Promise<{ readonly tenantId: TenantId; readonly holdId: HoldId }[]>;
  findTenantIdsWithExpiredBuckets(tx: CreditTxHandle, now: Date, limit: number): Promise<TenantId[]>;
  readPlatformNowText(tx: CreditTxHandle): Promise<PgTimestamptz>;
  readCarryoverWindowStart(tx: CreditTxHandle, freezeAt: PgTimestamptz): Promise<PgTimestamptz>;
  listAccountCursorsPlatform(
    tx: CreditTxHandle,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
      readonly limit: number;
    },
  ): Promise<ReadonlyArray<AccountCursorRow>>;
  countAccountCursorsAfterPlatform(
    tx: CreditTxHandle,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
    },
  ): Promise<number>;

  listAccountsPaged(
    tx: CreditTxHandle,
    filter: ListCreditAccountsFilter,
  ): Promise<{ items: CreditAccountEntity[]; total: number }>;
  listBucketsPaged(
    tx: CreditTxHandle,
    filter: ListCreditBucketsFilter,
  ): Promise<{ items: CreditBucketEntity[]; total: number }>;
  listLedgerPaged(
    tx: CreditTxHandle,
    filter: ListCreditLedgerFilter,
  ): Promise<{ items: CreditLedgerEntity[]; total: number }>;
  listHoldsPaged(
    tx: CreditTxHandle,
    filter: ListCreditHoldsFilter,
  ): Promise<{ items: CreditHoldEntity[]; total: number }>;
  sumAvailablePointsByTenantIds(tx: CreditTxHandle, tenantIds: readonly TenantId[]): Promise<Map<TenantId, number>>;
  aggregateDailyTrend(
    tx: CreditTxHandle,
    tenantId: TenantId,
    fromUtc: Date,
    toUtc: Date,
  ): Promise<Array<{ day: string; consumedPoints: number; grantedPoints: number }>>;
  listExpiredBucketsBySourcePlatform(
    tx: CreditTxHandle,
    filter: ExpiredBucketSourceFilter,
  ): Promise<ExpiredBucketCursorRow[]>;
  countExpiredBucketsBySourceAfterPlatform(
    tx: CreditTxHandle,
    filter: Omit<ExpiredBucketSourceFilter, 'limit'>,
  ): Promise<number>;
  findExpiredBucketLedgerPoints(
    tx: CreditTxHandle,
    tenantId: TenantId,
    bucketIds: readonly BucketId[],
  ): Promise<Map<BucketId, number>>;

  appendAuditLog(tx: CreditTxHandle, input: AppendAuditLogInput): Promise<void>;
}

function toAccount(r: CreditAccountRow): CreditAccountEntity {
  return {
    tenantId: r.tenantId as TenantId,
    status: r.status,
    totalRemainingPoints: Number(r.totalRemainingPoints),
    heldPoints: Number(r.heldPoints),
    overdraftPoints: Number(r.overdraftPoints),
    version: Number(r.version),
    frozenReason: r.frozenReason,
    frozenAt: r.frozenAt,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toBucket(r: CreditBucketRow): CreditBucketEntity {
  return {
    id: r.id as BucketId,
    tenantId: r.tenantId as TenantId,
    bucketCategory: r.bucketCategory,
    priority: r.priority,
    totalPoints: Number(r.totalPoints),
    remainingPoints: Number(r.remainingPoints),
    status: r.status,
    expiresAt: r.expiresAt,
    refundable: r.refundable,
    unitValueMicros: Number(r.unitValueMicros),
    sourceDomain: r.sourceDomain,
    sourceType: r.sourceType,
    sourceRefId: r.sourceRefId,
    storeId: (r.storeId as StoreId | null) ?? null,
    actorId: (r.actorId as UserId | null) ?? null,
    meta: r.meta ?? {},
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function toHold(r: CreditHoldRow): CreditHoldEntity {
  return {
    id: r.id as HoldId,
    tenantId: r.tenantId as TenantId,
    idempotencyKey: r.idempotencyKey,
    requestFingerprint: r.requestFingerprint,
    meterKey: r.meterKey,
    estimatedPoints: Number(r.estimatedPoints),
    actualPoints: r.actualPoints === null ? null : Number(r.actualPoints),
    status: r.status,
    lateCommitted: r.lateCommitted,
    allowOverdraft: r.allowOverdraft,
    overdraftLimitPoints: Number(r.overdraftLimitPoints),
    expiresAt: r.expiresAt,
    ledgerId: (r.ledgerId as LedgerId | null) ?? null,
    storeId: (r.storeId as StoreId | null) ?? null,
    actorId: (r.actorId as UserId | null) ?? null,
    bizRefId: r.bizRefId,
    releaseReason: r.releaseReason,
    meta: r.meta ?? {},
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    settledAt: r.settledAt,
  };
}

function toLedger(r: CreditLedgerRow): CreditLedgerEntity {
  return {
    id: r.id as LedgerId,
    tenantId: r.tenantId as TenantId,
    idempotencyKey: r.idempotencyKey,
    requestFingerprint: r.requestFingerprint,
    entryType: r.entryType,
    meterKey: r.meterKey,
    deltaPoints: Number(r.deltaPoints),
    overdraftDelta: Number(r.overdraftDelta),
    balanceAfterPoints: Number(r.balanceAfterPoints),
    overdraftAfterPoints: Number(r.overdraftAfterPoints),
    costCnyMicros: Number(r.costCnyMicros),
    revenueCnyMicros: Number(r.revenueCnyMicros),
    holdId: (r.holdId as HoldId | null) ?? null,
    relatedLedgerId: (r.relatedLedgerId as LedgerId | null) ?? null,
    sourceDomain: r.sourceDomain,
    sourceType: r.sourceType,
    sourceRefId: r.sourceRefId,
    storeId: (r.storeId as StoreId | null) ?? null,
    actorId: (r.actorId as UserId | null) ?? null,
    meta: r.meta ?? {},
    createdAt: r.createdAt,
  };
}

function toAllocation(r: CreditLedgerAllocationRow): CreditLedgerAllocationEntity {
  return {
    id: r.id as LedgerAllocationId,
    tenantId: r.tenantId as TenantId,
    ledgerId: r.ledgerId as LedgerId,
    bucketId: r.bucketId as BucketId,
    deltaPoints: Number(r.deltaPoints),
    unitValueMicros: Number(r.unitValueMicros),
    revenueCnyMicros: Number(r.revenueCnyMicros),
    createdAt: r.createdAt,
  };
}

export function createPgCreditStore(db: LingShuDb): CreditStorePort {
  const asPg = (tx: CreditTxHandle) => tx as TenantTx;
  const asPlatformPg = (tx: CreditTxHandle) => tx as PlatformTx;

  return {
    withTenantTx: (tenantId, fn) => withTenantTransaction(db, tenantId, (tx) => fn(tx)),
    withAdminTx: (fn) => withPlatformAdminTransaction(db, (tx) => fn(tx)),

    async findAccount(tx, tenantId) {
      const row = await creditRepository.findAccount(asPg(tx), tenantId);
      return row ? toAccount(row) : null;
    },
    async ensureAndLockAccount(tx, tenantId) {
      return toAccount(await creditRepository.ensureAndLockAccount(asPg(tx), tenantId));
    },
    async updateAccountSnapshot(tx, tenantId, input) {
      return toAccount(await creditRepository.updateAccountSnapshot(asPg(tx), tenantId, input));
    },
    async updateAccountStatus(tx, tenantId, input) {
      return toAccount(await creditRepository.updateAccountStatus(asPg(tx), tenantId, input));
    },

    async insertBucket(tx, row) {
      return toBucket(await creditRepository.insertBucket(asPg(tx), row));
    },
    async listActiveBuckets(tx, tenantId) {
      return (await creditRepository.listActiveBuckets(asPg(tx), tenantId)).map(toBucket);
    },
    async findExpiredActiveBuckets(tx, tenantId, now) {
      return (await creditRepository.findExpiredActiveBuckets(asPg(tx), tenantId, now)).map(toBucket);
    },
    markBucketExpired: (tx, tenantId, bucketId) => creditRepository.markBucketExpired(asPg(tx), tenantId, bucketId),
    updateBucketBalance: (tx, tenantId, bucketId, remainingPoints, status) =>
      creditRepository.updateBucketBalance(asPg(tx), tenantId, bucketId, remainingPoints, status),
    async findBucketsByIds(tx, tenantId, ids) {
      const rows = await creditRepository.findBucketsByIds(asPg(tx), tenantId, ids);
      const map = new Map<BucketId, CreditBucketEntity>();
      for (const r of rows) map.set(r.id as BucketId, toBucket(r));
      return map;
    },
    async findBucketsBySource(tx, tenantId, sourceDomain, sourceRefId) {
      return (await creditRepository.findBucketsBySource(asPg(tx), tenantId, sourceDomain, sourceRefId)).map(toBucket);
    },

    async insertHold(tx, row) {
      return toHold(await creditRepository.insertHold(asPg(tx), row));
    },
    async findHoldById(tx, tenantId, holdId) {
      const row = await creditRepository.findHoldById(asPg(tx), tenantId, holdId);
      return row ? toHold(row) : null;
    },
    async findHoldForUpdate(tx, tenantId, holdId) {
      const row = await creditRepository.findHoldForUpdate(asPg(tx), tenantId, holdId);
      return row ? toHold(row) : null;
    },
    updateHoldExpiresAt: (tx, tenantId, holdId, expiresAt) =>
      creditRepository.updateHoldExpiresAt(asPg(tx), tenantId, holdId, expiresAt),
    async findHoldByIdempotencyKey(tx, tenantId, idempotencyKey) {
      const row = await creditRepository.findHoldByIdempotencyKey(asPg(tx), tenantId, idempotencyKey);
      return row ? toHold(row) : null;
    },
    countActiveHolds: (tx, tenantId) => creditRepository.countActiveHolds(asPg(tx), tenantId),
    markHoldCommitted: (tx, tenantId, input) => creditRepository.markHoldCommitted(asPg(tx), tenantId, input),
    bindModelDispatch: (tx, tenantId, holdId, actionId) =>
      creditRepository.bindModelDispatch(asPg(tx), tenantId, holdId, actionId),
    pendingFeeClock: tx => creditRepository.pendingFeeClock(asPg(tx)),
    updatePendingFee: (tx, tenantId, holdId, pendingFee, expiresAt) =>
      creditRepository.updatePendingFee(asPg(tx), tenantId, holdId, pendingFee, expiresAt),
    appendLatePendingFeeEvidence: (tx, tenantId, holdId, lateEvidence) =>
      creditRepository.appendLatePendingFeeEvidence(asPg(tx), tenantId, holdId, lateEvidence),
    markHoldReleased: (tx, tenantId, holdId, reason, settledAt) =>
      creditRepository.markHoldReleased(asPg(tx), tenantId, holdId, reason, settledAt),
    async markHoldExpiredIfStillHeld(tx, tenantId, holdId, now) {
      const row = await creditRepository.markHoldExpiredIfStillHeld(asPg(tx), tenantId, holdId, now);
      return row ? toHold(row) : null;
    },

    async insertLedger(tx, row) {
      return toLedger(await creditRepository.insertLedger(asPg(tx), row));
    },
    async findLedgerById(tx, tenantId, ledgerId) {
      const row = await creditRepository.findLedgerById(asPg(tx), tenantId, ledgerId);
      return row ? toLedger(row) : null;
    },
    async findLedgerByIdempotencyKey(tx, tenantId, idempotencyKey) {
      const row = await creditRepository.findLedgerByIdempotencyKey(asPg(tx), tenantId, idempotencyKey);
      return row ? toLedger(row) : null;
    },
    async findLedgersByIdempotencyKeys(tx, tenantId, keys) {
      return (await creditRepository.findLedgersByIdempotencyKeys(asPg(tx), tenantId, keys)).map(toLedger);
    },
    sumRefundedByRelatedLedgerId: (tx, tenantId, relatedLedgerId) =>
      creditRepository.sumRefundedByRelatedLedgerId(asPg(tx), tenantId, relatedLedgerId),
    sumOverdraftRepaidBySource: (tx, tenantId, sourceDomain, sourceRefId) =>
      creditRepository.sumOverdraftRepaidBySource(asPg(tx), tenantId, sourceDomain, sourceRefId),

    insertAllocations: (tx, rows) => creditRepository.insertAllocations(asPg(tx), rows),
    async listAllocationsByLedgerId(tx, tenantId, ledgerId) {
      return (await creditRepository.listAllocationsByLedgerIds(asPg(tx), tenantId, [ledgerId])).map(toAllocation);
    },
    async listAllocationsByLedgerIds(tx, tenantId, ledgerIds) {
      return (await creditRepository.listAllocationsByLedgerIds(asPg(tx), tenantId, ledgerIds)).map(toAllocation);
    },

    computeInvariantAggregates: (tx, tenantId) => creditRepository.computeInvariantAggregates(asPg(tx), tenantId),
    listPendingFeeEvidencePlatform: async (tx, limit, tenantId) =>
      (await creditRepository.listPendingFeeEvidencePlatform(asPlatformPg(tx), limit, tenantId)).map(toHold),
    findExpiredHoldKeys: (tx, input) => creditRepository.findExpiredHoldKeys(asPg(tx), input),
    findTenantIdsWithExpiredBuckets: (tx, now, limit) =>
      creditRepository.findTenantIdsWithExpiredBuckets(asPg(tx), now, limit),
    readPlatformNowText: (tx) => creditRepository.readPlatformNowText(asPlatformPg(tx)),
    readCarryoverWindowStart: (tx, freezeAt) =>
      creditRepository.readCarryoverWindowStart(asPlatformPg(tx), freezeAt),
    listAccountCursorsPlatform: (tx, input) =>
      creditRepository.listAccountCursorsPlatform(asPlatformPg(tx), input),
    countAccountCursorsAfterPlatform: (tx, input) =>
      creditRepository.countAccountCursorsAfterPlatform(asPlatformPg(tx), input),

    async listAccountsPaged(tx, filter) {
      const res = await creditRepository.listAccountsPaged(asPg(tx), filter);
      return { items: res.items.map(toAccount), total: res.total };
    },
    async listBucketsPaged(tx, filter) {
      const res = await creditRepository.listBucketsPaged(asPg(tx), filter);
      return { items: res.items.map(toBucket), total: res.total };
    },
    async listLedgerPaged(tx, filter) {
      const res = await creditRepository.listLedgerPaged(asPg(tx), filter);
      return { items: res.items.map(toLedger), total: res.total };
    },
    async listHoldsPaged(tx, filter) {
      const res = await creditRepository.listHoldsPaged(asPg(tx), filter);
      return { items: res.items.map(toHold), total: res.total };
    },
    sumAvailablePointsByTenantIds: (tx, tenantIds) =>
      creditRepository.sumAvailablePointsByTenantIds(asPg(tx), tenantIds),
    aggregateDailyTrend: (tx, tenantId, fromUtc, toUtc) =>
      creditRepository.aggregateDailyTrend(asPg(tx), tenantId, fromUtc, toUtc),
    async listExpiredBucketsBySourcePlatform(tx, filter) {
      return (await creditRepository.listExpiredBucketsBySourcePlatform(asPlatformPg(tx), filter)).map((row) => ({
        ...toBucket(row),
        expiresAtText: row.expiresAtText,
      }));
    },
    countExpiredBucketsBySourceAfterPlatform: (tx, filter) =>
      creditRepository.countExpiredBucketsBySourceAfterPlatform(asPlatformPg(tx), filter),
    findExpiredBucketLedgerPoints: (tx, tenantId, bucketIds) =>
      creditRepository.findExpiredBucketLedgerPoints(asPg(tx), tenantId, bucketIds),

    async appendAuditLog(tx, input) {
      await auditRepository.append(asPg(tx), input);
    },
  };
}
