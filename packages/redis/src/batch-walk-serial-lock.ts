import { createLogger } from '@lingshu/shared';
import { createRedisClient, type RedisHandle } from './client.js';
import { createRedisLock, type LockHandle } from './lock.js';

/** 等锁上限 10 分钟，hook 超时必须再留出装配余量。 */
export const BATCH_WALK_SERIAL_WAIT_TIMEOUT_MS = 600_000;
export const BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS = 610_000;

export interface BatchWalkSerialLock {
  readonly handle: LockHandle;
  release(): Promise<void>;
}

/**
 * 全量对账 / 结转真机跨文件互斥。必须连 TEST_REDIS_URL 原始库，禁止改写到 /5。
 */
export async function acquireBatchWalkSerialLock(redisUrl: string): Promise<BatchWalkSerialLock> {
  const logger = createLogger('batch-walk-serial', 'silent');
  const redis: RedisHandle = createRedisClient({ url: redisUrl, purpose: 'general', logger });
  const lock = createRedisLock(redis.client, logger);
  const options = {
    target: { scope: 'system', resource: 'test:batch-walk-serial' },
    ttlMs: 120_000,
    autoRenew: true,
    maxDurationMs: BATCH_WALK_SERIAL_WAIT_TIMEOUT_MS + 900_000,
    waitTimeoutMs: BATCH_WALK_SERIAL_WAIT_TIMEOUT_MS,
  } as const;
  const handle = await lock.acquire(options).catch(async error => {
    await redis.close().catch(() => undefined);
    throw error;
  });
  if (!handle) {
    await redis.close();
    throw new Error('等待批次遍历测试串行锁超时');
  }
  return {
    handle,
    async release() {
      try {
        await handle.release();
      } finally {
        await redis.close();
      }
    },
  };
}
