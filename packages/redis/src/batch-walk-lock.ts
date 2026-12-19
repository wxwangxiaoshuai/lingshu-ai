import { LostLockError, type TraceId } from '@lingshu/shared';
import type { DistributedLockPort, LockHandle } from './lock.js';

export function acquireBatchWalkLock(lock: DistributedLockPort, resource: string, traceId: TraceId) {
  const options = {
    target: { scope: 'system', resource },
    ttlMs: 60_000,
    waitTimeoutMs: 0,
    autoRenew: true,
    maxDurationMs: 'until-release',
    traceId,
  } as const;
  return lock.acquire(options);
}

export async function checkpointBatchWalkLock(handle: LockHandle): Promise<void> {
  try {
    // 托管租约上线前复用旧锁的原子条件续期，保持两种实现的失权行为一致。
    if ('checkpoint' in handle && typeof handle.checkpoint === 'function') {
      await handle.checkpoint('remote');
      return;
    }
    if (await handle.extend()) return;
  } catch (err) {
    throw new LostLockError('批量任务租约校验失败', { cause: err });
  }
  throw new LostLockError();
}
