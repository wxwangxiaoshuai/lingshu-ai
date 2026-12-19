import { computeSignedNetAvailable } from '@lingshu/billing';
import {
  AppError,
  IdFactory,
  type BucketId,
  type CreditBucketCategory,
  type LedgerId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import { creditFingerprint, signedNetAfterMicrosecondExpire, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { CreditExpireClock, CreditTxHandle, GrantCreditsInput, GrantCreditsResult } from './domain/credit.types.js';

export interface CreditInflowParams {
  readonly tenantId: TenantId;
  readonly points: number;
  readonly inflowEntryType: 'GRANT' | 'ADJUST';
  readonly inflowKeySuffix: 'grant' | 'adjust';
  readonly idempotencyKey: string;
  readonly reqFp: string;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly expiresAt: Date | null;
  readonly refundable: boolean;
  readonly unitValueMicros: number;
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly sourceRefId: string;
  readonly storeId: StoreId | null;
  readonly actorId: UserId;
  readonly meta: Record<string, unknown>;
  readonly now?: Date;
  readonly expireClock?: CreditExpireClock;
}

/** 统一入账内部编排（先还透支债 + 余量建桶），供 grantCredits(GRANT) 与正向 adjustCredits(ADJUST) 复用 */
export async function applyCreditInflowInTx(
  deps: CreditServiceDeps,
  helpers: CreditHelpers,
  tx: CreditTxHandle,
  params: CreditInflowParams,
) {
  await deps.store.ensureAndLockAccount(tx, params.tenantId);
  const repayKey = `${params.idempotencyKey}:repay`;
  const inflowKey = `${params.idempotencyKey}:${params.inflowKeySuffix}`;
  const checkKeys =
    params.inflowKeySuffix === 'adjust'
      ? [params.idempotencyKey, repayKey, inflowKey]
      : [repayKey, inflowKey];

  const existing = await deps.store.findLedgersByIdempotencyKeys(tx, params.tenantId, checkKeys);
  if (existing.length > 0) {
    if (existing.some((e) => e.requestFingerprint !== params.reqFp)) {
      throw AppError.conflict('幂等键已存在且入账参数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
    }
    const repayRow = existing.find((e) => e.idempotencyKey === repayKey);
    const inflowRow = existing.find((e) => e.idempotencyKey === inflowKey);
    const lastRow = inflowRow ?? repayRow ?? existing[0]!;
    return {
      repaidOverdraftPoints: repayRow?.deltaPoints ?? 0,
      grantedBucketPoints: inflowRow?.deltaPoints ?? 0,
      bucketId: (inflowRow?.meta?.bucketId as BucketId | undefined) ?? undefined,
      repayLedgerId: repayRow?.id,
      inflowLedgerId: inflowRow?.id,
      balanceAfterPoints: lastRow.balanceAfterPoints,
      overdraftAfterPoints: lastRow.overdraftAfterPoints,
      replayed: true,
      syncPayload: null as { signedNet: number; version: number } | null,
    };
  }

  const now = params.now ?? new Date();
  const expireClock = params.expireClock ?? now;
  const { account: locked } = await helpers.lazyExpireBuckets(tx, params.tenantId, expireClock);

  const repayPoints = Math.min(params.points, locked.overdraftPoints);
  const nextOverdraft = locked.overdraftPoints - repayPoints;
  let nextBalance = locked.totalRemainingPoints;
  let repayLedgerId: LedgerId | undefined;

  if (repayPoints > 0) {
    repayLedgerId = IdFactory.ledger();
    await deps.store.insertLedger(tx, {
      id: repayLedgerId,
      tenantId: params.tenantId,
      idempotencyKey: repayKey,
      requestFingerprint: params.reqFp,
      entryType: 'OVERDRAFT_REPAY',
      meterKey: 'credit.overdraft_repay',
      deltaPoints: repayPoints,
      overdraftDelta: -repayPoints,
      balanceAfterPoints: nextBalance,
      overdraftAfterPoints: nextOverdraft,
      costCnyMicros: 0,
      revenueCnyMicros: 0,
      sourceDomain: params.sourceDomain,
      sourceType: params.sourceType,
      sourceRefId: params.sourceRefId,
      storeId: params.storeId,
      actorId: params.actorId,
      meta: params.meta,
    });
  }

  const netBucketPoints = params.points - repayPoints;
  let bucketId: BucketId | undefined;
  let inflowLedgerId: LedgerId | undefined;

  if (netBucketPoints > 0) {
    bucketId = IdFactory.bucket();
    inflowLedgerId = IdFactory.ledger();
    nextBalance += netBucketPoints;

    await deps.store.insertBucket(tx, {
      id: bucketId,
      tenantId: params.tenantId,
      bucketCategory: params.bucketCategory,
      priority: params.priority,
      totalPoints: netBucketPoints,
      remainingPoints: netBucketPoints,
      status: 'ACTIVE',
      expiresAt: params.expiresAt,
      refundable: params.refundable,
      unitValueMicros: params.unitValueMicros,
      sourceDomain: params.sourceDomain,
      sourceType: params.sourceType,
      sourceRefId: params.sourceRefId,
      storeId: params.storeId,
      actorId: params.actorId,
      meta: params.meta,
    });

    await deps.store.insertLedger(tx, {
      id: inflowLedgerId,
      tenantId: params.tenantId,
      idempotencyKey: inflowKey,
      requestFingerprint: params.reqFp,
      entryType: params.inflowEntryType,
      meterKey: params.inflowEntryType === 'ADJUST' ? 'credit.admin_adjust' : `credit.grant.${params.sourceDomain}`,
      deltaPoints: netBucketPoints,
      overdraftDelta: 0,
      balanceAfterPoints: nextBalance,
      overdraftAfterPoints: nextOverdraft,
      costCnyMicros: 0,
      revenueCnyMicros: 0,
      sourceDomain: params.sourceDomain,
      sourceType: params.sourceType,
      sourceRefId: params.sourceRefId,
      storeId: params.storeId,
      actorId: params.actorId,
      meta: { ...params.meta, bucketId, repaidOverdraftPoints: repayPoints },
    });

    await deps.store.insertAllocations(tx, [
      {
        id: IdFactory.ledgerAllocation(),
        tenantId: params.tenantId,
        ledgerId: inflowLedgerId,
        bucketId,
        deltaPoints: netBucketPoints,
        unitValueMicros: params.unitValueMicros,
        revenueCnyMicros: 0,
      },
    ]);
  }

  const updatedAccount = await deps.store.updateAccountSnapshot(tx, params.tenantId, {
    totalRemainingPoints: nextBalance,
    heldPoints: locked.heldPoints,
    overdraftPoints: nextOverdraft,
    incrementVersion: true,
  });
  const activeBuckets = await deps.store.listActiveBuckets(tx, params.tenantId);
  const signedNet =
    typeof expireClock === 'string'
      ? signedNetAfterMicrosecondExpire(activeBuckets, updatedAccount)
      : computeSignedNetAvailable({
          activeBuckets,
          heldPoints: updatedAccount.heldPoints,
          overdraftPoints: updatedAccount.overdraftPoints,
          now,
        });

  return {
    repaidOverdraftPoints: repayPoints,
    grantedBucketPoints: netBucketPoints,
    bucketId,
    repayLedgerId,
    inflowLedgerId,
    balanceAfterPoints: nextBalance,
    overdraftAfterPoints: nextOverdraft,
    replayed: false,
    syncPayload: { signedNet, version: updatedAccount.version },
  };
}

/** FR-02：属性驱动发放积分（自动先还透支债 + 支持可选外部 tx + afterCommit） */
export function createCreditInflowService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async grantCredits(ctx: TenantContext, input: GrantCreditsInput): Promise<GrantCreditsResult> {
      if (!Number.isInteger(input.points) || input.points <= 0) {
        throw AppError.validation({ points: ['发放积分点数必须为正整数'] });
      }
      if (!Number.isInteger(input.priority) || input.priority < 1) {
        throw AppError.validation({ priority: ['扣减优先级必须为正整数'] });
      }
      if (!Number.isInteger(input.unitValueMicros) || input.unitValueMicros < 0) {
        throw AppError.validation({ unitValueMicros: ['单点折算微元必须为非负整数'] });
      }

      const reqFp = creditFingerprint({
        points: input.points,
        bucketCategory: input.bucketCategory,
        priority: input.priority,
        expiresAt: input.expiresAt?.toISOString() ?? null,
        refundable: input.refundable ?? true,
        unitValueMicros: input.unitValueMicros,
        sourceDomain: input.sourceDomain,
        sourceType: input.sourceType,
        sourceRefId: input.sourceRefId,
      });

      const runInTx = (tx: CreditTxHandle) =>
        applyCreditInflowInTx(deps, helpers, tx, {
          tenantId: ctx.tenantId,
          points: input.points,
          inflowEntryType: 'GRANT',
          inflowKeySuffix: 'grant',
          idempotencyKey: input.idempotencyKey,
          reqFp,
          bucketCategory: input.bucketCategory,
          priority: input.priority,
          expiresAt: input.expiresAt ?? null,
          refundable: input.refundable ?? true,
          unitValueMicros: input.unitValueMicros,
          sourceDomain: input.sourceDomain,
          sourceType: input.sourceType,
          sourceRefId: input.sourceRefId,
          storeId: input.storeId ?? ctx.storeId ?? null,
          actorId: input.actorId ?? ctx.userId,
          meta: input.meta ?? {},
          now: input.now,
          expireClock: input.expireClock,
        });

      const txOut = input.tx
        ? await runInTx(input.tx)
        : await deps.store.withTenantTx(ctx.tenantId, runInTx);

      const afterCommit = async () => {
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'grantCredits', ctx.traceId);
      };

      if (!input.tx && !txOut.replayed) {
        await afterCommit();
      }

      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          points: input.points,
          repaidOverdraftPoints: txOut.repaidOverdraftPoints,
          grantedBucketPoints: txOut.grantedBucketPoints,
          replayed: txOut.replayed,
        },
        '积分发放完成',
      );

      return {
        repaidOverdraftPoints: txOut.repaidOverdraftPoints,
        grantedBucketPoints: txOut.grantedBucketPoints,
        bucketId: txOut.bucketId,
        repayLedgerId: txOut.repayLedgerId,
        grantLedgerId: txOut.inflowLedgerId,
        balanceAfterPoints: txOut.balanceAfterPoints,
        overdraftAfterPoints: txOut.overdraftAfterPoints,
        replayed: txOut.replayed,
        afterCommit,
      };
    },
  };
}
