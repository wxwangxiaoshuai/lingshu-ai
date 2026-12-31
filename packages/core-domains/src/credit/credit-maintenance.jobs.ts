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
import { createCreditReconciliationJob, type CreditReconciliationResult } from './credit-reconciliation.job.js';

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
    runOnce(opts?: CreditJobRunOptions): Promise<CreditReconciliationResult>;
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
  async function settlePendingFees(opts: CreditJobRunOptions, now: Date, traceId: TraceId, handle: import('@lingshu/redis').LeaseGuard) {
    const holds = await deps.store.withAdminTx(tx =>
      deps.store.listPendingFeeEvidencePlatform(tx, opts.batchSize ?? 200, opts.tenantId));
    for (const hold of holds) {
      await handle.checkpoint('remote');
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
          maxDurationMs: 900_000,
          autoRenew: true,
          waitTimeoutMs: 0,
          traceId,
        });
        if (!handle) {
          return { skipped: true, scannedTenants: 0, expiredCount: 0, failedTenants: 0 };
        }

        try {
          // 899 HIGH-4：统一使用 PG clock_timestamp() 作为 pendingFee 权威时钟源，避免多节点时钟偏移提前免单
          const now = await deps.store.withAdminTx((tx) => deps.store.pendingFeeClock(tx));
          await settlePendingFees(opts, now, traceId, handle);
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
            await handle.checkpoint('remote');
            try {
              const txRes = await deps.store.withTenantTx(tenantId, async (tx) => {
                const acc = await deps.store.ensureAndLockAccount(tx, tenantId);
                await handle.checkpoint('remote');
                let releasedSum = 0;
                let txExpiredCount = 0;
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
                    txExpiredCount += 1;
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
                return { txExpiredCount, signedNet, version: updatedAcc.version };
              });

              if (txRes) {
                expiredCount += txRes.txExpiredCount;
                await deps.gate.syncAvailable(
                  tenantId,
                  txRes.signedNet,
                  txRes.version,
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
          maxDurationMs: 900_000,
          autoRenew: true,
          waitTimeoutMs: 0,
          traceId,
        });
        if (!handle) {
          return { skipped: true, scannedTenants: 0, expiredPointsTotal: 0, failedTenants: 0 };
        }

        try {
          const batchSize = opts.batchSize ?? 200;
          const MAX_PAGES = 20;
          const attemptedTenants = new Set<TenantId>();
          let scannedTenants = 0;
          let expiredPointsTotal = 0;
          let failedTenants = 0;

          if (opts.tenantId) {
            await handle.checkpoint('remote');
            scannedTenants = 1;
            try {
              expiredPointsTotal += await deps.creditService.expireTenantBuckets(opts.tenantId, traceId);
            } catch (err) {
              failedTenants += 1;
              deps.logger.error(
                { err, traceId, tenantId: opts.tenantId, actorId: SYSTEM_CREDIT_ACTOR_ID },
                '过期积分桶核销扫表租户处理失败',
              );
            }
          } else {
            // 899 D-002：有界多页排空并跳过本轮失败毒丸租户，避免月末集中到期 >200 户饥饿
            for (let page = 0; page < MAX_PAGES; page += 1) {
              const rawTenantIds = await deps.store.withAdminTx((tx) =>
                deps.store.findTenantIdsWithExpiredBuckets(tx, new Date(), batchSize + attemptedTenants.size),
              );
              const freshTenantIds = rawTenantIds.filter((id) => !attemptedTenants.has(id)).slice(0, batchSize);
              if (freshTenantIds.length === 0) break;

              for (const tenantId of freshTenantIds) {
                attemptedTenants.add(tenantId);
                scannedTenants += 1;
                await handle.checkpoint('remote');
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
              if (freshTenantIds.length < batchSize) break;
            }
          }

          return { skipped: false, scannedTenants, expiredPointsTotal, failedTenants };
        } finally {
          await handle.release().catch((err) => {
            deps.logger.warn({ err, traceId }, '过期积分桶核销任务释放系统锁异常');
          });
        }
      },
    },

    reconciliationJob: createCreditReconciliationJob({
      store: deps.store,
      creditService: deps.creditService,
      lock: deps.lock,
      logger: deps.logger,
    }),
  };
}
