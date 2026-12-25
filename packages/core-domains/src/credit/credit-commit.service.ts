import { computeSignedNetAvailable, planBucketDeductions } from '@lingshu/billing';
import { AppError, IdFactory, type TenantContext } from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { InsertAllocationRecord } from './credit.store.js';
import type { CommitHoldInput, CommitHoldResult } from './domain/credit.types.js';

import { getPendingFee } from './credit-pending-fee.js';
import { bucketsSpendableDuringRefundPause, lockSubscriptionBeforeCredits } from './credit-spend-guard.js';

/** FR-04：两阶段跨桶分摊结算（支持实耗超预估入透支 + EXPIRED 迟到结算 Late Commit） */
export function createCreditCommitService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async commitHold(ctx: TenantContext, input: CommitHoldInput): Promise<CommitHoldResult> {
      if (!Number.isInteger(input.actualPoints) || input.actualPoints < 0) {
        throw AppError.validation({ actualPoints: ['结算实耗点数必须为非负整数'] });
      }
      if (!Number.isInteger(input.costCnyMicros) || input.costCnyMicros < 0) {
        throw AppError.validation({ costCnyMicros: ['采购成本微元必须为非负整数'] });
      }

      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        await lockSubscriptionBeforeCredits(tx, ctx.tenantId);
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold) {
          throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
        }
        if(hold.meterKey==='asset.understand'){
          const receipt=hold.meta.pendingFee===undefined?null:getPendingFee(hold,await deps.store.pendingFeeClock(tx)).snapshot;
          if(!receipt?.evidence||receipt.actionId!==hold.bizRefId||!receipt.evidence.receiptId.startsWith('asset-success:')||
            receipt.evidence.receiptId!==input.meta?.receiptId||receipt.evidence.actualPoints!==input.actualPoints||
            receipt.evidence.costCnyMicros!==input.costCnyMicros)throw AppError.conflict('素材父单缺少一致的成功凭据');
        }
        if (hold.status === 'COMMITTED') {
          if (hold.actualPoints !== input.actualPoints) {
            throw AppError.conflict('预冻结结算幂等重放实耗点数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          const ledger = await deps.store.findLedgerById(tx, ctx.tenantId, hold.ledgerId!);
          const allocations = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, hold.ledgerId!);
          return {
            result: {
              holdId: hold.id,
              ledgerId: hold.ledgerId!,
              actualPoints: hold.actualPoints ?? 0,
              revenueCnyMicros: ledger?.revenueCnyMicros ?? 0,
              overdraftDelta: ledger?.overdraftDelta ?? 0,
              allocations,
              lateCommitted: hold.lateCommitted,
              replayed: true,
            } satisfies CommitHoldResult,
            nextOverdraft: 0,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }
        if (hold.status === 'RELEASED') {
          throw AppError.of({
            code: 'CREDIT_HOLD_ALREADY_RELEASED',
            httpStatus: 409,
            message: '该预冻结单已释放，拒绝结算',
          });
        }

        if (hold.meta.pendingFee !== undefined) {
          const { snapshot, decision } = getPendingFee(hold, await deps.store.pendingFeeClock(tx));
          if (decision !== 'settle_by_original_key' || snapshot.evidence?.actualPoints !== input.actualPoints ||
              snapshot.evidence.costCnyMicros !== input.costCnyMicros ||
              snapshot.evidence.receiptId !== input.meta?.receiptId || hold.meterKey !== (input.meterKey ?? hold.meterKey)) {
            throw AppError.conflict('待核费用缺少期限内凭据或结算参数不一致');
          }
        }

        const now = new Date();
        const { account: locked } = await helpers.lazyExpireBuckets(tx, ctx.tenantId, now);
        const isLateCommit = hold.status === 'EXPIRED';
        const nextHeld = isLateCommit ? locked.heldPoints : Math.max(0, locked.heldPoints - hold.estimatedPoints);
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const spendable = await bucketsSpendableDuringRefundPause(tx, ctx.tenantId, activeBuckets);

        const plan = planBucketDeductions({
          buckets: spendable,
          requiredPoints: input.actualPoints,
          now,
          mode: 'FORCE_COMMIT',
          currentOverdraftPoints: locked.overdraftPoints,
        });

        let bucketDeductedSum = 0;
        for (const a of plan.allocations) {
          bucketDeductedSum += Math.abs(a.deltaPoints);
          await deps.store.updateBucketBalance(tx, ctx.tenantId, a.bucketId, a.nextRemainingPoints, a.nextStatus);
        }

        let finalOverdraftDelta = plan.overdraftDelta;
        let platformAbsorbedPoints = 0;
        if (input.capOverdraftAtLimit && plan.overdraftDelta > 0) {
          // 方案 A（INV-03 绝对 0 透支）：当 !hold.allowOverdraft 时允许的额外透支上限为 0，极端尾差由平台吸收
          const maxAdditionalOverdraft = hold.allowOverdraft
            ? Math.max(0, hold.overdraftLimitPoints - locked.overdraftPoints)
            : 0;
          if (plan.overdraftDelta > maxAdditionalOverdraft) {
            platformAbsorbedPoints = plan.overdraftDelta - maxAdditionalOverdraft;
            finalOverdraftDelta = maxAdditionalOverdraft;
          }
        }
        // 第三会计恒等式守恒：ledger.deltaPoints 严格等于 -(bucketDeductedSum + finalOverdraftDelta)
        const chargedPoints = bucketDeductedSum + finalOverdraftDelta;
        const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
        const nextOverdraft = locked.overdraftPoints + finalOverdraftDelta;
        const ledgerId = IdFactory.ledger();

        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: ctx.tenantId,
          idempotencyKey: `hold:commit:${hold.id}`,
          requestFingerprint: creditFingerprint({ holdId: hold.id, actualPoints: input.actualPoints }),
          entryType: 'CONSUME',
          meterKey: input.meterKey ?? hold.meterKey,
          deltaPoints: -chargedPoints,
          overdraftDelta: finalOverdraftDelta,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: nextOverdraft,
          costCnyMicros: input.costCnyMicros,
          revenueCnyMicros: plan.totalRevenueCnyMicros,
          holdId: hold.id,
          storeId: hold.storeId,
          actorId: hold.actorId,
          meta: {
            ...(input.meta ?? {}),
            lateCommitted: isLateCommit,
            estimatedPoints: hold.estimatedPoints,
            ...(platformAbsorbedPoints > 0
              ? { rawActualPoints: input.actualPoints, platformAbsorbedPoints }
              : {}),
          },
        });

        const allocRows: InsertAllocationRecord[] = plan.allocations.map((a) => ({
          id: IdFactory.ledgerAllocation(),
          tenantId: ctx.tenantId,
          ledgerId,
          bucketId: a.bucketId,
          deltaPoints: a.deltaPoints,
          unitValueMicros: a.unitValueMicros,
          revenueCnyMicros: a.revenueCnyMicros,
        }));
        if (allocRows.length > 0) await deps.store.insertAllocations(tx, allocRows);

        await deps.store.markHoldCommitted(tx, ctx.tenantId, {
          holdId: hold.id,
          actualPoints: input.actualPoints,
          ledgerId,
          lateCommitted: isLateCommit,
          settledAt: now,
        });
        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: nextBalance,
          heldPoints: nextHeld,
          overdraftPoints: nextOverdraft,
          incrementVersion: true,
        });

        const remainingActive = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets: remainingActive,
          heldPoints: nextHeld,
          overdraftPoints: nextOverdraft,
          now,
        });
        const persistedAllocs = await deps.store.listAllocationsByLedgerId(tx, ctx.tenantId, ledgerId);

        return {
          result: {
            holdId: hold.id,
            ledgerId,
            actualPoints: input.actualPoints,
            revenueCnyMicros: plan.totalRevenueCnyMicros,
            overdraftDelta: finalOverdraftDelta,
            allocations: persistedAllocs,
            lateCommitted: isLateCommit,
            replayed: false,
          } satisfies CommitHoldResult,
          nextOverdraft,
          syncPayload: { signedNet, version: updatedAcc.version },
        };
      });

      if (!txOut.result.replayed) {
        if (txOut.result.lateCommitted) {
          deps.logger.warn(
            { traceId: ctx.traceId, tenantId: ctx.tenantId, holdId: input.holdId, actualPoints: input.actualPoints },
            '触发超时预冻结单迟到结算（Late Commit）',
          );
        }
        if (txOut.result.overdraftDelta > 0) {
          deps.logger.error(
            {
              alertLevel: 'HIGH',
              traceId: ctx.traceId,
              tenantId: ctx.tenantId,
              holdId: input.holdId,
              overdraftDelta: txOut.result.overdraftDelta,
            },
            '结算实耗超出可用积分余额，差额已记入透支负债',
          );
        }
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'commitHold', ctx.traceId);
        if (txOut.syncPayload) {
          await helpers.notifyLowBalanceSafe({
            tenantId: ctx.tenantId,
            signedNetAvailable: txOut.syncPayload.signedNet,
            overdraftPoints: txOut.nextOverdraft,
            reason: 'COMMIT_HOLD',
          });
        }
      }

      return txOut.result;
    },
  };
}
