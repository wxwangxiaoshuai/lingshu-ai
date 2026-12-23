import type {
  BucketId,
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
  CreditRevokeMode,
  HoldId,
  LedgerAllocationId,
  LedgerId,
  PgTimestamptz,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';
import type { AnyDbTx } from '@lingshu/db';

/** 核销/懒核销时钟：生产无 scope 结转传微秒原文，其余调用方继续传 Date。 */
export type CreditExpireClock = Date | PgTimestamptz;

export interface AccountCursorRow {
  readonly tenantId: TenantId;
  readonly createdAt: PgTimestamptz;
}

export interface ExpiredBucketCursorRow extends CreditBucketEntity {
  readonly expiresAtText: PgTimestamptz;
}

export interface ExpiredBucketSourceFilter {
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly tenantIds?: readonly TenantId[];
  readonly expiredAfter: PgTimestamptz;
  readonly expiredBefore: PgTimestamptz;
  readonly excludeMetaFlag?: string;
  readonly after?: { readonly expiresAt: PgTimestamptz; readonly id: string } | null;
  readonly limit: number;
}

/** 透传外部 PG 事务句柄（与 994 OrderTxHandle 一致，兼容内存态占位） */
export type CreditTxHandle = AnyDbTx | { readonly __inMemoryCreditTx: true };

export interface CreditAccountEntity {
  readonly tenantId: TenantId;
  readonly status: CreditAccountStatus;
  readonly totalRemainingPoints: number;
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly version: number;
  readonly frozenReason: string | null;
  readonly frozenAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreditBucketEntity {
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
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreditHoldEntity {
  readonly id: HoldId;
  readonly tenantId: TenantId;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly meterKey: string;
  readonly estimatedPoints: number;
  readonly actualPoints: number | null;
  readonly status: CreditHoldStatus;
  readonly lateCommitted: boolean;
  readonly allowOverdraft: boolean;
  readonly overdraftLimitPoints: number;
  readonly expiresAt: Date;
  readonly ledgerId: LedgerId | null;
  readonly storeId: StoreId | null;
  readonly actorId: UserId | null;
  readonly bizRefId: string | null;
  readonly releaseReason: string | null;
  readonly meta: Record<string, unknown>;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly settledAt: Date | null;
}

export interface CreditLedgerAllocationEntity {
  readonly id: LedgerAllocationId;
  readonly tenantId: TenantId;
  readonly ledgerId: LedgerId;
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
  readonly unitValueMicros: number;
  readonly revenueCnyMicros: number;
  readonly createdAt: Date;
}

export interface CreditLedgerEntity {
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
  readonly holdId: HoldId | null;
  readonly relatedLedgerId: LedgerId | null;
  readonly sourceDomain: string | null;
  readonly sourceType: string | null;
  readonly sourceRefId: string | null;
  readonly storeId: StoreId | null;
  readonly actorId: UserId | null;
  readonly meta: Record<string, unknown>;
  readonly createdAt: Date;
}

export interface CreditLedgerWithAllocations extends CreditLedgerEntity {
  readonly allocations: readonly CreditLedgerAllocationEntity[];
}

export interface GrantCreditsInput {
  readonly points: number;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly expiresAt?: Date | null;
  readonly refundable?: boolean;
  readonly unitValueMicros: number;
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly sourceRefId: string;
  readonly idempotencyKey: string;
  readonly storeId?: StoreId | null;
  readonly actorId?: UserId | null;
  readonly meta?: Record<string, unknown>;
  readonly tx?: CreditTxHandle;
  /** 可选注入当前时间（缺省取 new Date()，用于守护任务与时间推进确定性测试） */
  readonly now?: Date;
  /** 懒核销与入账快照时钟；缺省等于 now。无 scope 结转传入微秒 freezeAt。 */
  readonly expireClock?: CreditExpireClock;
}

export interface GrantCreditsResult {
  readonly repaidOverdraftPoints: number;
  readonly grantedBucketPoints: number;
  readonly bucketId?: BucketId;
  readonly repayLedgerId?: LedgerId;
  readonly grantLedgerId?: LedgerId;
  readonly balanceAfterPoints: number;
  readonly overdraftAfterPoints: number;
  readonly replayed: boolean;
  readonly afterCommit: () => Promise<void>;
}

export interface HoldCreditsInput {
  readonly estimatedPoints: number;
  readonly meterKey: string;
  readonly idempotencyKey: string;
  readonly holdId?: HoldId;
  readonly ttlSeconds?: number;
  readonly allowOverdraft?: boolean;
  readonly overdraftLimitPoints?: number;
  readonly storeId?: StoreId | null;
  readonly actorId?: UserId | null;
  readonly bizRefId?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface HoldCreditsResult {
  readonly holdId: HoldId;
  readonly estimatedPoints: number;
  readonly expiresAt: Date;
  readonly netAvailableAfterHold: number;
  readonly replayed: boolean;
}

export interface CommitHoldInput {
  readonly holdId: HoldId;
  readonly actualPoints: number;
  readonly costCnyMicros: number;
  readonly meterKey?: string;
  /** 当允许透支且实际尾差超出 overdraftLimitPoints 时，封顶透支并由平台吸收尾差（严守第三会计恒等式） */
  readonly capOverdraftAtLimit?: boolean;
  readonly meta?: Record<string, unknown>;
}

export interface CommitHoldResult {
  readonly holdId: HoldId;
  readonly ledgerId: LedgerId;
  readonly actualPoints: number;
  readonly revenueCnyMicros: number;
  readonly overdraftDelta: number;
  readonly allocations: readonly CreditLedgerAllocationEntity[];
  readonly lateCommitted: boolean;
  readonly replayed: boolean;
}

export interface ReleaseHoldInput {
  readonly holdId: HoldId;
  readonly reason: string;
}

export interface ReleaseHoldResult {
  readonly holdId: HoldId;
  readonly releasedPoints: number;
  readonly status: CreditHoldStatus;
  readonly replayed: boolean;
}

/** 978 长程任务探活续约入参（业务无关，不修改 heldPoints 与账户余额） */
export interface RenewHoldInput {
  readonly holdId: HoldId;
  /** 本次顺延秒数（自当前时间起算，范围 30..600） */
  readonly extendSeconds: number;
  /** 防死循环的最大累计生存上限秒数（自 hold.createdAt 起算，默认 7200，最大 86400） */
  readonly maxLifetimeSeconds?: number;
}

export interface RenewHoldResult {
  readonly holdId: HoldId;
  readonly renewed: boolean;
  readonly status: CreditHoldStatus;
  readonly expiresAt: Date;
  readonly reason?: 'NON_HELD_STATUS' | 'MAX_LIFETIME_REACHED';
}

export interface ConsumeDirectInput {
  readonly points: number;
  readonly meterKey: string;
  readonly idempotencyKey: string;
  readonly costCnyMicros: number;
  readonly allowOverdraft?: boolean;
  readonly overdraftLimitPoints?: number;
  readonly storeId?: StoreId | null;
  readonly actorId?: UserId | null;
  readonly bizRefId?: string | null;
  readonly meta?: Record<string, unknown>;
}

export interface ConsumeDirectResult {
  readonly ledgerId: LedgerId;
  readonly consumedPoints: number;
  readonly revenueCnyMicros: number;
  readonly overdraftDelta: number;
  readonly allocations: readonly CreditLedgerAllocationEntity[];
  readonly replayed: boolean;
}

export interface RefundConsumptionInput {
  readonly originalLedgerId: LedgerId;
  readonly refundPoints?: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly compensationTtlDays?: number;
  readonly meta?: Record<string, unknown>;
}

export interface RefundConsumptionResult {
  readonly ledgerId: LedgerId;
  readonly refundedPoints: number;
  readonly restoredToOriginalPoints: number;
  readonly reducedOverdraftPoints: number;
  readonly compensationBucketId?: BucketId;
  readonly compensationPoints: number;
  readonly allocations: readonly CreditLedgerAllocationEntity[];
  readonly replayed: boolean;
}

export interface RevokeBySourceInput {
  readonly sourceDomain: string;
  readonly sourceRefId: string;
  readonly mode: CreditRevokeMode;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly tx?: CreditTxHandle;
  readonly meta?: Record<string, unknown>;
  /** 只回收这些桶。传入空数组表示本次不回收；不传则仍按整批来源回收 */
  readonly onlyBucketIds?: readonly BucketId[];
}

export interface RevokeBySourceResult {
  readonly ledgerId: LedgerId;
  readonly revokedPoints: number;
  readonly unrecoverablePoints: number;
  readonly revokedBucketIds: readonly BucketId[];
  readonly partialRevokedBucketIds: readonly BucketId[];
  readonly replayed: boolean;
  readonly afterCommit: () => Promise<void>;
}

export interface AdjustCreditsInput {
  readonly tenantId: TenantId;
  readonly deltaPoints: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly bucketCategory?: CreditBucketCategory;
  readonly priority?: number;
  readonly expiresAt?: Date | null;
  readonly refundable?: boolean;
  readonly unitValueMicros?: number;
}

export interface AdjustCreditsResult {
  readonly ledgerId?: LedgerId;
  readonly repayLedgerId?: LedgerId;
  readonly bucketId?: BucketId;
  readonly deltaPoints: number;
  readonly balanceAfterPoints: number;
  readonly overdraftAfterPoints: number;
  readonly replayed: boolean;
}

export interface ReconcileAccountResult {
  readonly tenantId: TenantId;
  readonly expiredBucketsCleaned: number;
  readonly invariantsOk: boolean;
  readonly anomalies: readonly string[];
  readonly pgSignedNetAvailable: number;
  readonly redisBefore: number | null;
  readonly redisDrift: boolean;
  readonly redisRebuilt: boolean;
}

export interface CreditAccountSummary {
  readonly tenantId: TenantId;
  readonly status: CreditAccountStatus;
  readonly availablePoints: number;
  readonly signedNetAvailablePoints: number;
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly expiringWithin7DaysPoints: number;
  readonly frozenReason: string | null;
  readonly frozenAt: Date | null;
  readonly updatedAt: Date | null;
}

export interface SourceBatchUsage {
  readonly sourceDomain: string;
  readonly sourceRefId: string;
  readonly grantedPoints: number;
  readonly repaidOverdraftPoints: number;
  readonly consumedPoints: number;
  readonly remainingPoints: number;
}

export interface CreditEventHooks {
  onLowBalance?(event: {
    readonly tenantId: TenantId;
    readonly signedNetAvailable: number;
    readonly overdraftPoints: number;
    readonly thresholdPoints: number;
    readonly reason: 'COMMIT_HOLD' | 'CONSUME_DIRECT' | 'BUCKET_EXPIRE';
  }): Promise<void> | void;
}

export interface CreditRuntimeConfig {
  readonly redisAvailTtlSeconds: number;
  readonly maxActiveHoldsPerTenant: number;
  readonly maxSingleHoldPoints: number;
  readonly lowBalanceThresholdPoints: number;
}

/** 商家端按东八区自然日聚合的单日积分消耗与入账趋势点 */
export interface CreditUsageTrendPoint {
  readonly date: string;
  readonly consumedPoints: number;
  readonly grantedPoints: number;
}

/** 商家端按日消耗与入账趋势响应 */
export interface CreditUsageTrendResult {
  readonly days: 7 | 30;
  readonly totalConsumedPoints: number;
  readonly totalGrantedPoints: number;
  readonly points: readonly CreditUsageTrendPoint[];
}
