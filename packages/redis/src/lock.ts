import { acquireLease, type LeaseOptions, type LockHandle } from './lease.js';
export type { LeaseOptions, LockHandle, LeaseGuard } from './lease.js';
import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type Logger, type TenantId } from '@lingshu/shared';

/** 强制租户/系统命名空间隔离的锁目标，杜绝裸字符串 Key 串租户 */
export type LockTarget =
  | { readonly scope: 'tenant'; readonly tenantId: TenantId; readonly resource: string }
  | { readonly scope: 'system'; readonly resource: string };

export interface AcquireLockOptions extends LeaseOptions {
  readonly target: LockTarget;
}

export interface DistributedLockPort {
  acquire(opts: AcquireLockOptions): Promise<LockHandle | null>;
  withLock<T>(opts: AcquireLockOptions, fn: (handle: LockHandle) => Promise<T>): Promise<T>;
}

export function resolveLockKey(target: LockTarget): string {
  return target.scope === 'tenant'
    ? RedisKeys.tenant(target.tenantId, 'lock', target.resource)
    : RedisKeys.system('lock', target.resource);
}

export function createRedisLock(redis: Redis, logger?: Logger): DistributedLockPort {
  return {
    acquire(opts) {
      return acquireLease(redis,{key:resolveLockKey(opts.target)},opts,logger);
    },
    async withLock(opts,fn) {
      const handle=await this.acquire(opts);
      if(!handle) throw AppError.conflict(opts.conflictMessage ?? '当前资源正在处理中，请稍后重试');
      try {
        handle.checkLocal();
        return await fn(handle);
      } finally {
        await handle.release();
      }
    },
  };
}
