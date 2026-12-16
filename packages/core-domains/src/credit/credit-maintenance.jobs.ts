import { pendingFeeDeadline, computeSignedNetAvailable, type CreditGatePort } from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  IdFactory,
  SYSTEM_CREDIT_ACTOR_ID,
  type HoldId,
  type Logger,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';
import { getPendingFee } from './credit-pending-fee.js';
import type { CreditService } from './credit.service.js';
import type { CreditStorePort } from './credit.store.js';

export interface CreditJobRunOptions {
  readonly batchSize?: number;
  readonly tenantId?: TenantId;
  readonly traceId?: TraceId;
}

export interface CreditMaintenanceJobs {
  readonly holdExpirySweepJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{
      skipped: boolean;
      scannedTenants: number;
      expiredCount: number;
      failedTenants: number;
    }>;
  };
  readonly bucketExpirySweepJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{
      skipped: boolean;
      scannedTenants: number;
      expiredPointsTotal: number;
      failedTenants: number;
    }>;
  };
  readonly reconciliationJob: {
    runOnce(opts?: CreditJobRunOptions): Promise<{
      skipped: boolean;
      scannedTenants: number;
      driftCount: number;
      anomalyCount: number;
      failedTenants: number;
    }>;
  };
}

/**
 * 独立积分中心三大后台守护自愈任务（全部具备系统级非阻塞分布式锁防并发重复扫表）：
 * 1. HoldExpirySweepJob：回收超时 HELD 冻结单，彻底消灭幽灵冻结；
 * 2. BucketExpirySweepJob：核销到期 ACTIVE 桶，写 EXPIRE 流水并触发低余额预警；
 * 3. CreditReconciliationJob：核验三项会计恒等式与 PG↔Redis 差值并自动纠偏。
 */
export function createCreditMaintenanceJobs(deps: {
  readonly store: CreditStorePort;
  readonly gate: CreditGatePort;
  readonly creditService: CreditService;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly redisAvailTtlSeconds: number;
}): CreditMaintenanceJobs {
  async function settlePendingFees(opts: CreditJobRunOptions, now: Date, traceId: TraceId) {
    const holds = await deps.store.withAdminTx(tx =>
      deps.store.listPendingFeeEvidencePlatform(tx, opts.batchSize ?? 200, opts.tenantId));
    for (const hold of holds) {
      try {
        const { snapshot, decision } = getPendingFee(hold, now);
        const evidence = snapshot.evidence;
        if (!evidence) continue;
        const ctx = { tenantId: hold.tenantId, userId: SYSTEM_CREDIT_ACTOR_ID, role: 'tenant_owner' as const, traceId };
        if (decision === 'release') {
          await deps.creditService.releaseHold(ctx, { holdId: hold.id, reason: 'PENDING_FEE_NO_CHARGE' });
        } else if (decision === 'settle_by_original_key') {
          await deps.creditService.commitHold(ctx, {
            holdId: hold.id, actualPoints: evidence.actualPoints, costCnyMicros: evidence.costCnyMicros,
            meterKey: hold.meterKey, meta: { receiptId: evidence.receiptId },
          });
        }
      } catch (err) {
        deps.logger.warn({ traceId, tenantId: hold.tenantId, holdId: hold.id }, '待核费用结算失败，等待重试');
      }
    }
  }

  return {
    holdExpirySweepJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const traceId = opts.traceId ?? IdFactory.trace();
        const handle = await deps.lock.acquire({
          target: { scope: 'system', resource: 'credit:job:hold_expiry' },
          ttlMs: 60_000,
          waitTimeoutMs: 0,
          traceId,
        });
        if (!handle) {
          return { skipped: true, scannedTenants: 0, expiredCount: 0, failedTenants: 0 };
        }

        try {
          const now = new Date();
          await settlePendingFees(opts, now, traceId);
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
                  const hold = await deps.store.findHoldById(tx, tenantId, holdId);
                  const dispatch = hold?.meta.modelDispatch;
                  if (hold?.status === 'HELD' && !hold.meta.pendingFee && dispatch && typeof dispatch === 'object' &&
                      'actionId' in dispatch && typeof dispatch.actionId === 'string' &&
                      'atMs' in dispatch && typeof dispatch.atMs === 'number') {
                    const deadlineMs = Number(pendingFeeDeadline('model', BigInt(dispatch.atMs)));
                    await deps.store.updatePendingFee(tx, tenantId, holdId, {
                      actionId: dispatch.actionId, kind: 'model', deadlineMs,
                    }, new Date(deadlineMs));
                  }
                  const updated = await deps.store.markHoldExpiredIfStillHeld(tx, tenantId, holdId, now);
                  if (updated) {
                    releasedSum += updated.estimatedPoints;
                    expiredCount += 1;
                  }
                }
                // 若目标 Hold 均已被并发结算/释放，跳过版本更新与 Redis 刷新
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

          return { skipped: false, scannedTenants: byTenant.size, expiredCount, failedTenants };
        } finally {
          await handle.release().catch((err) => {
            deps.logger.warn({ err, traceId }, '超时 Hold 回收任务释放系统锁异常');
          });
        }
      },
    },

    bucketExpirySweepJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const traceId = opts.traceId ?? IdFactory.trace();
        const handle = await deps.lock.acquire({
          target: { scope: 'system', resource: 'credit:job:bucket_expiry' },
          ttlMs: 60_000,
          waitTimeoutMs: 0,
          traceId,
        });
        if (!handle) {
          return { skipped: true, scannedTenants: 0, expiredPointsTotal: 0, failedTenants: 0 };
        }

        try {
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

          return { skipped: false, scannedTenants: tenantIds.length, expiredPointsTotal, failedTenants };
        } finally {
          await handle.release().catch((err) => {
            deps.logger.warn({ err, traceId }, '过期积分桶核销任务释放系统锁异常');
          });
        }
      },
    },

    reconciliationJob: {
      async runOnce(opts: CreditJobRunOptions = {}) {
        const traceId = opts.traceId ?? IdFactory.trace();
        const handle = await deps.lock.acquire({
          target: { scope: 'system', resource: 'credit:job:reconciliation' },
          ttlMs: 60_000,
          waitTimeoutMs: 0,
          traceId,
        });
        if (!handle) {
          return { skipped: true, scannedTenants: 0, driftCount: 0, anomalyCount: 0, failedTenants: 0 };
        }

        try {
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

          return { skipped: false, scannedTenants: tenantIds.length, driftCount, anomalyCount, failedTenants };
        } finally {
          await handle.release().catch((err) => {
            deps.logger.warn({ err, traceId }, '积分账户对账任务释放系统锁异常');
          });
        }
      },
    },
  };
}
