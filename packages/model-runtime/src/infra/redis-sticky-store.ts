import { RedisKeys, type Logger, type TenantId } from '@lingshu/shared';
import type { Redis } from 'ioredis';

/** 热路径粘滞查询硬超时（NFR-01：50ms，超时立即 fail-open 跳过粘滞） */
export const MODEL_STICKY_READ_TIMEOUT_MS = 50;

export interface ModelStickyKeyInput {
  readonly tenantId: TenantId;
  readonly profileKey: string;
  readonly tier: 'fixed' | 'fast' | 'pro';
  readonly affinityKey: string;
}

export interface ModelStickyStore {
  getStickyModel(input: ModelStickyKeyInput): Promise<string | null>;
  setStickyModel(
    input: ModelStickyKeyInput & {
      readonly modelKey: string;
      readonly ttlSeconds: number;
    },
  ): Promise<void>;
}

/**
 * 955 会话粘滞 Redis 存储（FR-01 / BR-01 / NFR-01）：
 * - Key 严格带租户前缀 ls:{tenantId}:model_sticky:{profileKey}:{tier}:{affinityKey}；
 * - 读取施加 50ms 竞态保护，超时或 Redis 异常一律 fail-open 返回 null，绝不阻塞主调用；
 * - 写入采用滑动 TTL（EX），异常仅打 warn 日志不抛错。
 */
export function createRedisStickyStore(
  redis: Redis,
  logger: Logger,
  readTimeoutMs: number = MODEL_STICKY_READ_TIMEOUT_MS,
): ModelStickyStore {
  return {
    async getStickyModel(input) {
      const key = RedisKeys.modelRuntimeSticky(
        input.tenantId,
        input.profileKey,
        input.tier,
        input.affinityKey,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // 预先吞掉迟到 reject，防超时定时器先 resolve 后触发 Node 24 UnhandledPromiseRejection
        const getPromise = redis.get(key).catch((err) => {
          logger.warn({ err, key, tenantId: input.tenantId }, 'model_sticky_read_failed_fail_open');
          return null;
        });
        const result = await Promise.race([
          getPromise,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), readTimeoutMs);
          }),
        ]);
        return result ?? null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    async setStickyModel(input) {
      if (input.ttlSeconds <= 0) return;
      const key = RedisKeys.modelRuntimeSticky(
        input.tenantId,
        input.profileKey,
        input.tier,
        input.affinityKey,
      );
      try {
        await redis.set(key, input.modelKey, 'EX', input.ttlSeconds);
      } catch (err) {
        logger.warn({ err, key, tenantId: input.tenantId }, 'model_sticky_write_failed_ignored');
      }
    },
  };
}
