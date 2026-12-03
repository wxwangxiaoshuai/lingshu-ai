import {
  computeSignedNetAvailable,
  DEFAULT_COMPENSATION_TTL_DAYS,
  planConsumptionRefund,
} from '@lingshu/billing';
import { AppError, IdFactory, type BucketId, type TenantContext } from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { InsertAllocationRecord } from './credit.store.js';
import type { RefundConsumptionInput, RefundConsumptionResult } from './domain/credit.types.js';

/** FR-05：消费故障精准回冲（原桶优先 + 透支冲减 + 7 天补偿桶） */
export function createCreditRefundService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async refundConsumption(ctx: TenantContext, input: RefundConsumptionInput): Promise<RefundConsumptionResult> {
      if (input.refundPoints !== undefined && (!Number.isInteger(input.refundPoints) || input.refundPoints <= 0)) {
        throw AppError.validation({ refundPoints: ['回冲积分点数必须为正整数'] });
      }
      if (
        input.compensationTtlDays !== undefined &&
        (!Number.isInteger(input.compensationTtlDays) || input.compensationTtlDays <= 0)
      ) {
        throw AppError.validation({ compensationTtlDays: ['补偿桶有效天数必须为正整数'] });
      }

      const reqFp = creditFingerprint({
        originalLedgerId: input.originalLedgerId,
        refundPoints: input.refundPoints ?? null,
      });

      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const existing = await deps.store.findLedgerByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          if (existing.requestFingerprint !== reqFp) {
            throw AppError.conflict('消费回冲幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          const allocations = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, existing.id);
          return {
            result: {
              ledgerId: existing.id,
              refundedPoints: existing.deltaPoints,
              restoredToOriginalPoints: Number(existing.meta?.restoredToOriginalPoints ?? 0),
              reducedOverdraftPoints: Math.abs(existing.overdraftDelta),
              compensationBucketId: existing.meta?.compensationBucketId as BucketId | undefined,
              compensationPoints: Number(existing.meta?.compensationPoints ?? 0),
              allocations,
              replayed: true,
            } satisfies RefundConsumptionResult,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        const now = new Date();
        const { account: locked } = await helpers.lazyExpireBuckets(tx, ctx.tenantId, now);
        const origLedger = await deps.store.findLedgerById(tx, ctx.tenantId, input.originalLedgerId);
        if (!origLedger || origLedger.entryType !== 'CONSUME') {
          throw AppError.notFound('原消费流水不存在');
        }

        const origAllocs = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, origLedger.id);
        const alreadyRefunded = await deps.store.sumRefundedByRelatedLedgerId(tx, ctx.tenantId, origLedger.id);
        const totalConsumed = Math.abs(origLedger.deltaPoints);
        const effectiveRefundPoints = input.refundPoints ?? totalConsumed - alreadyRefunded;

        const bucketsById = await deps.store.findBucketsByIds(
          tx,
          ctx.tenantId,
          origAllocs.map((a) => a.bucketId),
        );
        const plan = planConsumptionRefund({
          originalAllocations: origAllocs.map((a) => ({
            bucketId: a.bucketId,
            deductedPoints: Math.abs(a.deltaPoints),
            unitValueMicros: a.unitValueMicros,
          })),
          originalOverdraftDelta: origLedger.overdraftDelta,
          alreadyRefundedPoints: alreadyRefunded,
          refundPoints: effectiveRefundPoints,
          bucketsById,
          currentOverdraftPoints: locked.overdraftPoints,
          now,
        });

        const ledgerId = IdFactory.ledger();
        const allocRows: InsertAllocationRecord[] = [];
        let restoredToOriginalPoints = 0;

        for (const r of plan.originalBucketRestores) {
          const b = bucketsById.get(r.bucketId)!;
          await deps.store.updateBucketBalance(tx, ctx.tenantId, r.bucketId, b.remainingPoints + r.restorePoints, 'ACTIVE');
          restoredToOriginalPoints += r.restorePoints;
          allocRows.push({
            id: IdFactory.ledgerAllocation(),
            tenantId: ctx.tenantId,
            ledgerId,
            bucketId: r.bucketId,
            deltaPoints: r.restorePoints,
            unitValueMicros: r.unitValueMicros,
            revenueCnyMicros: 0,
          });
        }

        let compensationBucketId: BucketId | undefined;
        if (plan.compensationBucketPoints > 0) {
          compensationBucketId = IdFactory.bucket();
          const ttlDays = input.compensationTtlDays ?? DEFAULT_COMPENSATION_TTL_DAYS;
          await deps.store.insertBucket(tx, {
            id: compensationBucketId,
            tenantId: ctx.tenantId,
            bucketCategory: 'COMPENSATION',
            priority: 1,
            totalPoints: plan.compensationBucketPoints,
            remainingPoints: plan.compensationBucketPoints,
            status: 'ACTIVE',
            expiresAt: new Date(now.getTime() + ttlDays * 86_400_000),
            refundable: false,
            unitValueMicros: 0,
            sourceDomain: 'credit_refund',
            sourceType: 'COMPENSATION',
            sourceRefId: origLedger.id,
            storeId: origLedger.storeId,
            actorId: ctx.userId,
            meta: { originalLedgerId: origLedger.id, reason: input.reason },
          });
          allocRows.push({
            id: IdFactory.ledgerAllocation(),
            tenantId: ctx.tenantId,
            ledgerId,
            bucketId: compensationBucketId,
            deltaPoints: plan.compensationBucketPoints,
            unitValueMicros: 0,
            revenueCnyMicros: 0,
          });
        }

        const addedToBuckets = restoredToOriginalPoints + plan.compensationBucketPoints;
        const nextBalance = locked.totalRemainingPoints + addedToBuckets;
        const nextOverdraft = locked.overdraftPoints - plan.reduceOverdraftPoints;

        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: reqFp,
          entryType: 'REFUND',
          meterKey: origLedger.meterKey,
          deltaPoints: effectiveRefundPoints,
          overdraftDelta: -plan.reduceOverdraftPoints,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: nextOverdraft,
          costCnyMicros: 0,
          revenueCnyMicros: 0,
          relatedLedgerId: origLedger.id,
          storeId: origLedger.storeId,
          actorId: ctx.userId,
          meta: {
            ...(input.meta ?? {}),
            reason: input.reason,
            restoredToOriginalPoints,
            compensationBucketId,
            compensationPoints: plan.compensationBucketPoints,
          },
        });
        if (allocRows.length > 0) await deps.store.insertAllocations(tx, allocRows);

        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: nextBalance,
          heldPoints: locked.heldPoints,
          overdraftPoints: nextOverdraft,
          incrementVersion: true,
        });
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: updatedAcc.heldPoints,
          overdraftPoints: updatedAcc.overdraftPoints,
          now,
        });
        const persistedAllocs = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, ledgerId);

        return {
          result: {
            ledgerId,
            refundedPoints: effectiveRefundPoints,
            restoredToOriginalPoints,
            reducedOverdraftPoints: plan.reduceOverdraftPoints,
            compensationBucketId,
            compensationPoints: plan.compensationBucketPoints,
            allocations: persistedAllocs,
            replayed: false,
          } satisfies RefundConsumptionResult,
          syncPayload: { signedNet, version: updatedAcc.version },
        };
      });

      if (!txOut.result.replayed) {
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'refundConsumption', ctx.traceId);
      }
      return txOut.result;
    },
  };
}
