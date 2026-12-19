import { acquireBatchWalkLock, checkpointBatchWalkLock, type DistributedLockPort, type LockHandle } from '@lingshu/redis';
import {
  accountCursorAdvanced,
  clampBatchSize,
  emptyCompleted,
  IdFactory,
  lostLockCoverage,
  LostLockError,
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
import type { CreditService } from './credit.service.js';
import type { CreditStorePort } from './credit.store.js';
import type { AccountCursorRow } from './domain/credit.types.js';

interface CreditReconciliationRunOptions {
  readonly batchSize?: number;
  readonly tenantId?: TenantId;
  readonly traceId?: TraceId;
}

export interface CreditReconciliationResult extends BatchCoverageStats {
  readonly scannedTenants: number;
  readonly driftCount: number;
  readonly anomalyCount: number;
  readonly failedTenants: number;
}

type AccountCursor = { readonly createdAt: PgTimestamptz; readonly tenantId: TenantId };

interface ReconcileDeps {
  readonly store: CreditStorePort;
  readonly creditService: CreditService;
  readonly logger: Logger;
}

interface DriftTally {
  driftCount: number;
  anomalyCount: number;
}

function coverageBase(stats: BatchCoverageStats, extra: DriftTally): CreditReconciliationResult {
  return {
    ...stats,
    scannedTenants: stats.scanned,
    driftCount: extra.driftCount,
    anomalyCount: extra.anomalyCount,
    failedTenants: stats.failed,
  };
}

async function holdLock(deps: ReconcileDeps, lock: LockHandle, traceId: TraceId): Promise<boolean> {
  try {
    await checkpointBatchWalkLock(lock);
      return true;
  } catch (err) {
    deps.logger.warn({ err, traceId }, '对账业务锁续期异常，按失锁停止');
    return false;
  }
}

async function runSpecifiedTenant(
  deps: ReconcileDeps,
  handle: LockHandle,
  tenantId: TenantId,
  traceId: TraceId,
): Promise<CreditReconciliationResult> {
  if (!(await holdLock(deps, handle, traceId))) {
    return coverageBase(lostLockCoverage(), { driftCount: 0, anomalyCount: 0 });
  }
  const account = await deps.store.withTenantTx(tenantId, (tx) => deps.store.findAccount(tx, tenantId));
  if (!account) {
    const held = await holdLock(deps, handle, traceId);
    return coverageBase({ ...emptyCompleted(), completed: held, lostLock: !held }, { driftCount: 0, anomalyCount: 0 });
  }
  try {
    const res = await deps.creditService.reconcileAccount(null, tenantId, {
      writeAudit: false,
      traceId,
      checkpoint: () => checkpointBatchWalkLock(handle),
    });
    const held = await holdLock(deps, handle, traceId);
    return coverageBase(
      {
        skipped: false,
        scanned: 1,
        success: 1,
        failed: 0,
        unfinished: 0,
        completed: held,
        lostLock: !held,
        stalled: false,
      },
      { driftCount: res.redisDrift ? 1 : 0, anomalyCount: res.invariantsOk ? 0 : 1 },
    );
  } catch (err) {
    if (err instanceof LostLockError) return coverageBase(lostLockCoverage(), { driftCount: 0, anomalyCount: 0 });
    deps.logger.error({ err, traceId, tenantId }, '积分账户对账任务租户处理失败');
    return coverageBase({ ...emptyCompleted(), scanned: 1, success: 0, failed: 1 }, { driftCount: 0, anomalyCount: 0 });
  }
}

async function reconcileOneAccount(
  deps: ReconcileDeps,
  handle: LockHandle,
  tenantId: TenantId,
  traceId: TraceId,
  tally: DriftTally,
  lost: { current: boolean },
): Promise<'success' | 'failed' | 'skipped' | 'lostLock'> {
  const exists = await deps.store.withTenantTx(tenantId, (tx) => deps.store.findAccount(tx, tenantId));
  // 运行中删除的账户不得被 reconcileAccount 重新开户
  if (!exists) return (await holdLock(deps, handle, traceId)) ? 'skipped' : 'lostLock';
  try {
    const res = await deps.creditService.reconcileAccount(null, tenantId, {
      writeAudit: false,
      traceId,
      checkpoint: () => checkpointBatchWalkLock(handle),
    });
    if (!res.invariantsOk) tally.anomalyCount += 1;
    if (res.redisDrift) tally.driftCount += 1;
    if (!(await holdLock(deps, handle, traceId))) lost.current = true;
    return 'success';
  } catch (err) {
    if (err instanceof LostLockError) return 'lostLock';
    deps.logger.error({ err, traceId, tenantId }, '积分账户对账任务租户处理失败');
    return 'failed';
  }
}

async function runFullReconciliation(
  deps: ReconcileDeps,
  handle: LockHandle,
  freezeAt: PgTimestamptz,
  batchSize: number,
  progress: WalkProgress<AccountCursor>,
  traceId: TraceId,
  tally: DriftTally,
): Promise<CreditReconciliationResult> {
  const lost = { current: false };
  const stats = await walkFrozenBatches({
    batchSize,
    progress,
    fetchBatch: (cursor, limit) =>
      deps.store.withAdminTx((tx) => deps.store.listAccountCursorsPlatform(tx, { freezeAt, after: cursor, limit })),
    cursorOf: (row: AccountCursorRow) => ({ createdAt: row.createdAt, tenantId: row.tenantId }),
    isCursorAdvanced: accountCursorAdvanced,
    countRemaining: (cursor) =>
      deps.store.withAdminTx((tx) => deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt, after: cursor })),
    beforeItem: async () => holdLock(deps, handle, traceId),
    processItem: (row) => reconcileOneAccount(deps, handle, row.tenantId, traceId, tally, lost),
  });
  if (!lost.current) return coverageBase(stats, tally);
  const unfinished = await deps.store.withAdminTx((tx) =>
    deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt, after: progress.after }),
  );
  return coverageBase({ ...stats, lostLock: true, unfinished, completed: false }, tally);
}

async function interruptFullReconciliation(
  deps: ReconcileDeps,
  err: unknown,
  traceId: TraceId,
  freezeAt: PgTimestamptz | null,
  progress: WalkProgress<AccountCursor>,
  tally: DriftTally,
): Promise<CreditReconciliationResult> {
  deps.logger.error({ err, traceId }, '积分账户全量对账中断，返回未完成统计');
  if (!freezeAt) {
    return coverageBase(
      { ...skippedCoverage(), skipped: false, unfinished: 1, completed: false },
      { driftCount: 0, anomalyCount: 0 },
    );
  }
  const stats = await unfinishedAfterThrow(
    (cursor) =>
      deps.store.withAdminTx((tx) =>
        deps.store.countAccountCursorsAfterPlatform(tx, { freezeAt, after: cursor }),
      ),
    progress,
  );
  return coverageBase(stats, tally);
}

export function createCreditReconciliationJob(deps: ReconcileDeps & { readonly lock: DistributedLockPort }) {
  return {
    async runOnce(opts: CreditReconciliationRunOptions = {}): Promise<CreditReconciliationResult> {
      const traceId = opts.traceId ?? IdFactory.trace();
      const handle = await acquireBatchWalkLock(deps.lock, 'credit:job:reconciliation', traceId);
      if (!handle) return coverageBase(skippedCoverage(), { driftCount: 0, anomalyCount: 0 });

      const progress: WalkProgress<AccountCursor> = { scanned: 0, success: 0, failed: 0, after: null };
      const tally: DriftTally = { driftCount: 0, anomalyCount: 0 };
      let freezeAt: PgTimestamptz | null = null;
      try {
        if (opts.tenantId) return await runSpecifiedTenant(deps, handle, opts.tenantId, traceId);
        freezeAt = await deps.store.withAdminTx((tx) => deps.store.readPlatformNowText(tx));
        return await runFullReconciliation(
          deps,
          handle,
          freezeAt,
          clampBatchSize(opts.batchSize, 200),
          progress,
          traceId,
          tally,
        );
      } catch (err) {
        return interruptFullReconciliation(deps, err, traceId, freezeAt, progress, tally);
      } finally {
        await handle.release().catch((err) => {
          deps.logger.warn({ err, traceId }, '积分账户对账任务释放系统锁异常');
        });
      }
    },
  };
}
