import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type Logger, type TenantId, type TraceId } from '@lingshu/shared';

/** 强制租户/系统命名空间隔离的锁目标，杜绝裸字符串 Key 串租户 */
export type LockTarget =
  | { readonly scope: 'tenant'; readonly tenantId: TenantId; readonly resource: string }
  | { readonly scope: 'system'; readonly resource: string };

export interface AcquireLockOptions {
  readonly target: LockTarget;
  /** 锁租约时长（毫秒），默认 30,000ms，最小 200ms */
  readonly ttlMs?: number;
  /** 等待抢锁超时（毫秒），0 表示非阻塞快速失败 */
  readonly waitTimeoutMs?: number;
  /** 自旋重试基础间隔（毫秒），默认 80ms */
  readonly retryIntervalMs?: number;
  /** 是否启用 Watchdog 自动续期（长任务每 ttl/3 续期一次） */
  readonly autoRenew?: boolean;
  readonly conflictMessage?: string;
  readonly traceId?: TraceId;
}

export interface LockHandle {
  readonly key: string;
  readonly token: string;
  extend(ttlMs?: number): Promise<boolean>;
  release(): Promise<boolean>;
}

export interface DistributedLockPort {
  acquire(opts: AcquireLockOptions): Promise<LockHandle | null>;
  withLock<T>(opts: AcquireLockOptions, fn: (handle: LockHandle) => Promise<T>): Promise<T>;
}

interface RawLockDriver {
  trySetNxPx(key: string, token: string, ttlMs: number): Promise<boolean>;
  extendIfMatch(key: string, token: string, ttlMs: number): Promise<boolean>;
  releaseIfMatch(key: string, token: string): Promise<boolean>;
}

/** Lua 原子释放：仅当锁值等于本实例 token 时才删除，严禁误删已过期被他人抢占的锁 */
const LUA_RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/** Lua 原子续期：仅当锁仍归本实例所有时刷新 PEXPIRE */
const LUA_EXTEND_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
end
return 0
`;

export function resolveLockKey(target: LockTarget): string {
  return target.scope === 'tenant'
    ? RedisKeys.tenant(target.tenantId, 'lock', target.resource)
    : RedisKeys.system('lock', target.resource);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createLockService(driver: RawLockDriver, logger?: Logger): DistributedLockPort {
  const tryAcquireOnce = async (
    key: string,
    ttlMs: number,
    autoRenew: boolean,
    traceId?: TraceId,
  ): Promise<LockHandle | null> => {
    const token = randomUUID();
    const acquired = await driver.trySetNxPx(key, token, ttlMs);
    if (!acquired) return null;

    let released = false;
    let renewTimer: ReturnType<typeof setInterval> | undefined;

    if (autoRenew) {
      const intervalMs = Math.max(100, Math.trunc(ttlMs / 3));
      renewTimer = setInterval(() => {
        if (released) return;
        void driver.extendIfMatch(key, token, ttlMs).catch((err) => {
          logger?.warn({ err, key, traceId }, '分布式锁 Watchdog 自动续期失败');
        });
      }, intervalMs);
      renewTimer.unref();
    }

    return {
      key,
      token,
      async extend(nextTtlMs = ttlMs) {
        if (released) return false;
        return driver.extendIfMatch(key, token, Math.max(200, Math.trunc(nextTtlMs)));
      },
      async release() {
        if (released) return false;
        released = true;
        if (renewTimer) clearInterval(renewTimer);
        return driver.releaseIfMatch(key, token);
      },
    };
  };

  return {
    async acquire(opts: AcquireLockOptions): Promise<LockHandle | null> {
      const key = resolveLockKey(opts.target);
      const ttlMs = Math.max(200, Math.trunc(opts.ttlMs ?? 30_000));
      const waitTimeoutMs = Math.max(0, Math.trunc(opts.waitTimeoutMs ?? 0));
      const baseInterval = Math.max(20, Math.trunc(opts.retryIntervalMs ?? 80));
      const autoRenew = opts.autoRenew ?? false;
      const deadline = Date.now() + waitTimeoutMs;

      let handle = await tryAcquireOnce(key, ttlMs, autoRenew, opts.traceId);
      while (!handle && Date.now() < deadline) {
        // 加入随机抖动避免并发等待方在同一毫秒齐发重试（惊群效应）
        const jitter = Math.trunc(Math.random() * Math.min(40, baseInterval));
        await sleep(Math.min(baseInterval + jitter, Math.max(10, deadline - Date.now())));
        handle = await tryAcquireOnce(key, ttlMs, autoRenew, opts.traceId);
      }
      return handle;
    },

    async withLock<T>(opts: AcquireLockOptions, fn: (handle: LockHandle) => Promise<T>): Promise<T> {
      const handle = await this.acquire(opts);
      if (!handle) {
        throw AppError.conflict(opts.conflictMessage ?? '当前资源正在处理中，请稍后重试');
      }
      try {
        return await fn(handle);
      } finally {
        await handle.release().catch((err) => {
          logger?.warn({ err, key: handle.key, traceId: opts.traceId }, '分布式锁释放异常');
        });
      }
    },
  };
}

/** 生产级 Redis 分布式锁适配器 */
export function createRedisLock(redis: Redis, logger?: Logger): DistributedLockPort {
  return createLockService(
    {
      async trySetNxPx(key, token, ttlMs) {
        const res = await redis.set(key, token, 'PX', ttlMs, 'NX');
        return res === 'OK';
      },
      async extendIfMatch(key, token, ttlMs) {
        const res = await redis.eval(LUA_EXTEND_LOCK, 1, key, token, String(ttlMs));
        return Number(res) === 1;
      },
      async releaseIfMatch(key, token) {
        const res = await redis.eval(LUA_RELEASE_LOCK, 1, key, token);
        return Number(res) === 1;
      },
    },
    logger,
  );
}

/** 内存分布式锁适配器：用于单元测试与无 Redis 本地验证 */
export function createInMemoryLock(logger?: Logger): DistributedLockPort {
  const entries = new Map<string, { token: string; expiresAt: number }>();

  const purgeIfExpired = (key: string) => {
    const item = entries.get(key);
    if (item && item.expiresAt <= Date.now()) {
      entries.delete(key);
    }
  };

  return createLockService(
    {
      async trySetNxPx(key, token, ttlMs) {
        purgeIfExpired(key);
        if (entries.has(key)) return false;
        entries.set(key, { token, expiresAt: Date.now() + ttlMs });
        return true;
      },
      async extendIfMatch(key, token, ttlMs) {
        purgeIfExpired(key);
        const item = entries.get(key);
        if (!item || item.token !== token) return false;
        item.expiresAt = Date.now() + ttlMs;
        return true;
      },
      async releaseIfMatch(key, token) {
        purgeIfExpired(key);
        const item = entries.get(key);
        if (!item || item.token !== token) return false;
        entries.delete(key);
        return true;
      },
    },
    logger,
  );
}
