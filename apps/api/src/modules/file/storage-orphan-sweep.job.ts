import type { FileId, Logger } from '@lingshu/shared';
import type { StorageProviderRegistry } from '../../infra/storage/storage-provider.port.js';
import type { FileStore } from './file.store.js';

export interface StorageOrphanSweepResult {
  readonly expiredCount: number;
  readonly purgedCount: number;
  readonly failedCount: number;
}

export interface StorageOrphanSweepJob {
  runOnce(opts?: { readonly batchSize?: number }): Promise<StorageOrphanSweepResult>;
}

/** 后台孤儿与已删文件清理自愈任务：平台事务分批扫描 -> 事务外 deleteObject -> 短事务更新状态 */
export function createStorageOrphanSweepJob(deps: {
  fileStore: FileStore;
  storageRegistry: StorageProviderRegistry;
  logger: Logger;
  now?: () => Date;
}): StorageOrphanSweepJob {
  const nowFn = deps.now ?? (() => new Date());

  return {
    async runOnce(opts = {}) {
      const batchSize = opts.batchSize ?? 50;
      const now = nowFn();
      let expiredCount = 0;
      let purgedCount = 0;
      let failedCount = 0;

      const expiredPending = await deps.fileStore.runInPlatformTx((tx) =>
        deps.fileStore.listExpiredPendingPlatform(tx, now, batchSize),
      );
      for (const row of expiredPending) {
        try {
          const provider = deps.storageRegistry.get(row.providerCode);
          await provider.deleteObject(row.objectKey);
          await deps.fileStore.runInPlatformTx((tx) =>
            deps.fileStore.markExpiredPlatform(tx, row.id as FileId, nowFn()),
          );
          expiredCount += 1;
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ fileId: row.id, objectKey: row.objectKey, err }, '孤儿文件清理失败，跳过待下轮重试');
        }
      }

      const unpurgedDeleted = await deps.fileStore.runInPlatformTx((tx) =>
        deps.fileStore.listUnpurgedDeletedPlatform(tx, batchSize),
      );
      for (const row of unpurgedDeleted) {
        try {
          const provider = deps.storageRegistry.get(row.providerCode);
          await provider.deleteObject(row.objectKey);
          await deps.fileStore.runInPlatformTx((tx) =>
            deps.fileStore.markPurgedPlatform(tx, row.id as FileId, nowFn()),
          );
          purgedCount += 1;
        } catch (err) {
          failedCount += 1;
          deps.logger.warn({ fileId: row.id, objectKey: row.objectKey, err }, '已删文件云端清理失败，跳过待下轮重试');
        }
      }

      return { expiredCount, purgedCount, failedCount };
    },
  };
}
