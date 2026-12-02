import { computeSignedNetAvailable, type CreditGatePort } from '@lingshu/billing';
import { IdFactory, SYSTEM_CREDIT_ACTOR_ID, type HoldId, type Logger, type TenantId, type TraceId } from '@lingshu/shared';
import type { CreditService } from './credit.service.js';
import type { CreditStorePort } from './credit.store.js';

export interface CreditJobRunOptions {
  readonly batchSize?: number;
  readonly tenantId?: TenantId;
  readonly traceId?: TraceId;
}

export interface CreditMaintenanceJobs {
  readonly holdExpirySweepJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{ scannedTenants: number; expiredCount: number; failedTenants: number }>;
  };
  readonly bucketExpirySweepJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{ scannedTenants: number; expiredPointsTotal: number; failedTenants: number }>;
  };
  readonly reconciliationJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{
      scannedTenants: number;
      driftCount: number;
      anomalyCount: number;
      failedTenants: number;
    }>;
  };
}

/**
 * 独立积分中心三大后台守护自愈任务：
 * 1. HoldExpirySweepJob：回收超时 HELD 冻结单，彻底消灭幽灵冻结；
 * 2. BucketExpirySweepJob：核销到期 ACTIVE 桶，写 EXPIRE 流水并触发低余额预警；
 * 3. CreditReconciliationJob：核验三项会计恒等式与 PG↔Redis 差值并自动纠偏。
 */
export function createCreditMaintenanceJobs(deps: {
  readonly store: CreditStorePort;
  readonly gate: CreditGatePort;
  readonly creditService: CreditService;
  readonly logger: Logger;
  readonly redisAvailTtlSeconds: number;
}): CreditMaintenanceJobs {
  return {
    holdExpirySweepJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const now = new Date();
        const traceId = opts.traceId ?? IdFactory.trace();
        const expired = await deps.store.withAdminTx((tx) =>
          deps.store.findExpiredHoldKeys(tx, {
            now,
            limit: opts.batchSize ?? 200,
            tenantId: opts.tenantId,
          }),
        );

        const byTenant = new Map<TenantId, HoldId[]>();
        for (const item of expired) {
          const list = byTenant.get(item.tenantId) ?? [];
          list.push(item.holdId);
          byTenant.set(item.tenantId, list);
        }

        let expiredCount = 0;
        let failedTenants = 0;

        for (const [tenantId, holdIds] of byTenant) {
          try {
            const syncPayload = await deps.store.withTenantTx(tenantId, async (tx) => {
              const acc = await deps.store.ensureAndLockAccount(tx, tenantId);
              let releasedSum = 0;
              for (const holdId of holdIds) {
                const updated = await deps.store.markHoldExpiredIfStillHeld(tx, tenantId, holdId, now);
                if (updated) {
                  releasedSum += updated.estimatedPoints;
                  expiredCount += 1;
                }
              }
              // P1-5：若目标 Hold 均已被并发结算/释放，跳过版本更新与 Redis 刷新
              if (releasedSum === 0) return null;

              const nextHeld = Math.max(0, acc.heldPoints - releasedSum);
              const updatedAcc = await deps.store.updateAccountSnapshot(tx, tenantId, {
                totalRemainingPoints: acc.totalRemainingPoints,
                heldPoints: nextHeld,
                overdraftPoints: acc.overdraftPoints,
                incrementVersion: true,
              });
              const activeBuckets = await deps.store.listActiveBuckets(tx, tenantId);
              const signedNet = computeSignedNetAvailable({
                activeBuckets,
                heldPoints: nextHeld,
                overdraftPoints: acc.overdraftPoints,
                now,
              });
              return { signedNet, version: updatedAcc.version };
            });

            if (syncPayload) {
              await deps.gate.syncAvailable(
                tenantId,
                syncPayload.signedNet,
                syncPayload.version,
                deps.redisAvailTtlSeconds,
              );
            }
          } catch (err) {
            failedTenants += 1;
            deps.logger.error(
              { err, traceId, tenantId, actorId: SYSTEM_CREDIT_ACTOR_ID },
              '超时 Hold 回收扫表租户处理失败',
            );
          }
        }

        return { scannedTenants: byTenant.size, expiredCount, failedTenants };
      },
    },

    bucketExpirySweepJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const traceId = opts.traceId ?? IdFactory.trace();
        const tenantIds = opts.tenantId
          ? [opts.tenantId]
          : await deps.store.withAdminTx((tx) =>
              deps.store.findTenantIdsWithExpiredBuckets(tx, new Date(), opts.batchSize ?? 200),
            );

        let expiredPointsTotal = 0;
        let failedTenants = 0;

        for (const tenantId of tenantIds) {
          try {
            expiredPointsTotal += await deps.creditService.expireTenantBuckets(tenantId, traceId);
          } catch (err) {
            failedTenants += 1;
            deps.logger.error(
              { err, traceId, tenantId, actorId: SYSTEM_CREDIT_ACTOR_ID },
              '过期积分桶核销扫表租户处理失败',
            );
          }
        }

        return { scannedTenants: tenantIds.length, expiredPointsTotal, failedTenants };
      },
    },

    reconciliationJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const traceId = opts.traceId ?? IdFactory.trace();
        const tenantIds = opts.tenantId
          ? [opts.tenantId]
          : await deps.store.withAdminTx((tx) => deps.store.listAccountTenantIds(tx, opts.batchSize ?? 200));

        let driftCount = 0;
        let anomalyCount = 0;
        let failedTenants = 0;

        for (const tenantId of tenantIds) {
          try {
            const res = await deps.creditService.reconcileAccount(null, tenantId, { writeAudit: false, traceId });
            if (!res.invariantsOk) anomalyCount += 1;
            if (res.redisDrift) driftCount += 1;
          } catch (err) {
            failedTenants += 1;
            deps.logger.error(
              { err, traceId, tenantId, actorId: SYSTEM_CREDIT_ACTOR_ID },
              '积分账户对账任务租户处理失败',
            );
          }
        }

        return { scannedTenants: tenantIds.length, driftCount, anomalyCount, failedTenants };
      },
    },
  };
}
