import {
  auditRepository,
  creditRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type AnyDbTx,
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
  withTenantTx<T>(tenantId: TenantId, fn: (tx: TenantTx) => Promise<T>): Promise<T>;
  withAdminTx<T>(fn: (tx: PlatformTx) => Promise<T>): Promise<T>;

  findAccount(tx: AnyDbTx, tenantId: TenantId): Promise<CreditAccountEntity | null>;
  ensureAndLockAccount(tx: TenantTx, tenantId: TenantId): Promise<CreditAccountEntity>;
  updateAccountSnapshot(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly totalRemainingPoints: number;
      readonly heldPoints: number;
      readonly overdraftPoints: number;
      readonly incrementVersion: boolean;
    },
  ): Promise<CreditAccountEntity>;
  updateAccountStatus(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly status: CreditAccountStatus; readonly frozenReason: string | null; readonly frozenAt: Date | null },
  ): Promise<CreditAccountEntity>;

  insertBucket(tx: TenantTx, row: InsertBucketRecord): Promise<CreditBucketEntity>;
  listActiveBuckets(tx: AnyDbTx, tenantId: TenantId): Promise<CreditBucketEntity[]>;
  findExpiredActiveBuckets(tx: TenantTx, tenantId: TenantId, now: CreditExpireClock): Promise<CreditBucketEntity[]>;
  markBucketExpired(tx: TenantTx, tenantId: TenantId, bucketId: BucketId): Promise<void>;
  updateBucketBalance(
    tx: TenantTx,
    tenantId: TenantId,
    bucketId: BucketId,
    remainingPoints: number,
    status: CreditBucketStatus,
  ): Promise<void>;
  findBucketsByIds(
    tx: TenantTx,
    tenantId: TenantId,
    ids: readonly BucketId[],
  ): Promise<Map<BucketId, CreditBucketEntity>>;
  findBucketsBySource(
    tx: TenantTx,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<CreditBucketEntity[]>;

  insertHold(tx: TenantTx, row: InsertHoldRecord): Promise<CreditHoldEntity>;
  findHoldById(tx: TenantTx, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldEntity | null>;
  findHoldForUpdate(tx: TenantTx, tenantId: TenantId, holdId: HoldId): Promise<CreditHoldEntity | null>;
  updateHoldExpiresAt(tx: TenantTx, tenantId: TenantId, holdId: HoldId, expiresAt: Date): Promise<void>;
  findHoldByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditHoldEntity | null>;
  countActiveHolds(tx: TenantTx, tenantId: TenantId): Promise<number>;
  markHoldCommitted(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly holdId: HoldId;
      readonly actualPoints: number;
      readonly ledgerId: LedgerId;
      readonly lateCommitted: boolean;
      readonly settledAt: Date;
    },
  ): Promise<void>;
  bindModelDispatch(tx: TenantTx, tenantId: TenantId, holdId: HoldId, actionId: string): Promise<boolean>;
  pendingFeeClock(tx: AnyDbTx): Promise<Date>;
  updatePendingFee(tx: TenantTx, tenantId: TenantId, holdId: HoldId,
    pendingFee: Record<string, unknown>, expiresAt: Date): Promise<void>;
  appendLatePendingFeeEvidence(tx: TenantTx, tenantId: TenantId, holdId: HoldId,
    lateEvidence: readonly Record<string, unknown>[]): Promise<void>;
  markHoldReleased(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
    reason: string,
    settledAt: Date,
  ): Promise<void>;
  markHoldExpiredIfStillHeld(
    tx: TenantTx,
    tenantId: TenantId,
    holdId: HoldId,
    now: Date,
  ): Promise<CreditHoldEntity | null>;

  insertLedger(tx: TenantTx, row: InsertLedgerRecord): Promise<CreditLedgerEntity>;
  findLedgerById(tx: TenantTx, tenantId: TenantId, ledgerId: LedgerId): Promise<CreditLedgerEntity | null>;
  findLedgerByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<CreditLedgerEntity | null>;
  findLedgersByIdempotencyKeys(
    tx: TenantTx,
    tenantId: TenantId,
    keys: readonly string[],
  ): Promise<CreditLedgerEntity[]>;
  sumRefundedByRelatedLedgerId(tx: TenantTx, tenantId: TenantId, relatedLedgerId: LedgerId): Promise<number>;
  sumOverdraftRepaidBySource(
    tx: TenantTx,
    tenantId: TenantId,
    sourceDomain: string,
    sourceRefId: string,
  ): Promise<number>;

  insertAllocations(tx: TenantTx, rows: readonly InsertAllocationRecord[]): Promise<void>;
  listAllocationsByLedgerId(
    tx: TenantTx,
    tenantId: TenantId,
    ledgerId: LedgerId,
  ): Promise<CreditLedgerAllocationEntity[]>;
  listAllocationsByLedgerIds(
    tx: AnyDbTx,
    tenantId: TenantId | undefined,
    ledgerIds: readonly LedgerId[],
  ): Promise<CreditLedgerAllocationEntity[]>;

  computeInvariantAggregates(
    tx: TenantTx,
    tenantId: TenantId,
  ): Promise<{ activeBucketsSum: number; activeHoldsSum: number; ledgerDeltaSum: number }>;

  listPendingFeeEvidencePlatform(tx: PlatformTx, limit: number, tenantId?: TenantId): Promise<CreditHoldEntity[]>;
  findExpiredHoldKeys(
    tx: AnyDbTx,
    input: { readonly now: Date; readonly limit: number; readonly tenantId?: TenantId },
  ): Promise<{ readonly tenantId: TenantId; readonly holdId: HoldId }[]>;
  findTenantIdsWithExpiredBuckets(tx: AnyDbTx, now: Date, limit: number): Promise<TenantId[]>;
  readPlatformNowText(tx: PlatformTx): Promise<PgTimestamptz>;
  readCarryoverWindowStart(tx: PlatformTx, freezeAt: PgTimestamptz): Promise<PgTimestamptz>;
  listAccountCursorsPlatform(
    tx: PlatformTx,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
      readonly limit: number;
    },
  ): Promise<ReadonlyArray<AccountCursorRow>>;
  countAccountCursorsAfterPlatform(
    tx: PlatformTx,
    input: {
      readonly freezeAt: PgTimestamptz;
      readonly after: { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId } | null;
    },
  ): Promise<number>;

  listAccountsPaged(
    tx: AnyDbTx,
    filter: ListCreditAccountsFilter,
  ): Promise<{ items: CreditAccountEntity[]; total: number }>;
  listBucketsPaged(
    tx: AnyDbTx,
    filter: ListCreditBucketsFilter,
  ): Promise<{ items: CreditBucketEntity[]; total: number }>;
  listLedgerPaged(
    tx: AnyDbTx,
    filter: ListCreditLedgerFilter,
  ): Promise<{ items: CreditLedgerEntity[]; total: number }>;
  listHoldsPaged(
    tx: AnyDbTx,
    filter: ListCreditHoldsFilter,
  ): Promise<{ items: CreditHoldEntity[]; total: number }>;
  sumAvailablePointsByTenantIds(tx: AnyDbTx, tenantIds: readonly TenantId[]): Promise<Map<TenantId, number>>;
  aggregateDailyTrend(
    tx: TenantTx,
    tenantId: TenantId,
    fromUtc: Date,
    toUtc: Date,
  ): Promise<Array<{ day: string; consumedPoints: number; grantedPoints: number }>>;
  listExpiredBucketsBySourcePlatform(
    tx: PlatformTx,
    filter: ExpiredBucketSourceFilter,
  ): Promise<ExpiredBucketCursorRow[]>;
  countExpiredBucketsBySourceAfterPlatform(
    tx: PlatformTx,
    filter: Omit<ExpiredBucketSourceFilter, 'limit'>,
  ): Promise<number>;
  findExpiredBucketLedgerPoints(
    tx: TenantTx,
    tenantId: TenantId,
    bucketIds: readonly BucketId[],
  ): Promise<Map<BucketId, number>>;

  appendAuditLog(tx: AnyDbTx, input: AppendAuditLogInput): Promise<void>;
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
  return {
    withTenantTx: (tenantId, fn) => withTenantTransaction(db, tenantId, (tx) => fn(tx)),
    withAdminTx: (fn) => withPlatformAdminTransaction(db, (tx) => fn(tx)),

    async findAccount(tx, tenantId) {
      const row = await creditRepository.findAccount(tx, tenantId);
      return row ? toAccount(row) : null;
    },
    async ensureAndLockAccount(tx, tenantId) {
      return toAccount(await creditRepository.ensureAndLockAccount(tx, tenantId));
    },
    async updateAccountSnapshot(tx, tenantId, input) {
      return toAccount(await creditRepository.updateAccountSnapshot(tx, tenantId, input));
    },
    async updateAccountStatus(tx, tenantId, input) {
      return toAccount(await creditRepository.updateAccountStatus(tx, tenantId, input));
    },

    async insertBucket(tx, row) {
      return toBucket(await creditRepository.insertBucket(tx, row));
    },
    async listActiveBuckets(tx, tenantId) {
      return (await creditRepository.listActiveBuckets(tx, tenantId)).map(toBucket);
    },
    async findExpiredActiveBuckets(tx, tenantId, now) {
      return (await creditRepository.findExpiredActiveBuckets(tx, tenantId, now)).map(toBucket);
    },
    markBucketExpired: (tx, tenantId, bucketId) => creditRepository.markBucketExpired(tx, tenantId, bucketId),
    updateBucketBalance: (tx, tenantId, bucketId, remainingPoints, status) =>
      creditRepository.updateBucketBalance(tx, tenantId, bucketId, remainingPoints, status),
    async findBucketsByIds(tx, tenantId, ids) {
      const rows = await creditRepository.findBucketsByIds(tx, tenantId, ids);
      const map = new Map<BucketId, CreditBucketEntity>();
      for (const r of rows) map.set(r.id as BucketId, toBucket(r));
      return map;
    },
    async findBucketsBySource(tx, tenantId, sourceDomain, sourceRefId) {
      return (await creditRepository.findBucketsBySource(tx, tenantId, sourceDomain, sourceRefId)).map(toBucket);
    },

    async insertHold(tx, row) {
      return toHold(await creditRepository.insertHold(tx, row));
    },
    async findHoldById(tx, tenantId, holdId) {
      const row = await creditRepository.findHoldById(tx, tenantId, holdId);
      return row ? toHold(row) : null;
    },
    async findHoldForUpdate(tx, tenantId, holdId) {
      const row = await creditRepository.findHoldForUpdate(tx, tenantId, holdId);
      return row ? toHold(row) : null;
    },
    updateHoldExpiresAt: (tx, tenantId, holdId, expiresAt) =>
      creditRepository.updateHoldExpiresAt(tx, tenantId, holdId, expiresAt),
    async findHoldByIdempotencyKey(tx, tenantId, idempotencyKey) {
      const row = await creditRepository.findHoldByIdempotencyKey(tx, tenantId, idempotencyKey);
      return row ? toHold(row) : null;
    },
    countActiveHolds: (tx, tenantId) => creditRepository.countActiveHolds(tx, tenantId),
    markHoldCommitted: (tx, tenantId, input) => creditRepository.markHoldCommitted(tx, tenantId, input),
    bindModelDispatch: (tx, tenantId, holdId, actionId) =>
      creditRepository.bindModelDispatch(tx, tenantId, holdId, actionId),
    pendingFeeClock: tx => creditRepository.pendingFeeClock(tx),
    updatePendingFee: (tx, tenantId, holdId, pendingFee, expiresAt) =>
      creditRepository.updatePendingFee(tx, tenantId, holdId, pendingFee, expiresAt),
    appendLatePendingFeeEvidence: (tx, tenantId, holdId, lateEvidence) =>
      creditRepository.appendLatePendingFeeEvidence(tx, tenantId, holdId, lateEvidence),
    markHoldReleased: (tx, tenantId, holdId, reason, settledAt) =>
      creditRepository.markHoldReleased(tx, tenantId, holdId, reason, settledAt),
    async markHoldExpiredIfStillHeld(tx, tenantId, holdId, now) {
      const row = await creditRepository.markHoldExpiredIfStillHeld(tx, tenantId, holdId, now);
      return row ? toHold(row) : null;
    },

    async insertLedger(tx, row) {
      return toLedger(await creditRepository.insertLedger(tx, row));
    },
    async findLedgerById(tx, tenantId, ledgerId) {
      const row = await creditRepository.findLedgerById(tx, tenantId, ledgerId);
      return row ? toLedger(row) : null;
    },
    async findLedgerByIdempotencyKey(tx, tenantId, idempotencyKey) {
      const row = await creditRepository.findLedgerByIdempotencyKey(tx, tenantId, idempotencyKey);
      return row ? toLedger(row) : null;
    },
    async findLedgersByIdempotencyKeys(tx, tenantId, keys) {
      return (await creditRepository.findLedgersByIdempotencyKeys(tx, tenantId, keys)).map(toLedger);
    },
    sumRefundedByRelatedLedgerId: (tx, tenantId, relatedLedgerId) =>
      creditRepository.sumRefundedByRelatedLedgerId(tx, tenantId, relatedLedgerId),
    sumOverdraftRepaidBySource: (tx, tenantId, sourceDomain, sourceRefId) =>
      creditRepository.sumOverdraftRepaidBySource(tx, tenantId, sourceDomain, sourceRefId),

    insertAllocations: (tx, rows) => creditRepository.insertAllocations(tx, rows),
    async listAllocationsByLedgerId(tx, tenantId, ledgerId) {
      return (await creditRepository.listAllocationsByLedgerIds(tx, tenantId, [ledgerId])).map(toAllocation);
    },
    async listAllocationsByLedgerIds(tx, tenantId, ledgerIds) {
      return (await creditRepository.listAllocationsByLedgerIds(tx, tenantId, ledgerIds)).map(toAllocation);
    },

    computeInvariantAggregates: (tx, tenantId) => creditRepository.computeInvariantAggregates(tx, tenantId),
    listPendingFeeEvidencePlatform: async (tx, limit, tenantId) =>
      (await creditRepository.listPendingFeeEvidencePlatform(tx, limit, tenantId)).map(toHold),
    findExpiredHoldKeys: (tx, input) => creditRepository.findExpiredHoldKeys(tx, input),
    findTenantIdsWithExpiredBuckets: (tx, now, limit) =>
      creditRepository.findTenantIdsWithExpiredBuckets(tx, now, limit),
    readPlatformNowText: (tx) => creditRepository.readPlatformNowText(tx),
    readCarryoverWindowStart: (tx, freezeAt) =>
      creditRepository.readCarryoverWindowStart(tx, freezeAt),
    listAccountCursorsPlatform: (tx, input) =>
      creditRepository.listAccountCursorsPlatform(tx, input),
    countAccountCursorsAfterPlatform: (tx, input) =>
      creditRepository.countAccountCursorsAfterPlatform(tx, input),

    async listAccountsPaged(tx, filter) {
      const res = await creditRepository.listAccountsPaged(tx, filter);
      return { items: res.items.map(toAccount), total: res.total };
    },
    async listBucketsPaged(tx, filter) {
      const res = await creditRepository.listBucketsPaged(tx, filter);
      return { items: res.items.map(toBucket), total: res.total };
    },
    async listLedgerPaged(tx, filter) {
      const res = await creditRepository.listLedgerPaged(tx, filter);
      return { items: res.items.map(toLedger), total: res.total };
    },
    async listHoldsPaged(tx, filter) {
      const res = await creditRepository.listHoldsPaged(tx, filter);
      return { items: res.items.map(toHold), total: res.total };
    },
    sumAvailablePointsByTenantIds: (tx, tenantIds) =>
      creditRepository.sumAvailablePointsByTenantIds(tx, tenantIds),
    aggregateDailyTrend: (tx, tenantId, fromUtc, toUtc) =>
      creditRepository.aggregateDailyTrend(tx, tenantId, fromUtc, toUtc),
    async listExpiredBucketsBySourcePlatform(tx, filter) {
      return (await creditRepository.listExpiredBucketsBySourcePlatform(tx, filter)).map((row) => ({
        ...toBucket(row),
        expiresAtText: row.expiresAtText,
      }));
    },
    countExpiredBucketsBySourceAfterPlatform: (tx, filter) =>
      creditRepository.countExpiredBucketsBySourceAfterPlatform(tx, filter),
    findExpiredBucketLedgerPoints: (tx, tenantId, bucketIds) =>
      creditRepository.findExpiredBucketLedgerPoints(tx, tenantId, bucketIds),

    async appendAuditLog(tx, input) {
      await auditRepository.append(tx, input);
    },
  };
}
