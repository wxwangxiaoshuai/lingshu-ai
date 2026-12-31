import { computeSignedNetAvailable, planSourceRevoke } from '@lingshu/billing';
import { AppError, IdFactory, type BucketId, type LedgerId, type TenantContext } from '@lingshu/shared';
import { creditFingerprint, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { CreditTxHandle, RevokeBySourceInput, RevokeBySourceResult } from './domain/credit.types.js';

/** FR-06：来源批次双模式回收（STRICT_FULL / REVOKE_REMAINING，支持外部 tx + afterCommit） */
export function createCreditRevokeService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async revokeBySource(ctx: TenantContext, input: RevokeBySourceInput): Promise<RevokeBySourceResult> {
      const reqFp = creditFingerprint({
        sourceDomain: input.sourceDomain,
        sourceRefId: input.sourceRefId,
        mode: input.mode,
        onlyBucketIds: input.onlyBucketIds ? [...input.onlyBucketIds].sort() : undefined,
      });

      const runInTx = async (tx: CreditTxHandle) => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const existing = await deps.store.findLedgerByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
        if (existing) {
          if (existing.requestFingerprint !== reqFp) {
            throw AppError.conflict('来源回收幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
          }
          return {
            ledgerId: existing.id,
            revokedPoints: Math.abs(existing.deltaPoints),
            unrecoverablePoints: Number(existing.meta?.unrecoverablePoints ?? 0),
            revokedBucketIds: (existing.meta?.revokedBucketIds as BucketId[] | undefined) ?? [],
            partialRevokedBucketIds: (existing.meta?.partialRevokedBucketIds as BucketId[] | undefined) ?? [],
            replayed: true,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        const now = new Date();
        const { account: locked, expiredPoints } = await helpers.lazyExpireBuckets(tx, ctx.tenantId, now);
        const [batchBuckets, repaidOverdraftPoints, activeBuckets] = await Promise.all([
          deps.store.findBucketsBySource(tx, ctx.tenantId, input.sourceDomain, input.sourceRefId),
          deps.store.sumOverdraftRepaidBySource(tx, ctx.tenantId, input.sourceDomain, input.sourceRefId),
          deps.store.listActiveBuckets(tx, ctx.tenantId),
        ]);
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });

        const allowed = input.onlyBucketIds ? new Set(input.onlyBucketIds) : null;
        // 899 Bug 5：onlyBucketIds 传入空数组表示本次不回收；局部子集回收不重复计入整单 repaidOverdraftPoints
        if (allowed && allowed.size === 0) {
          return {
            ledgerId: '' as LedgerId,
            revokedPoints: 0,
            unrecoverablePoints: 0,
            revokedBucketIds: [] as BucketId[],
            partialRevokedBucketIds: [] as BucketId[],
            replayed: false,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }
        const scopedBuckets = allowed ? batchBuckets.filter((bucket) => allowed.has(bucket.id)) : batchBuckets;
        const plan = planSourceRevoke({
          mode: input.mode,
          batchBuckets: scopedBuckets,
          repaidOverdraftPoints: allowed ? 0 : repaidOverdraftPoints,
          signedNetAvailable: signedNetBefore,
          now,
        });

        const ledgerId = IdFactory.ledger();
        const revokedBucketIds: BucketId[] = [];
        const partialRevokedBucketIds: BucketId[] = [];

        for (const item of plan.bucketsToRevoke) {
          await deps.store.updateBucketBalance(
            tx,
            ctx.tenantId,
            item.bucketId,
            item.nextRemainingPoints,
            item.nextStatus,
          );
          if (item.nextStatus === 'REVOKED') revokedBucketIds.push(item.bucketId);
          else partialRevokedBucketIds.push(item.bucketId);
        }

        const nextBalance = locked.totalRemainingPoints - plan.totalRevokePoints;
        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: ctx.tenantId,
          idempotencyKey: input.idempotencyKey,
          requestFingerprint: reqFp,
          entryType: 'REVOKE',
          meterKey: `credit.revoke.${input.sourceDomain}`,
          deltaPoints: -plan.totalRevokePoints,
          overdraftDelta: 0,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: locked.overdraftPoints,
          costCnyMicros: 0,
          revenueCnyMicros: 0,
          sourceDomain: input.sourceDomain,
          sourceType: input.mode,
          sourceRefId: input.sourceRefId,
          actorId: ctx.userId,
          meta: {
            ...(input.meta ?? {}),
            reason: input.reason,
            unrecoverablePoints: plan.unrecoverablePoints,
            revokedBucketIds,
            partialRevokedBucketIds,
          },
        });
        if (plan.bucketsToRevoke.length > 0) {
          await deps.store.insertAllocations(
            tx,
            plan.bucketsToRevoke.map((item) => ({
              id: IdFactory.ledgerAllocation(),
              tenantId: ctx.tenantId,
              ledgerId,
              bucketId: item.bucketId,
              deltaPoints: -item.revokePoints,
              unitValueMicros: item.unitValueMicros,
              revenueCnyMicros: 0,
            })),
          );
        }

        const updatedAcc =
          plan.totalRevokePoints > 0
            ? await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
                totalRemainingPoints: nextBalance,
                heldPoints: locked.heldPoints,
                overdraftPoints: locked.overdraftPoints,
                incrementVersion: true,
              })
            : locked;

        const syncPayload =
          plan.totalRevokePoints > 0 || expiredPoints > 0
            ? { signedNet: signedNetBefore - plan.totalRevokePoints, version: updatedAcc.version }
            : null;

        return {
          ledgerId,
          revokedPoints: plan.totalRevokePoints,
          unrecoverablePoints: plan.unrecoverablePoints,
          revokedBucketIds,
          partialRevokedBucketIds,
          replayed: false,
          syncPayload,
        };
      };

      const txOut = input.tx
        ? await runInTx(input.tx)
        : await deps.store.withTenantTx(ctx.tenantId, runInTx);

      const afterCommit = async () => {
        await helpers.syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'revokeBySource', ctx.traceId);
      };

      if (!input.tx && !txOut.replayed) {
        await afterCommit();
      }

      return {
        ledgerId: txOut.ledgerId,
        revokedPoints: txOut.revokedPoints,
        unrecoverablePoints: txOut.unrecoverablePoints,
        revokedBucketIds: txOut.revokedBucketIds,
        partialRevokedBucketIds: txOut.partialRevokedBucketIds,
        replayed: txOut.replayed,
        afterCommit,
      };
    },
  };
}
