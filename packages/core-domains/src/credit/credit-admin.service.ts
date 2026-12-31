import { computeSignedNetAvailable, planBucketDeductions } from '@lingshu/billing';
import {
  AppError,
  assertPermission,
  IdFactory,
  type CreditAccountStatus,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import { applyCreditInflowInTx } from './credit-inflow.service.js';
import { bucketsSpendableDuringRefundPause } from './credit-spend-guard.js';
import type { AdjustCreditsInput, AdjustCreditsResult, CreditAccountEntity } from './domain/credit.types.js';

/** FR-09 / BR-08：管理端防穿仓人工调账与风控冻结/解冻 */
export function createCreditAdminService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async adjustCredits(adminCtx: TenantContext, input: AdjustCreditsInput): Promise<AdjustCreditsResult> {
      assertPermission(adminCtx, 'admin.billing.adjust', '仅平台管理员可执行人工积分调账');
      if (!Number.isSafeInteger(input.deltaPoints) || input.deltaPoints === 0) {
        throw AppError.validation({ deltaPoints: ['调账积分点数必须为非零安全整数'] });
      }
      const unitValueMicros = input.unitValueMicros ?? 0;
      if (!Number.isSafeInteger(unitValueMicros) || unitValueMicros < 0) {
        throw AppError.validation({ unitValueMicros: ['单点价值必须为非负安全整数微元'] });
      }
      if (BigInt(Math.abs(input.deltaPoints)) * BigInt(unitValueMicros) > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw AppError.validation({ deltaPoints: ['调账点数与单点价值乘积超出安全整数范围'] });
      }

      const reqFp = creditFingerprint({
        tenantId: input.tenantId,
        deltaPoints: input.deltaPoints,
        reason: input.reason,
        bucketCategory: input.bucketCategory ?? 'CUSTOM',
        priority: input.priority ?? 2,
        expiresAt: input.expiresAt ? input.expiresAt.toISOString() : null,
        refundable: input.refundable ?? false,
        unitValueMicros,
      });

      const txOut = await deps.store.withTenantTx(input.tenantId, async (tx) => {
        if (input.deltaPoints > 0) {
          const res = await applyCreditInflowInTx(deps, helpers, tx, {
            tenantId: input.tenantId,
            points: input.deltaPoints,
            inflowEntryType: 'ADJUST',
            inflowKeySuffix: 'adjust',
            idempotencyKey: input.idempotencyKey,
            reqFp,
            bucketCategory: input.bucketCategory ?? 'CUSTOM',
            priority: input.priority ?? 2,
            expiresAt: input.expiresAt ?? null,
            refundable: input.refundable ?? false,
            unitValueMicros: input.unitValueMicros ?? 0,
            sourceDomain: 'admin_adjust',
            sourceType: 'MANUAL_ADJUST',
            sourceRefId: input.idempotencyKey,
            storeId: null,
            actorId: adminCtx.userId,
            meta: { reason: input.reason },
          });
          if (!res.replayed) {
            await deps.store.appendAuditLog(tx, {
              tenantId: input.tenantId,
              actorUserId: adminCtx.userId,
              action: 'credit.adjust',
              targetType: 'credit_account',
              targetId: input.tenantId,
              traceId: adminCtx.traceId,
              clientIp: adminCtx.clientIp ?? null,
              afterSnapshot: {
                deltaPoints: input.deltaPoints,
                reason: input.reason,
                balanceAfterPoints: res.balanceAfterPoints,
                overdraftAfterPoints: res.overdraftAfterPoints,
              },
            });
          }
          return {
            result: {
              ledgerId: res.inflowLedgerId,
              repayLedgerId: res.repayLedgerId,
              bucketId: res.bucketId,
              deltaPoints: input.deltaPoints,
              balanceAfterPoints: res.balanceAfterPoints,
              overdraftAfterPoints: res.overdraftAfterPoints,
              replayed: res.replayed,
            } satisfies AdjustCreditsResult,
            syncPayload: res.syncPayload,
          };
        }

        await deps.store.ensureAndLockAccount(tx, input.tenantId);
        const adjustKey = `${input.idempotencyKey}:adjust`;
        const repayKey = `${input.idempotencyKey}:repay`;
        const existing = await deps.store.findLedgersByIdempotencyKeys(tx, input.tenantId, [
          input.idempotencyKey,
          repayKey,
          adjustKey,
        ]);
        if (existing.length > 0) {
          if (existing.some((e) => e.requestFingerprint !== reqFp)) {
            throw AppError.conflict('人工调账幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          const row = existing.find((e) => e.idempotencyKey === adjustKey) ?? existing[0]!;
          return {
            result: {
              ledgerId: row.id,
              deltaPoints: row.deltaPoints,
              balanceAfterPoints: row.balanceAfterPoints,
              overdraftAfterPoints: row.overdraftAfterPoints,
              replayed: true,
            } satisfies AdjustCreditsResult,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        const now = new Date();
        const { account: locked } = await helpers.lazyExpireBuckets(tx, input.tenantId, now);
        const activeBuckets = await deps.store.listActiveBuckets(tx, input.tenantId);
        // 899 MEDIUM-2：负向调账同样排除退款暂停中的订单桶，防止破坏退款回收一致性
        const spendableBuckets = await bucketsSpendableDuringRefundPause(tx, input.tenantId, activeBuckets);
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets: spendableBuckets,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });
        const deductAbs = Math.abs(input.deltaPoints);
        if (deductAbs > signedNetBefore) {
          throw AppError.of({
            code: 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST',
            httpStatus: 409,
            message: '扣除在途冻结与退款暂停桶后的净可用积分不足，拒绝负向调账',
          });
        }

        const plan = planBucketDeductions({
          buckets: spendableBuckets,
          requiredPoints: deductAbs,
          now,
          mode: 'STRICT',
          currentOverdraftPoints: locked.overdraftPoints,
        });
        for (const a of plan.allocations) {
          await deps.store.updateBucketBalance(tx, input.tenantId, a.bucketId, a.nextRemainingPoints, a.nextStatus);
        }

        const nextBalance = locked.totalRemainingPoints - deductAbs;
        const ledgerId = IdFactory.ledger();
        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: input.tenantId,
          idempotencyKey: adjustKey,
          requestFingerprint: reqFp,
          entryType: 'ADJUST',
          meterKey: 'credit.admin_adjust',
          deltaPoints: -deductAbs,
          overdraftDelta: 0,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: locked.overdraftPoints,
          costCnyMicros: 0,
          revenueCnyMicros: 0,
          actorId: adminCtx.userId,
          meta: { reason: input.reason },
        });
        await deps.store.insertAllocations(
          tx,
          plan.allocations.map((a) => ({
            id: IdFactory.ledgerAllocation(),
            tenantId: input.tenantId,
            ledgerId,
            bucketId: a.bucketId,
            deltaPoints: a.deltaPoints,
            unitValueMicros: a.unitValueMicros,
            revenueCnyMicros: 0,
          })),
        );
        const updatedAcc = await deps.store.updateAccountSnapshot(tx, input.tenantId, {
          totalRemainingPoints: nextBalance,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          incrementVersion: true,
        });
        await deps.store.appendAuditLog(tx, {
          tenantId: input.tenantId,
          actorUserId: adminCtx.userId,
          action: 'credit.adjust',
          targetType: 'credit_account',
          targetId: input.tenantId,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          beforeSnapshot: { totalRemainingPoints: locked.totalRemainingPoints },
          afterSnapshot: {
            totalRemainingPoints: nextBalance,
            deltaPoints: input.deltaPoints,
            reason: input.reason,
          },
        });
        const fullSignedNetBefore = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });
        return {
          result: {
            ledgerId,
            deltaPoints: input.deltaPoints,
            balanceAfterPoints: nextBalance,
            overdraftAfterPoints: locked.overdraftPoints,
            replayed: false,
          } satisfies AdjustCreditsResult,
          // 899 P1-1 / D6：回写 Redis 统一使用全量 activeBuckets 净额减去 deductAbs，与 holdCredits 口径一致
          syncPayload: { signedNet: fullSignedNetBefore - deductAbs, version: updatedAcc.version },
        };
      });

      if (!txOut.result.replayed) {
        await helpers.syncRedisSafe(input.tenantId, txOut.syncPayload, 'adjustCredits', adminCtx.traceId);
      }
      return txOut.result;
    },

    async updateAccountStatus(
      adminCtx: TenantContext,
      input: { readonly tenantId: TenantId; readonly status: CreditAccountStatus; readonly reason: string },
    ): Promise<CreditAccountEntity> {
      assertPermission(adminCtx, 'admin.billing.adjust', '仅平台管理员可冻结或解冻积分账户');
      return deps.store.withTenantTx(input.tenantId, async (tx) => {
        const before = await deps.store.ensureAndLockAccount(tx, input.tenantId);
        const updated = await deps.store.updateAccountStatus(tx, input.tenantId, {
          status: input.status,
          frozenReason: input.status === 'FROZEN' ? input.reason : null,
          frozenAt: input.status === 'FROZEN' ? new Date() : null,
        });
        await deps.store.appendAuditLog(tx, {
          tenantId: input.tenantId,
          actorUserId: adminCtx.userId,
          action: input.status === 'FROZEN' ? 'credit.account.freeze' : 'credit.account.unfreeze',
          targetType: 'credit_account',
          targetId: input.tenantId,
          traceId: adminCtx.traceId,
          clientIp: adminCtx.clientIp ?? null,
          beforeSnapshot: { status: before.status, frozenReason: before.frozenReason },
          afterSnapshot: { status: updated.status, frozenReason: updated.frozenReason, reason: input.reason },
        });
        return updated;
      });
    },
  };
}
