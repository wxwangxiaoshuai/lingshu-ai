import type { DistributedLockPort } from '@lingshu/redis';
import { IdFactory, type FileId, type Logger, type TraceId } from '@lingshu/shared';
import type { StorageProviderRegistry } from '../infra/storage/storage-provider.port.js';
import type { FileStore } from './file.store.js';

export interface StorageOrphanSweepResult {
  readonly skipped: boolean;
  readonly expiredCount: number;
  readonly purgedCount: number;
  readonly failedCount: number;
}

export interface StorageOrphanSweepJob {
  runOnce(opts?: {
    readonly batchSize?: number;
    readonly traceId?: TraceId;
  }): Promise<StorageOrphanSweepResult>;
}

/** 后台孤儿与已删文件清理自愈任务：系统级非阻塞锁防并发重入 -> 平台事务分批扫描 -> 事务外 deleteObject -> 短事务更新状态 */
export function createStorageOrphanSweepJob(deps: {
  readonly fileStore: FileStore;
  readonly storageRegistry: StorageProviderRegistry;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly now?: () => Date;
  readonly sweepAssets?: (traceId:TraceId, checkpoint:()=>Promise<void>)=>Promise<number>;
}): StorageOrphanSweepJob {
  const nowFn = deps.now ?? (() => new Date());

  return {
    async runOnce(opts = {}) {
      const traceId = opts.traceId ?? IdFactory.trace();
      const handle = await deps.lock.acquire({
        target: { scope: 'system', resource: 'storage:orphan_sweep' },
        ttlMs: 60_000,
        maxDurationMs: 900_000,
        autoRenew: true,
        waitTimeoutMs: 0,
        traceId,
      });
      if (!handle) {
        return { skipped: true, expiredCount: 0, purgedCount: 0, failedCount: 0 };
      }

      try {
        const batchSize = opts.batchSize ?? 50;
        const now = nowFn();
        let expiredCount = 0;
        let purgedCount = 0;
        let failedCount = await deps.sweepAssets?.(traceId, async()=>{await handle.checkpoint('remote');}) ?? 0;

        const expiredPending = await deps.fileStore.runInPlatformTx((tx) =>
          deps.fileStore.listExpiredPendingPlatform(tx, now, batchSize),
        );
        for (const row of expiredPending) {
          await handle.checkpoint('remote');
          try {
            // 先与上传确认竞争 PENDING，再由下方统一清理，断点后仍可重试。
            const claimed = await deps.fileStore.runInPlatformTx((tx) =>
              deps.fileStore.markExpiredPlatform(tx, row.id as FileId, now),
            );
            if (claimed) expiredCount += 1;
          } catch (err) {
            failedCount += 1;
            deps.logger.warn(
              { traceId, fileId: row.id, objectKey: row.objectKey, err },
              '孤儿文件清理失败，跳过待下轮重试',
            );
          }
        }

        const unpurgedDeleted = await deps.fileStore.runInPlatformTx((tx) =>
          deps.fileStore.listUnpurgedDeletedPlatform(tx, batchSize),
        );
        for (const row of unpurgedDeleted) {
          await handle.checkpoint('remote');
          try {
            const provider = deps.storageRegistry.get(row.providerCode);
            await provider.deleteObject(row.objectKey);
            await deps.fileStore.runInPlatformTx((tx) =>
              deps.fileStore.markPurgedPlatform(tx, row.id as FileId, nowFn()),
            );
            if (row.status === 'DELETED') purgedCount += 1;
          } catch (err) {
            failedCount += 1;
            deps.logger.warn(
              { traceId, fileId: row.id, objectKey: row.objectKey, err },
              '已删文件云端清理失败，跳过待下轮重试',
            );
          }
        }

        return { skipped: false, expiredCount, purgedCount, failedCount };
      } finally {
        await handle.release().catch((err) => {
          deps.logger.warn({ err, traceId }, '孤儿文件清理任务释放系统锁异常');
        });
      }
    },
  };
}
