import { createHash } from 'node:crypto';
import { computeSignedNetAvailable, type CreditBucketForPlan, type CreditGatePort } from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import { IdFactory, type Logger, type TenantContext, type TenantId, type TraceId } from '@lingshu/shared';
import type { CreditStorePort } from './credit.store.js';
import type {
  CreditAccountEntity,
  CreditEventHooks,
  CreditExpireClock,
  CreditRuntimeConfig,
  CreditTxHandle,
} from './domain/credit.types.js';

export interface CreditServiceDeps {
  readonly store: CreditStorePort;
  readonly gate: CreditGatePort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly hooks?: CreditEventHooks;
  readonly config: CreditRuntimeConfig;
}

export function creditFingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * 积分中心内部共享基础设施编排：
 * - lazyExpireBuckets：先获取账户 FOR UPDATE 行锁，再查并核销到期桶（防 READ COMMITTED 并发竞态）
 * - backfillRedisIfMissing：冷启动双检锁 + seedIfAbsent 回填
 * - syncRedisSafe / notifyLowBalanceSafe：提交后容错同步与低余额预警
 */
export function createCreditHelpers(deps: CreditServiceDeps) {
  const ttlSeconds = deps.config.redisAvailTtlSeconds;

  async function lazyExpireBuckets(
    tx: CreditTxHandle,
    tenantId: TenantId,
    now: CreditExpireClock,
    checkpoint?: () => Promise<void>,
  ): Promise<{ account: CreditAccountEntity; expiredPoints: number; expiredCount: number }> {
    // 严格先锁 credit_accounts 行，再查询到期桶，杜绝并发扣减/核销导致的旧快照扣穿或唯一键冲突
    const account = await deps.store.ensureAndLockAccount(tx, tenantId);
    const expiredBuckets = await deps.store.findExpiredActiveBuckets(tx, tenantId, now);
    if (expiredBuckets.length === 0) {
      return { account, expiredPoints: 0, expiredCount: 0 };
    }

    // 等待行锁和读取候选桶期间可能失权，此时让租户事务回滚。
    await checkpoint?.();
    let runningBalance = account.totalRemainingPoints;
    let expiredPoints = 0;

    for (const bucket of expiredBuckets) {
      await deps.store.markBucketExpired(tx, tenantId, bucket.id);
      if (bucket.remainingPoints <= 0) continue;

      runningBalance -= bucket.remainingPoints;
      expiredPoints += bucket.remainingPoints;
      const ledgerId = IdFactory.ledger();
      await deps.store.insertLedger(tx, {
        id: ledgerId,
        tenantId,
        idempotencyKey: `sys:expire:${bucket.id}`,
        requestFingerprint: creditFingerprint({ bucketId: bucket.id, points: bucket.remainingPoints }),
        entryType: 'EXPIRE',
        meterKey: 'credit.bucket_expire',
        deltaPoints: -bucket.remainingPoints,
        overdraftDelta: 0,
        balanceAfterPoints: runningBalance,
        overdraftAfterPoints: account.overdraftPoints,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: bucket.sourceDomain,
        sourceType: bucket.sourceType,
        sourceRefId: bucket.sourceRefId,
        meta: { bucketId: bucket.id, expiredAt: bucket.expiresAt?.toISOString() },
      });
      await deps.store.insertAllocations(tx, [
        {
          id: IdFactory.ledgerAllocation(),
          tenantId,
          ledgerId,
          bucketId: bucket.id,
          deltaPoints: -bucket.remainingPoints,
          unitValueMicros: bucket.unitValueMicros,
          revenueCnyMicros: 0,
        },
      ]);
    }

    if (expiredPoints > 0) {
      const updated = await deps.store.updateAccountSnapshot(tx, tenantId, {
        totalRemainingPoints: runningBalance,
        heldPoints: account.heldPoints,
        overdraftPoints: account.overdraftPoints,
        incrementVersion: true,
      });
      return { account: updated, expiredPoints, expiredCount: expiredBuckets.length };
    }
    return { account, expiredPoints: 0, expiredCount: expiredBuckets.length };
  }

  async function backfillRedisIfMissing(ctx: TenantContext): Promise<void> {
    await deps.lock.withLock(
      {
        autoRenew: true,
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'credit:backfill' },
        ttlMs: 5_000,
        waitTimeoutMs: 3_000,
        traceId: ctx.traceId,
      },
      async (lease) => {
        await lease.checkpoint('remote');
        if ((await deps.gate.getSnapshot(ctx.tenantId)) !== null) return;
        await lease.checkpoint('remote');
        const { signedNet, version } = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
          await lease.checkpoint('remote');
          const acc = await deps.store.findAccount(tx, ctx.tenantId);
          if (!acc) return { signedNet: 0, version: 0 };
          await lease.checkpoint('remote');
          const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
          return {
            signedNet: computeSignedNetAvailable({
              activeBuckets,
              heldPoints: acc.heldPoints,
              overdraftPoints: acc.overdraftPoints,
              now: new Date(),
            }),
            version: acc.version,
          };
        });
        await lease.checkpoint('remote');
        await deps.gate.seedIfAbsent(ctx.tenantId, signedNet, version, ttlSeconds, lease.token);
      },
    );
  }

  async function syncRedisSafe(
    tenantId: TenantId,
    payload: { signedNet: number; version: number } | null,
    opName: string,
    traceId?: TraceId,
  ): Promise<void> {
    if (!payload) return;
    try {
      await deps.gate.syncAvailable(tenantId, payload.signedNet, payload.version, ttlSeconds);
    } catch (err) {
      deps.logger.warn({ err, traceId, tenantId, opName }, '积分账本提交后刷新 Redis 失败（将由对账任务自愈）');
    }
  }

  async function notifyLowBalanceSafe(params: {
    readonly tenantId: TenantId;
    readonly signedNetAvailable: number;
    readonly overdraftPoints: number;
    readonly reason: 'COMMIT_HOLD' | 'CONSUME_DIRECT' | 'BUCKET_EXPIRE';
  }): Promise<void> {
    if (!deps.hooks?.onLowBalance) return;
    if (params.signedNetAvailable > deps.config.lowBalanceThresholdPoints && params.overdraftPoints === 0) return;
    try {
      await deps.hooks.onLowBalance({
        ...params,
        thresholdPoints: deps.config.lowBalanceThresholdPoints,
      });
    } catch (err) {
      deps.logger.warn({ err, tenantId: params.tenantId, reason: params.reason }, '低余额预警钩子执行异常（已隔离）');
    }
  }

  return {
    ttlSeconds,
    lazyExpireBuckets,
    backfillRedisIfMissing,
    syncRedisSafe,
    notifyLowBalanceSafe,
    signedNetAfterMicrosecondExpire,
  };
}

/** 微秒核销后只按仍为 ACTIVE 的桶汇总，不再用墙钟或毫秒 Date 过滤。 */
export function signedNetAfterMicrosecondExpire(
  activeBuckets: readonly Pick<CreditBucketForPlan, 'status' | 'remainingPoints'>[],
  account: { readonly heldPoints: number; readonly overdraftPoints: number },
): number {
  const usableBucketSum = activeBuckets
    .filter((b) => b.status === 'ACTIVE' && b.remainingPoints > 0)
    .reduce((acc, b) => acc + b.remainingPoints, 0);
  return usableBucketSum - account.heldPoints - account.overdraftPoints;
}

export type CreditHelpers = ReturnType<typeof createCreditHelpers>;
