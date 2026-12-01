import { Redis } from 'ioredis';
import type { Logger } from '@lingshu/shared';

export type RedisClientPurpose = 'general' | 'bullmq' | 'pubsub';

export interface CreateRedisClientOptions {
  readonly url: string;
  readonly purpose?: RedisClientPurpose;
  readonly logger: Logger;
  readonly connectTimeoutMs?: number;
  readonly lazyConnect?: boolean;
}

export interface RedisHandle {
  readonly client: Redis;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * 灵枢 AI 统一 Redis 客户端工厂：
 * 1. 按用途自动隔离 BullMQ（maxRetriesPerRequest: null）与普通请求策略；
 * 2. 强制挂载 error/ready 事件监听，避免连接抖动触发未捕获异常导致进程崩溃；
 * 3. 提供标准 ping() 健康探针与优雅停机 close() 封装。
 */
export function createRedisClient(opts: CreateRedisClientOptions): RedisHandle {
  const purpose = opts.purpose ?? 'general';
  const isBullMq = purpose === 'bullmq';

  const client = new Redis(opts.url, {
    connectTimeout: opts.connectTimeoutMs ?? 5_000,
    lazyConnect: opts.lazyConnect ?? false,
    enableReadyCheck: !isBullMq,
    maxRetriesPerRequest: isBullMq ? null : 3,
    retryStrategy(times) {
      const delayMs = Math.min(times * 200, 3_000);
      opts.logger.warn({ purpose, attempt: times, delayMs }, 'Redis 连接重连退避中');
      return delayMs;
    },
  });

  client.on('error', (err) => {
    opts.logger.error({ err, purpose }, 'Redis 客户端连接异常');
  });

  client.on('ready', () => {
    opts.logger.info({ purpose }, 'Redis 客户端已就绪');
  });

  return {
    client,
    async ping(): Promise<boolean> {
      try {
        const res = await client.ping();
        return res === 'PONG';
      } catch (err) {
        opts.logger.warn({ err, purpose }, 'Redis 健康探针失败');
        return false;
      }
    },
    async close(): Promise<void> {
      if (client.status === 'end') return;
      try {
        await client.quit();
      } catch (err) {
        opts.logger.warn({ err, purpose }, 'Redis quit 超时或失败，执行强制断开');
        client.disconnect();
      }
    },
  };
}
