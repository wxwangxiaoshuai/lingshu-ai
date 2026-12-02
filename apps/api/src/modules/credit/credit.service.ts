import { createHash } from 'node:crypto';
import {
  computeSignedNetAvailable,
  DEFAULT_COMPENSATION_TTL_DAYS,
  DEFAULT_OVERDRAFT_LIMIT_POINTS,
  planBucketDeductions,
  planConsumptionRefund,
  planSourceRevoke,
  verifyAccountInvariants,
  type CreditGatePort,
} from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import {
  AppError,
  assertPermission,
  IdFactory,
  type BucketId,
  type CreditAccountStatus,
  type CreditBucketCategory,
  type LedgerId,
  type Logger,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { CreditStorePort, InsertAllocationRecord } from './credit.store.js';
import type {
  AdjustCreditsInput,
  AdjustCreditsResult,
  CommitHoldInput,
  CommitHoldResult,
  ConsumeDirectInput,
  ConsumeDirectResult,
  CreditAccountEntity,
  CreditEventHooks,
  CreditRuntimeConfig,
  CreditTxHandle,
  GrantCreditsInput,
  GrantCreditsResult,
  HoldCreditsInput,
  HoldCreditsResult,
  ReconcileAccountResult,
  RefundConsumptionInput,
  RefundConsumptionResult,
  ReleaseHoldInput,
  ReleaseHoldResult,
  RevokeBySourceInput,
  RevokeBySourceResult,
} from './domain/credit.types.js';

function fingerprint(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export interface CreditServiceDeps {
  readonly store: CreditStorePort;
  readonly gate: CreditGatePort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly hooks?: CreditEventHooks;
  readonly config: CreditRuntimeConfig;
}

export type CreditService = ReturnType<typeof createCreditService>;

/**
 * 独立积分中心核心用例服务（显式工厂注入）：
 * 协调 PG 五表复式账本行锁事务与 Redis Lua { avail, ver } 版本守卫热闸门
 */
export function createCreditService(deps: CreditServiceDeps) {
  const ttlSeconds = deps.config.redisAvailTtlSeconds;

  /** 在账户 FOR UPDATE 锁内顺手懒核销已到期的 ACTIVE 桶（与扫表共用 sys:expire:{bucketId} 幂等键） */
  async function lazyExpireBuckets(
    tx: CreditTxHandle,
    tenantId: TenantId,
    now: Date,
  ): Promise<{ account: CreditAccountEntity; expiredPoints: number; expiredCount: number }> {
    const expiredBuckets = await deps.store.findExpiredActiveBuckets(tx, tenantId, now);
    const account = await deps.store.ensureAndLockAccount(tx, tenantId);
    if (expiredBuckets.length === 0) {
      return { account, expiredPoints: 0, expiredCount: 0 };
    }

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
        requestFingerprint: fingerprint({ bucketId: bucket.id, points: bucket.remainingPoints }),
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

  /** 冷启动双检锁回填：通过 seedIfAbsent（EXISTS == 0）写入带符号净可用额与版本号 */
  async function backfillRedisIfMissing(ctx: TenantContext): Promise<void> {
    await deps.lock.withLock(
      {
        target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'credit:backfill' },
        ttlMs: 5_000,
        waitTimeoutMs: 3_000,
        traceId: ctx.traceId,
      },
      async () => {
        if ((await deps.gate.getSnapshot(ctx.tenantId)) !== null) return;
        const { signedNet, version } = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
          const acc = await deps.store.findAccount(tx, ctx.tenantId);
          if (!acc) return { signedNet: 0, version: 0 };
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
        await deps.gate.seedIfAbsent(ctx.tenantId, signedNet, version, ttlSeconds);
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

  /** 统一入账内部编排（先还透支债 + 余量建桶），供 grantCredits(GRANT) 与正向 adjustCredits(ADJUST) 复用 */
  async function applyCreditInflowInTx(
    tx: CreditTxHandle,
    params: {
      readonly tenantId: TenantId;
      readonly points: number;
      readonly inflowEntryType: 'GRANT' | 'ADJUST';
      readonly inflowKeySuffix: 'grant' | 'adjust';
      readonly idempotencyKey: string;
      readonly reqFp: string;
      readonly bucketCategory: CreditBucketCategory;
      readonly priority: number;
      readonly expiresAt: Date | null;
      readonly refundable: boolean;
      readonly unitValueMicros: number;
      readonly sourceDomain: string;
      readonly sourceType: string;
      readonly sourceRefId: string;
      readonly storeId: StoreId | null;
      readonly actorId: UserId;
      readonly meta: Record<string, unknown>;
    },
  ) {
    await deps.store.ensureAndLockAccount(tx, params.tenantId);
    const repayKey = `${params.idempotencyKey}:repay`;
    const inflowKey = `${params.idempotencyKey}:${params.inflowKeySuffix}`;
    const checkKeys =
      params.inflowKeySuffix === 'adjust'
        ? [params.idempotencyKey, repayKey, inflowKey]
        : [repayKey, inflowKey];

    const existing = await deps.store.findLedgersByIdempotencyKeys(tx, params.tenantId, checkKeys);
    if (existing.length > 0) {
      if (existing.some((e) => e.requestFingerprint !== params.reqFp)) {
        throw AppError.conflict('幂等键已存在且入账参数不一致', 'BILLING_IDEMPOTENCY_CONFLICT');
      }
      const repayRow = existing.find((e) => e.idempotencyKey === repayKey);
      const inflowRow = existing.find((e) => e.idempotencyKey === inflowKey);
      const lastRow = inflowRow ?? repayRow ?? existing[0]!;
      return {
        repaidOverdraftPoints: repayRow?.deltaPoints ?? 0,
        grantedBucketPoints: inflowRow?.deltaPoints ?? 0,
        bucketId: (inflowRow?.meta?.bucketId as BucketId | undefined) ?? undefined,
        repayLedgerId: repayRow?.id,
        inflowLedgerId: inflowRow?.id,
        balanceAfterPoints: lastRow.balanceAfterPoints,
        overdraftAfterPoints: lastRow.overdraftAfterPoints,
        replayed: true,
        syncPayload: null as { signedNet: number; version: number } | null,
      };
    }

    const now = new Date();
    const { account: locked } = await lazyExpireBuckets(tx, params.tenantId, now);

    const repayPoints = Math.min(params.points, locked.overdraftPoints);
    const nextOverdraft = locked.overdraftPoints - repayPoints;
    let nextBalance = locked.totalRemainingPoints;
    let repayLedgerId: LedgerId | undefined;

    if (repayPoints > 0) {
      repayLedgerId = IdFactory.ledger();
      await deps.store.insertLedger(tx, {
        id: repayLedgerId,
        tenantId: params.tenantId,
        idempotencyKey: repayKey,
        requestFingerprint: params.reqFp,
        entryType: 'OVERDRAFT_REPAY',
        meterKey: 'credit.overdraft_repay',
        deltaPoints: repayPoints,
        overdraftDelta: -repayPoints,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: params.meta,
      });
    }

    const netBucketPoints = params.points - repayPoints;
    let bucketId: BucketId | undefined;
    let inflowLedgerId: LedgerId | undefined;

    if (netBucketPoints > 0) {
      bucketId = IdFactory.bucket();
      inflowLedgerId = IdFactory.ledger();
      nextBalance += netBucketPoints;

      await deps.store.insertBucket(tx, {
        id: bucketId,
        tenantId: params.tenantId,
        bucketCategory: params.bucketCategory,
        priority: params.priority,
        totalPoints: netBucketPoints,
        remainingPoints: netBucketPoints,
        status: 'ACTIVE',
        expiresAt: params.expiresAt,
        refundable: params.refundable,
        unitValueMicros: params.unitValueMicros,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: params.meta,
      });

      await deps.store.insertLedger(tx, {
        id: inflowLedgerId,
        tenantId: params.tenantId,
        idempotencyKey: inflowKey,
        requestFingerprint: params.reqFp,
        entryType: params.inflowEntryType,
        meterKey: params.inflowEntryType === 'ADJUST' ? 'credit.admin_adjust' : `credit.grant.${params.sourceDomain}`,
        deltaPoints: netBucketPoints,
        overdraftDelta: 0,
        balanceAfterPoints: nextBalance,
        overdraftAfterPoints: nextOverdraft,
        costCnyMicros: 0,
        revenueCnyMicros: 0,
        sourceDomain: params.sourceDomain,
        sourceType: params.sourceType,
        sourceRefId: params.sourceRefId,
        storeId: params.storeId,
        actorId: params.actorId,
        meta: { ...params.meta, bucketId, repaidOverdraftPoints: repayPoints },
      });

      await deps.store.insertAllocations(tx, [
        {
          id: IdFactory.ledgerAllocation(),
          tenantId: params.tenantId,
          ledgerId: inflowLedgerId,
          bucketId,
          deltaPoints: netBucketPoints,
          unitValueMicros: params.unitValueMicros,
          revenueCnyMicros: 0,
        },
      ]);
    }

    const updatedAccount = await deps.store.updateAccountSnapshot(tx, params.tenantId, {
      totalRemainingPoints: nextBalance,
      heldPoints: locked.heldPoints,
      overdraftPoints: nextOverdraft,
      incrementVersion: true,
    });
    const activeBuckets = await deps.store.listActiveBuckets(tx, params.tenantId);
    const signedNet = computeSignedNetAvailable({
      activeBuckets,
      heldPoints: updatedAccount.heldPoints,
      overdraftPoints: updatedAccount.overdraftPoints,
      now,
    });

    return {
      repaidOverdraftPoints: repayPoints,
      grantedBucketPoints: netBucketPoints,
      bucketId,
      repayLedgerId,
      inflowLedgerId,
      balanceAfterPoints: nextBalance,
      overdraftAfterPoints: nextOverdraft,
      replayed: false,
      syncPayload: { signedNet, version: updatedAccount.version },
    };
  }

  return {
    /** FR-02：属性驱动发放积分（自动先还透支债 + 支持可选外部 tx + afterCommit） */
    async grantCredits(ctx: TenantContext, input: GrantCreditsInput): Promise<GrantCreditsResult> {
      if (!Number.isInteger(input.points) || input.points <= 0) {
        throw AppError.validation({ points: ['发放积分点数必须为正整数'] });
      }
      if (!Number.isInteger(input.priority) || input.priority < 1) {
        throw AppError.validation({ priority: ['扣减优先级必须为正整数'] });
      }
      if (!Number.isInteger(input.unitValueMicros) || input.unitValueMicros < 0) {
        throw AppError.validation({ unitValueMicros: ['单点折算微元必须为非负整数'] });
      }

      const reqFp = fingerprint({
        points: input.points,
        bucketCategory: input.bucketCategory,
        priority: input.priority,
        expiresAt: input.expiresAt?.toISOString() ?? null,
        refundable: input.refundable ?? true,
        unitValueMicros: input.unitValueMicros,
        sourceDomain: input.sourceDomain,
        sourceType: input.sourceType,
        sourceRefId: input.sourceRefId,
      });

      const runInTx = (tx: CreditTxHandle) =>
        applyCreditInflowInTx(tx, {
          tenantId: ctx.tenantId,
          points: input.points,
          inflowEntryType: 'GRANT',
          inflowKeySuffix: 'grant',
          idempotencyKey: input.idempotencyKey,
          reqFp,
          bucketCategory: input.bucketCategory,
          priority: input.priority,
          expiresAt: input.expiresAt ?? null,
          refundable: input.refundable ?? true,
          unitValueMicros: input.unitValueMicros,
          sourceDomain: input.sourceDomain,
          sourceType: input.sourceType,
          sourceRefId: input.sourceRefId,
          storeId: input.storeId ?? ctx.storeId ?? null,
          actorId: input.actorId ?? ctx.userId,
          meta: input.meta ?? {},
        });

      const txOut = input.tx
        ? await runInTx(input.tx)
        : await deps.store.withTenantTx(ctx.tenantId, runInTx);

      const afterCommit = async () => {
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'grantCredits', ctx.traceId);
      };

      if (!input.tx && !txOut.replayed) {
        await afterCommit();
      }

      deps.logger.info(
        {
          traceId: ctx.traceId,
          tenantId: ctx.tenantId,
          points: input.points,
          repaidOverdraftPoints: txOut.repaidOverdraftPoints,
          grantedBucketPoints: txOut.grantedBucketPoints,
          replayed: txOut.replayed,
        },
        '积分发放完成',
      );

      return {
        repaidOverdraftPoints: txOut.repaidOverdraftPoints,
        grantedBucketPoints: txOut.grantedBucketPoints,
        bucketId: txOut.bucketId,
        repayLedgerId: txOut.repayLedgerId,
        grantLedgerId: txOut.inflowLedgerId,
        balanceAfterPoints: txOut.balanceAfterPoints,
        overdraftAfterPoints: txOut.overdraftAfterPoints,
        replayed: txOut.replayed,
        afterCommit,
      };
    },

    /** FR-03：高并发双层防穿仓预冻结（Redis Lua { avail, ver } + 冷启动 seedIfAbsent + PG 持久化） */
    async holdCredits(ctx: TenantContext, input: HoldCreditsInput): Promise<HoldCreditsResult> {
      if (!Number.isInteger(input.estimatedPoints) || input.estimatedPoints <= 0) {
        throw AppError.validation({ estimatedPoints: ['预冻结点数必须为正整数'] });
      }
      if (input.estimatedPoints > deps.config.maxSingleHoldPoints) {
        throw AppError.of({
          code: 'CREDIT_HOLD_LIMIT_EXCEEDED',
          httpStatus: 429,
          message: `单次预冻结超过上限（${deps.config.maxSingleHoldPoints} 点）`,
        });
      }

      const overdraftLimit = input.allowOverdraft
        ? (input.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS)
        : 0;
      const minAllowedBalance = -overdraftLimit;
      const reqFp = fingerprint({
        estimatedPoints: input.estimatedPoints,
        meterKey: input.meterKey,
        allowOverdraft: Boolean(input.allowOverdraft),
        overdraftLimit,
      });

      let gateRes = await deps.gate.tryHold({
        tenantId: ctx.tenantId,
        estimatedPoints: input.estimatedPoints,
        minAllowedBalance,
        ttlSeconds,
      });
      if (gateRes.status === 'CACHE_MISS') {
        await backfillRedisIfMissing(ctx);
        gateRes = await deps.gate.tryHold({
          tenantId: ctx.tenantId,
          estimatedPoints: input.estimatedPoints,
          minAllowedBalance,
          ttlSeconds,
        });
      }
      if (gateRes.status !== 'OK') {
        throw AppError.insufficientCredits('算力积分不足，无法启动任务', {
          availablePoints: gateRes.status === 'INSUFFICIENT' ? gateRes.currentAvailable : 0,
          estimatedPoints: input.estimatedPoints,
        });
      }

      const gateVersion = gateRes.gateVersion;
      try {
        const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
          const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);

          const existingHold = await deps.store.findHoldByIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey);
          if (existingHold) {
            if (existingHold.requestFingerprint !== reqFp) {
              throw AppError.conflict('预冻结幂等键冲突', 'BILLING_IDEMPOTENCY_CONFLICT');
            }
            const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
            const curNet = computeSignedNetAvailable({
              activeBuckets,
              heldPoints: account.heldPoints,
              overdraftPoints: account.overdraftPoints,
              now: new Date(),
            });
            return {
              hold: existingHold,
              replayed: true,
              netAfter: curNet,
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

          if ((await deps.store.countActiveHolds(tx, ctx.tenantId)) >= deps.config.maxActiveHoldsPerTenant) {
            throw AppError.of({
              code: 'CREDIT_HOLD_LIMIT_EXCEEDED',
              httpStatus: 429,
              retryable: true,
              message: '当前并发在途任务数已达上限，请稍后重试',
            });
          }

          const now = new Date();
          const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
          const signedNetBefore = computeSignedNetAvailable({
            activeBuckets,
            heldPoints: account.heldPoints,
            overdraftPoints: account.overdraftPoints,
            now,
          });
          if (signedNetBefore - input.estimatedPoints < minAllowedBalance) {
            throw AppError.insufficientCredits('算力积分不足，无法启动任务', {
              availablePoints: signedNetBefore,
              estimatedPoints: input.estimatedPoints,
            });
          }

          const holdTtl = Math.min(Math.max(input.ttlSeconds ?? 900, 30), 86_400);
          const hold = await deps.store.insertHold(tx, {
            id: input.holdId ?? IdFactory.hold(),
            tenantId: ctx.tenantId,
            idempotencyKey: input.idempotencyKey,
            requestFingerprint: reqFp,
            meterKey: input.meterKey,
            estimatedPoints: input.estimatedPoints,
            status: 'HELD',
            allowOverdraft: Boolean(input.allowOverdraft),
            overdraftLimitPoints: overdraftLimit,
            expiresAt: new Date(now.getTime() + holdTtl * 1000),
            storeId: input.storeId ?? ctx.storeId ?? null,
            actorId: input.actorId ?? ctx.userId,
            bizRefId: input.bizRefId ?? null,
            meta: input.meta ?? {},
          });
          const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
            totalRemainingPoints: account.totalRemainingPoints,
            heldPoints: account.heldPoints + input.estimatedPoints,
            overdraftPoints: account.overdraftPoints,
            incrementVersion: true,
          });
          const netAfter = signedNetBefore - input.estimatedPoints;
          return {
            hold,
            replayed: false,
            netAfter,
            syncPayload: { signedNet: netAfter, version: updatedAcc.version },
          };
        });

        if (txOut.replayed) {
          await deps.gate.adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, ttlSeconds);
        } else {
          await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'holdCredits', ctx.traceId);
        }

        return {
          holdId: txOut.hold.id,
          estimatedPoints: txOut.hold.estimatedPoints,
          expiresAt: txOut.hold.expiresAt,
          netAvailableAfterHold: txOut.netAfter,
          replayed: txOut.replayed,
        };
      } catch (err) {
        await deps.gate
          .adjustDeltaIfVersion(ctx.tenantId, input.estimatedPoints, gateVersion, ttlSeconds)
          .catch((compErr) => {
            deps.logger.error({ err: compErr, traceId: ctx.traceId, tenantId: ctx.tenantId }, 'Hold 失败版本守卫回补异常');
          });
        throw err;
      }
    },

    /** FR-03：幂等释放在途预冻结单（允许账户 FROZEN 态放行） */
    async releaseHold(ctx: TenantContext, input: ReleaseHoldInput): Promise<ReleaseHoldResult> {
      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        const account = await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold) {
          throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
        }
        if (hold.status !== 'HELD') {
          return {
            holdId: hold.id,
            releasedPoints: 0,
            status: hold.status,
            replayed: true,
            syncPayload: null as { signedNet: number; version: number } | null,
          };
        }

        const now = new Date();
        await deps.store.markHoldReleased(tx, ctx.tenantId, hold.id, input.reason, now);
        const nextHeld = Math.max(0, account.heldPoints - hold.estimatedPoints);
        const updatedAcc = await deps.store.updateAccountSnapshot(tx, ctx.tenantId, {
          totalRemainingPoints: account.totalRemainingPoints,
          heldPoints: nextHeld,
          overdraftPoints: account.overdraftPoints,
          incrementVersion: true,
        });
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: nextHeld,
          overdraftPoints: account.overdraftPoints,
          now,
        });
        return {
          holdId: hold.id,
          releasedPoints: hold.estimatedPoints,
          status: 'RELEASED' as const,
          replayed: false,
          syncPayload: { signedNet, version: updatedAcc.version },
        };
      });

      if (!txOut.replayed) {
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'releaseHold', ctx.traceId);
      }
      return {
        holdId: txOut.holdId,
        releasedPoints: txOut.releasedPoints,
        status: txOut.status,
        replayed: txOut.replayed,
      };
    },

    /** FR-04：两阶段跨桶分摊结算（支持实耗超预估入透支 + EXPIRED 迟到结算 Late Commit） */
    async commitHold(ctx: TenantContext, input: CommitHoldInput): Promise<CommitHoldResult> {
      if (!Number.isInteger(input.actualPoints) || input.actualPoints < 0) {
        throw AppError.validation({ actualPoints: ['结算实耗点数必须为非负整数'] });
      }
      if (!Number.isInteger(input.costCnyMicros) || input.costCnyMicros < 0) {
        throw AppError.validation({ costCnyMicros: ['采购成本微元必须为非负整数'] });
      }

      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
        await deps.store.ensureAndLockAccount(tx, ctx.tenantId);
        const hold = await deps.store.findHoldById(tx, ctx.tenantId, input.holdId);
        if (!hold) {
          throw AppError.of({ code: 'CREDIT_HOLD_NOT_FOUND', httpStatus: 404, message: '预冻结记录不存在' });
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

        const now = new Date();
        const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
        const isLateCommit = hold.status === 'EXPIRED';
        const nextHeld = isLateCommit ? locked.heldPoints : Math.max(0, locked.heldPoints - hold.estimatedPoints);
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);

        const plan = planBucketDeductions({
          buckets: activeBuckets,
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

        const nextBalance = locked.totalRemainingPoints - bucketDeductedSum;
        const nextOverdraft = locked.overdraftPoints + plan.overdraftDelta;
        const ledgerId = IdFactory.ledger();

        await deps.store.insertLedger(tx, {
          id: ledgerId,
          tenantId: ctx.tenantId,
          idempotencyKey: `hold:commit:${hold.id}`,
          requestFingerprint: fingerprint({ holdId: hold.id, actualPoints: input.actualPoints }),
          entryType: 'CONSUME',
          meterKey: input.meterKey ?? hold.meterKey,
          deltaPoints: -input.actualPoints,
          overdraftDelta: plan.overdraftDelta,
          balanceAfterPoints: nextBalance,
          overdraftAfterPoints: nextOverdraft,
          costCnyMicros: input.costCnyMicros,
          revenueCnyMicros: plan.totalRevenueCnyMicros,
          holdId: hold.id,
          storeId: hold.storeId,
          actorId: hold.actorId,
          meta: { ...(input.meta ?? {}), lateCommitted: isLateCommit, estimatedPoints: hold.estimatedPoints },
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
        if (allocRows.length > 0) {
          await deps.store.insertAllocations(tx, allocRows);
        }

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
            overdraftDelta: plan.overdraftDelta,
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
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'commitHold', ctx.traceId);
        if (txOut.syncPayload) {
          await notifyLowBalanceSafe({
            tenantId: ctx.tenantId,
            signedNetAvailable: txOut.syncPayload.signedNet,
            overdraftPoints: txOut.nextOverdraft,
            reason: 'COMMIT_HOLD',
          });
        }
      }

      return txOut.result;
    },

    /** FR-04：一步直扣（账户行锁内校验非 FROZEN 与净可用额，跨桶扣减） */
    async consumeDirect(ctx: TenantContext, input: ConsumeDirectInput): Promise<ConsumeDirectResult> {
      if (!Number.isInteger(input.points) || input.points <= 0) {
        throw AppError.validation({ points: ['扣减积分点数必须为正整数'] });
      }
      const reqFp = fingerprint({
        points: input.points,
        meterKey: input.meterKey,
        costCnyMicros: input.costCnyMicros,
      });

      const txOut = await deps.store.withTenantTx(ctx.tenantId, async (tx) => {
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
        const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
        const activeBuckets = await deps.store.listActiveBuckets(tx, ctx.tenantId);
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });
        const overdraftLimit = input.allowOverdraft
          ? (input.overdraftLimitPoints ?? DEFAULT_OVERDRAFT_LIMIT_POINTS)
          : 0;
        if (signedNetBefore - input.points < -overdraftLimit) {
          throw AppError.insufficientCredits('算力积分余额不足，请购买加油包或升级套餐', {
            availablePoints: signedNetBefore,
            requiredPoints: input.points,
          });
        }

        const plan = planBucketDeductions({
          buckets: activeBuckets,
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
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'consumeDirect', ctx.traceId);
        if (txOut.syncPayload) {
          await notifyLowBalanceSafe({
            tenantId: ctx.tenantId,
            signedNetAvailable: txOut.syncPayload.signedNet,
            overdraftPoints: txOut.nextOverdraft,
            reason: 'CONSUME_DIRECT',
          });
        }
      }
      return txOut.result;
    },

    /** FR-05：消费故障精准回冲（原桶优先 + 透支冲减 + 7 天补偿桶） */
    async refundConsumption(ctx: TenantContext, input: RefundConsumptionInput): Promise<RefundConsumptionResult> {
      const reqFp = fingerprint({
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
        const { account: locked } = await lazyExpireBuckets(tx, ctx.tenantId, now);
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
        if (allocRows.length > 0) {
          await deps.store.insertAllocations(tx, allocRows);
        }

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
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'refundConsumption', ctx.traceId);
      }
      return txOut.result;
    },

    /** FR-06：来源批次双模式回收（STRICT_FULL / REVOKE_REMAINING，支持外部 tx + afterCommit） */
    async revokeBySource(ctx: TenantContext, input: RevokeBySourceInput): Promise<RevokeBySourceResult> {
      const reqFp = fingerprint({
        sourceDomain: input.sourceDomain,
        sourceRefId: input.sourceRefId,
        mode: input.mode,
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
        const { account: locked, expiredPoints } = await lazyExpireBuckets(tx, ctx.tenantId, now);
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

        const plan = planSourceRevoke({
          mode: input.mode,
          batchBuckets,
          repaidOverdraftPoints,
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

        // 复评微调：0 点回收且无过期桶核销时跳过刷新 Redis，避免未递增版本覆盖在途预扣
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
        await syncRedisSafe(ctx.tenantId, txOut.syncPayload, 'revokeBySource', ctx.traceId);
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

    /** FR-09：管理端防穿仓人工调账（正向用 ADJUST 流水，负向校验净可用额，写 audit_logs） */
    async adjustCredits(adminCtx: TenantContext, input: AdjustCreditsInput): Promise<AdjustCreditsResult> {
      assertPermission(adminCtx, 'admin.billing.adjust', '仅平台管理员可执行人工积分调账');
      if (!Number.isInteger(input.deltaPoints) || input.deltaPoints === 0) {
        throw AppError.validation({ deltaPoints: ['调账积分点数必须为非零整数'] });
      }

      const reqFp = fingerprint({
        tenantId: input.tenantId,
        deltaPoints: input.deltaPoints,
        reason: input.reason,
      });

      const txOut = await deps.store.withTenantTx(input.tenantId, async (tx) => {
        if (input.deltaPoints > 0) {
          const res = await applyCreditInflowInTx(tx, {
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

        // 负向调账：连查原始键与 :repay/:adjust 派生键防同键正负冲突（复评微调 #2）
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
        const { account: locked } = await lazyExpireBuckets(tx, input.tenantId, now);
        const activeBuckets = await deps.store.listActiveBuckets(tx, input.tenantId);
        const signedNetBefore = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: locked.heldPoints,
          overdraftPoints: locked.overdraftPoints,
          now,
        });
        const deductAbs = Math.abs(input.deltaPoints);
        if (deductAbs > signedNetBefore) {
          throw AppError.of({
            code: 'CREDIT_INSUFFICIENT_BALANCE_FOR_ADJUST',
            httpStatus: 409,
            message: '扣除在途冻结后的净可用积分不足，拒绝负向调账',
          });
        }

        const plan = planBucketDeductions({
          buckets: activeBuckets,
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
          beforeSnapshot: { totalRemainingPoints: locked.totalRemainingPoints },
          afterSnapshot: {
            totalRemainingPoints: nextBalance,
            deltaPoints: input.deltaPoints,
            reason: input.reason,
          },
        });
        return {
          result: {
            ledgerId,
            deltaPoints: input.deltaPoints,
            balanceAfterPoints: nextBalance,
            overdraftAfterPoints: locked.overdraftPoints,
            replayed: false,
          } satisfies AdjustCreditsResult,
          syncPayload: { signedNet: signedNetBefore - deductAbs, version: updatedAcc.version },
        };
      });

      if (!txOut.result.replayed) {
        await syncRedisSafe(input.tenantId, txOut.syncPayload, 'adjustCredits', adminCtx.traceId);
      }
      return txOut.result;
    },

    /** FR-09 / BR-08：管理端切换积分账户状态（ACTIVE / FROZEN）并写审计日志 */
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
          beforeSnapshot: { status: before.status, frozenReason: before.frozenReason },
          afterSnapshot: { status: updated.status, frozenReason: updated.frozenReason, reason: input.reason },
        });
        return updated;
      });
    },

    /** FR-07 / FR-09：单租户会计恒等式校验与 Redis 缓存重建 */
    async reconcileAccount(
      actorCtx: TenantContext | null,
      tenantId: TenantId,
      opts: { readonly writeAudit?: boolean; readonly traceId?: TraceId } = {},
    ): Promise<ReconcileAccountResult> {
      if (actorCtx) {
        assertPermission(actorCtx, 'admin.billing.adjust', '仅平台管理员可手动触发对账与缓存重建');
      }
      const traceId = actorCtx?.traceId ?? opts.traceId ?? IdFactory.trace();
      const redisSnapBefore = await deps.gate.getSnapshot(tenantId);

      const pgRes = await deps.store.withTenantTx(tenantId, async (tx) => {
        const now = new Date();
        const { account, expiredCount } = await lazyExpireBuckets(tx, tenantId, now);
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

        if (opts.writeAudit && actorCtx) {
          await deps.store.appendAuditLog(tx, {
            tenantId,
            actorUserId: actorCtx.userId,
            action: 'credit.account.reconcile',
            targetType: 'credit_account',
            targetId: tenantId,
            traceId,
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
          accountVersion: account.version,
          expiredBucketsCleaned: expiredCount,
          invariantsOk: inv.ok,
          anomalies: inv.anomalies,
          pgSignedNetAvailable,
        };
      });

      const redisBefore = redisSnapBefore?.available ?? null;
      const redisDrift = redisBefore !== null && redisBefore !== pgRes.pgSignedNetAvailable;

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
        ttlSeconds,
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

    /** 供 BucketExpirySweepJob 调用的单租户到期桶核销入口 */
    async expireTenantBuckets(tenantId: TenantId, traceId?: TraceId): Promise<number> {
      const txOut = await deps.store.withTenantTx(tenantId, async (tx) => {
        const now = new Date();
        const { account, expiredPoints } = await lazyExpireBuckets(tx, tenantId, now);
        if (expiredPoints === 0) return null;
        const activeBuckets = await deps.store.listActiveBuckets(tx, tenantId);
        const signedNet = computeSignedNetAvailable({
          activeBuckets,
          heldPoints: account.heldPoints,
          overdraftPoints: account.overdraftPoints,
          now,
        });
        return {
          expiredPoints,
          overdraftPoints: account.overdraftPoints,
          syncPayload: { signedNet, version: account.version },
        };
      });

      if (!txOut) return 0;
      await syncRedisSafe(tenantId, txOut.syncPayload, 'bucketExpirySweep', traceId);
      await notifyLowBalanceSafe({
        tenantId,
        signedNetAvailable: txOut.syncPayload.signedNet,
        overdraftPoints: txOut.overdraftPoints,
        reason: 'BUCKET_EXPIRE',
      });
      return txOut.expiredPoints;
    },
  };
}
