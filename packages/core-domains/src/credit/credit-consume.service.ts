import {
  computeSignedNetAvailable,
  DEFAULT_OVERDRAFT_LIMIT_POINTS,
  planBucketDeductions,
} from '@lingshu/billing';
import { AppError, IdFactory, type TenantContext } from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { ConsumeDirectInput, ConsumeDirectResult } from './domain/credit.types.js';
import {
  assertNotBlockedByRefundPause,
  bucketsSpendableDuringRefundPause,
  lockSubscriptionBeforeCredits,
} from './credit-spend-guard.js';

/** FR-04：一步直扣（账户行锁内校验非 FROZEN 与净可用额，跨桶扣减） */
export function createCreditConsumeService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async consumeDirect(ctx: TenantContext, input: ConsumeDirectInput): Promise<ConsumeDirectResult> {
      if (!Number.isInteger(input.points) || input.points <= 0) {
        throw AppError.validation({ points: ['扣减积分点数必须为正整数'] });
      }
      const reqFp = creditFingerprint({
        points: input.points,
        meterKey: input.meterKey,
        costCnyMicros: input.costCnyMicros,
      });

      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        await lockSubscriptionBeforeCredits(tx, ctx.tenantId);
        const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const existing = await deps.store.findLedgerByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          if (existing.requestFingerprint !== reqFp) {
            throw AppError.conflict('直扣幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          const allocations = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, existing.id);
          return {
            result: {
              ledgerId: existing.id,
              consumedPoints: Math.abs(existing.deltaPoints),
              revenueCnyMicros: existing.revenueCnyMicros,
              overdraftDelta: existing.overdraftDelta,
              allocations,
              replayed: true,
            } satisfies ConsumeDirectResult,
            nextOverdraft: existing.overdraftAfterPoints,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        if (account.status === 'FROZEN') {
          throw AppError.of({
            code: 'CREDIT_ACCOUNT_FROZEN',
            httpStatus: 403,
            message: '当前积分账户已风控冻结，暂无法发起新消耗',
          });
        }

        const now = new Date();
        const { account: locked } = await helpers.lazyExpireBuckets(tx, ctx.tenantId, now);
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const spendable = await bucketsSpendableDuringRefundPause(tx, ctx.tenantId, activeBuckets);
        const overdraftLimit = input.allowOverdraft
          ? (input.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS)
          : 0;
        assertNotBlockedByRefundPause({
          all: activeBuckets,
          spendable,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          requiredPoints: input.points,
          overdraftLimit,
          now,
        });
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets: spendable,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });
        if (signedNetBefore - input.points < -overdraftLimit) {
          throw AppError.insufficientCredits('算力积分余额不足，请购买加油包或升级套餐', {
            availablePoints: signedNetBefore,
            requiredPoints: input.points,
          });
        }

        const plan = planBucketDeductions({
          buckets: spendable,
          requiredPoints: input.points,
          now,
          mode: input.allowOverdraft ? 'OVERDRAFT_CAPPED' : 'STRICT',
          currentOverdraftPoints: locked.overdraftPoints,
          overdraftLimitPoints: overdraftLimit,
        });

        let bucketDeductedSum = 0;
        for (const a of plan.allocations) {
          bucketDeductedSum += Math.abs(a.deltaPoints);
          await deps.store.updateBucketBalance(tx, ctx.tenantId, a.bucketId, a.nextRemainingPoints, a.nextStatus);
        }

        const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
        const nextOverdraft = locked.overdraftPoints + plan.overdraftDelta;
        const ledgerId = IdFactory.ledger();

        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: reqFp,
          entryType: 'CONSUME',
          meterKey: input.meterKey,
          deltaPoints: -input.points,
          overdraftDelta: plan.overdraftDelta,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: nextOverdraft,
          costCnyMicros: input.costCnyMicros,
          revenueCnyMicros: plan.totalRevenueCnyMicros,
          storeId: input.storeId ?? ctx.storeId ?? null,
          actorId: input.actorId ?? ctx.userId,
          meta: { ...(input.meta ?? {}), bizRefId: input.bizRefId ?? null },
        });
        if (plan.allocations.length > 0) {
          await deps.store.insertAllocations(
            tx,
            plan.allocations.map((a) => ({
              id: IdFactory.ledgerAllocation(),
              tenantId: ctx.tenantId,
              ledgerId,
              bucketId: a.bucketId,
              deltaPoints: a.deltaPoints,
              unitValueMicros: a.unitValueMicros,
              revenueCnyMicros: a.revenueCnyMicros,
            })),
          );
        }

        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: nextBalance,
          heldPoints: locked.heldPoints,
          overdraftPoints: nextOverdraft,
          incrementVersion: true,
        });
        const remainingActive = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets: remainingActive,
          heldPoints: updatedAcc.heldPoints,
          overdraftPoints: updatedAcc.overdraftPoints,
          now,
        });
        const persistedAllocs = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, ledgerId);

        return {
          result: {
            ledgerId,
            consumedPoints: input.points,
            revenueCnyMicros: plan.totalRevenueCnyMicros,
            overdraftDelta: plan.overdraftDelta,
            allocations: persistedAllocs,
            replayed: false,
          } satisfies ConsumeDirectResult,
          nextOverdraft,
          syncPayload: { signedNet, version: updatedAcc.version },
        };
      });

      if (!txOut.result.replayed) {
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'consumeDirect', ctx.traceId);
        if (txOut.syncPayload) {
          await helpers.notifyLowBalanceSafe({
            tenantId: ctx.tenantId,
            signedNetAvailable: txOut.syncPayload.signedNet,
            overdraftPoints: txOut.nextOverdraft,
            reason: 'CONSUME_DIRECT',
          });
        }
      }
      return txOut.result;
    },
  };
}
