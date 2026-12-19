import { acquireBatchWalkLock, checkpointBatchWalkLock, type DistributedLockPort, type LockHandle } from '@lingshu/redis';
import {
  bucketCursorAdvanced,
  clampBatchSize,
  CursorStalledError,
  IdFactory,
  LostLockError,
  pgTimestamptzFromScopeDate,
  skippedCoverage,
  unfinishedAfterThrow,
  walkFrozenBatches,
  type BatchCoverageStats,
  type Logger,
  type PgTimestamptz,
  type TenantId,
  type TraceId,
  type WalkProgress,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../credit/credit-query.port.js';
import type { CreditService } from '../credit/credit.service.js';
import { addDays, runAllAfterCommits } from './domain/subscription.types.js';
import type { SubscriptionStore } from './subscription.store.js';
import {
  carryOverOneTenant,
  carryoverSourceFilter,
  type CarryoverWindow,
} from './subscription-carryover-tenant.js';

const CARRYOVER_SCAN_WINDOW_DAYS = 35;

export type CarryoverJobScope = { readonly now: Date; readonly tenantIds: readonly TenantId[] };

type BucketCursor = { readonly expiresAt: PgTimestamptz; readonly id: string };

export interface CarryoverJobResult extends BatchCoverageStats {
  readonly scannedTenants: number;
  readonly grantedCount: number;
  readonly skippedCount: number;
  readonly failedCount: number;
}

interface CarryoverDeps {
  readonly subStore: SubscriptionStore;
  readonly creditService: CreditService;
  readonly creditQueryPort: CreditQueryPort;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}

interface CarryoverBiz {
  grantedCount: number;
  skippedCount: number;
  failedCount: number;
  scannedTenants: number;
  lostAfterCurrent: boolean;
}

function jobWindow(scope: CarryoverJobScope) {
  if (!Array.isArray(scope?.tenantIds) || !scope.tenantIds.length || !Number.isFinite(scope.now?.getTime())) {
    throw new Error('指定订阅任务时间时必须提供有效时间与租户范围');
  }
  return { now: scope.now, tenantIds: [...new Set(scope.tenantIds)] };
}

function skippedCarryover(): CarryoverJobResult {
  return { ...skippedCoverage(), scannedTenants: 0, grantedCount: 0, skippedCount: 0, failedCount: 0 };
}

function mergeCarryoverStats(
  walk: BatchCoverageStats,
  biz: CarryoverBiz,
  unfinishedAfterLockLoss: number,
): CarryoverJobResult {
  const lostLock = walk.lostLock || biz.lostAfterCurrent;
  const unfinished = biz.lostAfterCurrent ? unfinishedAfterLockLoss : walk.unfinished;
  return {
    ...walk,
    scanned: walk.scanned,
    failed: biz.failedCount,
    failedCount: biz.failedCount,
    grantedCount: biz.grantedCount,
    skippedCount: biz.skippedCount,
    scannedTenants: biz.scannedTenants,
    lostLock,
    unfinished,
    completed: !walk.skipped && !lostLock && !walk.stalled && unfinished === 0,
  };
}

export function createCreditCarryoverJob(deps: CarryoverDeps) {
  async function holdLock(lock: LockHandle, traceId: TraceId): Promise<boolean> {
    try {
      await checkpointBatchWalkLock(lock);
      return true;
    } catch (err) {
      deps.logger.warn({ err, traceId }, '结转业务锁续期异常，按失锁停止');
      return false;
    }
  }

  async function resolveCarryoverWindow(scope?: CarryoverJobScope): Promise<CarryoverWindow> {
    if (scope === undefined) {
      const businessNow = new Date();
      const freezeAt = await deps.creditQueryPort.readPlatformNowText();
      const expiredAfter = await deps.creditQueryPort.readCarryoverWindowStart(freezeAt);
      return { freezeAt, expiredAfter, expireNow: freezeAt, businessNow, tenantIds: undefined };
    }
    const { now, tenantIds } = jobWindow(scope);
    return {
      freezeAt: pgTimestamptzFromScopeDate(now),
      expiredAfter: pgTimestamptzFromScopeDate(addDays(now, -CARRYOVER_SCAN_WINDOW_DAYS)),
      expireNow: now,
      businessNow: now,
      tenantIds,
    };
  }

  async function syncCarryoverRedis(
    afterCommits: ReadonlyArray<() => Promise<void>>,
    traceId: TraceId,
    tenantId: TenantId,
  ): Promise<void> {
    try {
      await runAllAfterCommits(afterCommits);
    } catch (err) {
      deps.logger.warn({ err, traceId, tenantId }, '月赠结转提交后同步 Redis 失败，等待对账纠偏');
    }
  }

  async function processCarryoverBucket(input: {
    readonly bucket: { readonly tenantId: TenantId };
    readonly window: CarryoverWindow;
    readonly traceId: TraceId;
    readonly handle: LockHandle;
    readonly batchSize: number;
    readonly handledTenants: Set<TenantId>;
    readonly biz: CarryoverBiz;
  }): Promise<'success' | 'failed' | 'skipped'> {
    if (input.handledTenants.has(input.bucket.tenantId)) return 'skipped';
    input.handledTenants.add(input.bucket.tenantId);
    input.biz.scannedTenants += 1;
    try {
      const tenantRes = await carryOverOneTenant({
        tenantId: input.bucket.tenantId,
        window: input.window,
        traceId: input.traceId,
        handle: input.handle,
        batchSize: input.batchSize,
        subStore: deps.subStore,
        creditService: deps.creditService,
        creditQueryPort: deps.creditQueryPort,
        holdLock,
      });
      input.biz.grantedCount += tenantRes.grantedCount;
      input.biz.skippedCount += tenantRes.skippedCount;
      await syncCarryoverRedis(tenantRes.afterCommits, input.traceId, input.bucket.tenantId);
      if (!(await holdLock(input.handle, input.traceId))) input.biz.lostAfterCurrent = true;
      return tenantRes.grantedCount > 0 ? 'success' : 'skipped';
    } catch (err) {
      if (err instanceof LostLockError || err instanceof CursorStalledError) throw err;
      input.biz.failedCount += 1;
      deps.logger.warn(
        { err, traceId: input.traceId, tenantId: input.bucket.tenantId },
        '月赠积分结转守护任务单租户处理失败，已隔离跳过',
      );
      return 'failed';
    }
  }

  async function walkCarryover(
    window: CarryoverWindow,
    handle: LockHandle,
    batchSize: number,
    progress: WalkProgress<BucketCursor>,
    traceId: TraceId,
    biz: CarryoverBiz,
    handledTenants: Set<TenantId>,
  ): Promise<CarryoverJobResult> {
    const stats = await walkFrozenBatches({
      batchSize,
      progress,
      fetchBatch: (cursor, limit) =>
        deps.creditQueryPort.listExpiredBucketsBySourcePlatform({
          ...carryoverSourceFilter(window, cursor, limit),
          limit,
        }),
      cursorOf: (bucket) => ({ expiresAt: bucket.expiresAtText, id: bucket.id }),
      isCursorAdvanced: bucketCursorAdvanced,
      countRemaining: (cursor) =>
        deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform(carryoverSourceFilter(window, cursor)),
      beforeItem: async () => holdLock(handle, traceId),
      processItem: (bucket) =>
        processCarryoverBucket({
          bucket,
          window,
          traceId,
          handle,
          batchSize,
          handledTenants,
          biz,
        }),
    });
    const unfinishedAfterLockLoss = biz.lostAfterCurrent
      ? await deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform(
          carryoverSourceFilter(window, progress.after),
        )
      : stats.unfinished;
    return mergeCarryoverStats(stats, biz, unfinishedAfterLockLoss);
  }

  async function runCreditCarryoverJob(scope?: CarryoverJobScope, batchSizeRaw?: number): Promise<CarryoverJobResult> {
    const traceId = IdFactory.trace();
    const handle = await acquireBatchWalkLock(deps.lock, 'subscription:job:credit_carryover', traceId);
    if (!handle) return skippedCarryover();

    const batchSize = clampBatchSize(batchSizeRaw, 500);
    const progress: WalkProgress<BucketCursor> = { scanned: 0, success: 0, failed: 0, after: null };
    const biz: CarryoverBiz = {
      grantedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      scannedTenants: 0,
      lostAfterCurrent: false,
    };
    let window: CarryoverWindow | null = null;

    try {
      window = await resolveCarryoverWindow(scope);
      return await walkCarryover(window, handle, batchSize, progress, traceId, biz, new Set<TenantId>());
    } catch (err) {
      const lostLock = err instanceof LostLockError;
      const stalled = err instanceof CursorStalledError;
      deps.logger.warn({ err, traceId, lostLock, stalled }, '月赠结转遍历中断，返回未完成统计');
      const stats = window
        ? await unfinishedAfterThrow(
            (cursor) => deps.creditQueryPort.countExpiredBucketsBySourceAfterPlatform(carryoverSourceFilter(window!, cursor)),
            progress,
          )
        : { ...skippedCoverage(), skipped: false, unfinished: 1, completed: false };
      return mergeCarryoverStats(
        { ...stats, lostLock: lostLock || stats.lostLock, stalled: stalled || stats.stalled, completed: false },
        { ...biz, lostAfterCurrent: lostLock },
        stats.unfinished,
      );
    } finally {
      await handle.release();
    }
  }

  return { runCreditCarryoverJob, resolveCarryoverWindow };
}
