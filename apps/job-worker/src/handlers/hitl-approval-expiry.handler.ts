import { hitlApprovalRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import { createRedisLock, type DistributedLockPort, type RedisHandle } from '@lingshu/redis';
import type { Logger } from '@lingshu/shared';

/**
 * 981 周期守护任务：定时清扫超过 24 小时未处理的 PENDING HITL 审批单（FR-02 / BR-01）。
 * 配合商家端查询/裁决的惰性判定形成双保险。
 */
export function createHitlApprovalExpiryJob(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly lock?: DistributedLockPort;
  readonly logger: Logger;
}) {
  const lock = deps.lock ?? createRedisLock(deps.redis, deps.logger);

  return {
    async runOnce(opts?: { readonly batchSize?: number }): Promise<{
      readonly skipped: boolean;
      readonly expiredCount: number;
    }> {
      const acquired = await lock.acquire({
        target: { scope: 'system', resource: 'agent_hitl_approval_expiry' },
        ttlMs: 60_000,
        waitTimeoutMs: 0,
      });
      if (!acquired) {
        return { skipped: true, expiredCount: 0 };
      }

      try {
        const batchSize = Math.max(1, Math.min(500, opts?.batchSize ?? 200));
        const expiredCount = await withPlatformAdminTransaction(deps.db, (tx) =>
          hitlApprovalRepository.expireOverduePendingPlatform(tx, new Date(), batchSize),
        );
        if (expiredCount > 0) {
          deps.logger.info({ expiredCount }, '定时清扫超时 PENDING HITL 审批单完成');
        }
        return { skipped: false, expiredCount };
      } finally {
        await acquired.release().catch(() => {});
      }
    },
  };
}
