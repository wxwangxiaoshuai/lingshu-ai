import { computeSignedNetAvailable, verifyAccountInvariants } from '@lingshu/billing';
import { assertPermission, IdFactory, type TenantContext, type TenantId, type TraceId } from '@lingshu/shared';
import { signedNetAfterMicrosecondExpire, type CreditHelpers, type CreditServiceDeps } from './credit-helpers.js';
import type { CreditExpireClock, ReconcileAccountResult } from './domain/credit.types.js';

/** FR-07 / FR-09：单租户会计恒等式校验、Redis 缓存重建与到期桶核销 */
export function createCreditReconcileService(deps: CreditServiceDeps, helpers: CreditHelpers) {
  return {
    async reconcileAccount(
      actorCtx: TenantContext | null,
      tenantId: TenantId,
      opts: { readonly writeAudit?: boolean; readonly traceId?: TraceId; readonly checkpoint?: () => Promise<void> } = {},
    ): Promise<ReconcileAccountResult> {
      if (actorCtx) {
        assertPermission(actorCtx, 'admin.billing.adjust', '仅平台管理员可手动触发对账与缓存重建');
      }
      const traceId = actorCtx?.traceId ?? opts.traceId ?? IdFactory.trace();
      await opts.checkpoint?.();
      const redisSnapBefore = await deps.gate.getSnapshot(tenantId);

      const pgRes = await deps.store.withTenantTx(tenantId, async (tx) => {
        await opts.checkpoint?.();
        const now = new Date();
        // lazyExpireBuckets 内部已先获取账户 FOR UPDATE 行锁，确保恒等式聚合与核销原子一致
        const { account, expiredCount } = await helpers.lazyExpireBuckets(tx, tenantId, now, opts.checkpoint);
        const [aggs, activeBuckets] = await Promise.all([
          deps.store.computeInvariantAggregates(tx, tenantId),
          deps.store.listActiveBuckets(tx, tenantId),
        ]);
        const inv = verifyAccountInvariants({
          account,
          activeBucketsSum: aggs.activeBucketsSum,
          activeHoldsSum: aggs.activeHoldsSum,
          ledgerDeltaSum: aggs.ledgerDeltaSum,
        });
        const pgSignedNetAvailable = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: account.heldPoints,
          overdraftPoints: account.overdraftPoints,
          now,
        });

        // 899 D6：检出纯 Redis 漂移且无桶核销时递增账户版本，确保严格版本守卫（newVer > curVer）下对账纠偏必能写回
        let finalVersion = account.version;
        const hasPureRedisDrift =
          expiredCount === 0 &&
          redisSnapBefore !== null &&
          redisSnapBefore.available !== pgSignedNetAvailable;
        if (hasPureRedisDrift) {
          const bumped = await deps.store.updateAccountSnapshot(tx, tenantId, {
            totalRemainingPoints: account.totalRemainingPoints,
            heldPoints: account.heldPoints,
            overdraftPoints: account.overdraftPoints,
            incrementVersion: true,
          });
          finalVersion = bumped.version;
        }

        if (opts.writeAudit && actorCtx) {
          await deps.store.appendAuditLog(tx, {
            tenantId,
            actorUserId: actorCtx.userId,
            action: 'credit.account.reconcile',
            targetType: 'credit_account',
            targetId: tenantId,
            traceId,
            clientIp: actorCtx.clientIp ?? null,
            beforeSnapshot: { redisBefore: redisSnapBefore?.available ?? null },
            afterSnapshot: {
              pgSignedNetAvailable,
              invariantsOk: inv.ok,
              anomalies: inv.anomalies,
              expiredBucketsCleaned: expiredCount,
            },
          });
        }

        return {
          accountVersion: finalVersion,
          expiredBucketsCleaned: expiredCount,
          invariantsOk: inv.ok,
          anomalies: inv.anomalies,
          pgSignedNetAvailable,
        };
      });

      const redisBefore = redisSnapBefore?.available ?? null;
      // 仅在无正常桶核销的情况下判定为异常 Redis 漂移，避免正常到期核销触发 HIGH 级假告警（899 MEDIUM-3）
      const redisDrift =
        pgRes.expiredBucketsCleaned === 0 &&
        redisBefore !== null &&
        redisBefore !== pgRes.pgSignedNetAvailable;

      // 核销已提交时，保留版本保护的提交后同步；纯缓存纠偏仍需持锁。
      if (pgRes.expiredBucketsCleaned === 0) await opts.checkpoint?.();

      if (!pgRes.invariantsOk || redisDrift) {
        deps.logger.error(
          {
            alertLevel: 'HIGH',
            traceId,
            tenantId,
            invariantsOk: pgRes.invariantsOk,
            anomalies: pgRes.anomalies,
            redisBefore,
            pgSignedNetAvailable: pgRes.pgSignedNetAvailable,
          },
          '积分账户对账检出恒等式异常或 Redis 缓存漂移，已按 PG 真相自动纠偏',
        );
      }

      const redisRebuilt = await deps.gate.syncAvailable(
        tenantId,
        pgRes.pgSignedNetAvailable,
        pgRes.accountVersion,
        helpers.ttlSeconds,
      );

      return {
        tenantId,
        expiredBucketsCleaned: pgRes.expiredBucketsCleaned,
        invariantsOk: pgRes.invariantsOk,
        anomalies: pgRes.anomalies,
        pgSignedNetAvailable: pgRes.pgSignedNetAvailable,
        redisBefore,
        redisDrift,
        redisRebuilt,
      };
    },

    async expireTenantBuckets(
      tenantId: TenantId,
      traceId?: TraceId,
      now: CreditExpireClock = new Date(),
    ): Promise<number> {
      const expireClock = now;
      const txOut = await deps.store.withTenantTx(tenantId, async (tx) => {
        const { account, expiredPoints } = await helpers.lazyExpireBuckets(tx, tenantId, expireClock);
        if (expiredPoints === 0) return null;
        const activeBuckets = await deps.store.listActiveBuckets(tx, tenantId);
        // 无 scope 微秒核销后，剩余 ACTIVE 桶已全部晚于 freezeAt，按状态汇总即可
        const signedNet =
          typeof expireClock === 'string'
            ? signedNetAfterMicrosecondExpire(activeBuckets, account)
            : computeSignedNetAvailable({
                activeBuckets,
                heldPoints: account.heldPoints,
                overdraftPoints: account.overdraftPoints,
                now: expireClock,
              });
        return {
          expiredPoints,
          overdraftPoints: account.overdraftPoints,
          syncPayload: { signedNet, version: account.version },
        };
      });

      if (!txOut) return 0;
      await helpers.syncRedisSafe(tenantId, txOut.syncPayload, 'bucketExpirySweep', traceId);
      await helpers.notifyLowBalanceSafe({
        tenantId,
        signedNetAvailable: txOut.syncPayload.signedNet,
        overdraftPoints: txOut.overdraftPoints,
        reason: 'BUCKET_EXPIRE',
      });
      return txOut.expiredPoints;
    },
  };
}
