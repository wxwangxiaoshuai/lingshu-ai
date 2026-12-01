import { describe, expect, it } from 'vitest';
import { IdFactory } from '@lingshu/shared';
import { createInMemoryLock, resolveLockKey } from './index.js';

describe('@lingshu/redis 分布式锁与多租户命名空间', () => {
  it('resolveLockKey 应强制生成租户与系统隔离前缀', () => {
    const tenantId = IdFactory.tenant();
    expect(resolveLockKey({ scope: 'tenant', tenantId, resource: 'kyb:submit' })).toBe(
      `ls:${tenantId}:lock:kyb:submit`,
    );
    expect(resolveLockKey({ scope: 'system', resource: 'cron:reconcile' })).toBe('ls:sys:lock:cron:reconcile');
  });

  it('互斥抢锁、异常自动释放与自旋等待应正常工作', async () => {
    const lock = createInMemoryLock();
    const tenantId = IdFactory.tenant();
    const target = { scope: 'tenant', tenantId, resource: 'billing:upgrade' } as const;

    const h1 = await lock.acquire({ target, ttlMs: 1_000 });
    expect(h1).not.toBeNull();

    // 非阻塞第二方抢锁应立即失败
    const h2 = await lock.acquire({ target, ttlMs: 1_000 });
    expect(h2).toBeNull();

    // 释放后可重新抢锁，且 withLock 抛异常时也必须释放锁
    await h1!.release();
    await expect(
      lock.withLock({ target }, async () => {
        throw new Error('模拟业务失败');
      }),
    ).rejects.toThrow('模拟业务失败');

    const h3 = await lock.acquire({ target, ttlMs: 1_000 });
    expect(h3).not.toBeNull();
    await h3!.release();
  });

  it('过期后被他人抢占的锁，旧持有人不得误删或续期（Token 校验）', async () => {
    const lock = createInMemoryLock();
    const target = { scope: 'system', resource: 'token-check' } as const;

    const stale = await lock.acquire({ target, ttlMs: 200 });
    expect(stale).not.toBeNull();

    await new Promise((r) => setTimeout(r, 240));
    const fresh = await lock.acquire({ target, ttlMs: 1_000 });
    expect(fresh).not.toBeNull();

    // 旧持有人尝试续期和释放必须返回 false，不能破坏 fresh 的锁
    expect(await stale!.extend(1_000)).toBe(false);
    expect(await stale!.release()).toBe(false);
    expect(await fresh!.extend(1_000)).toBe(true);
    expect(await fresh!.release()).toBe(true);
  });

  it('Watchdog 自动续期应保证长任务期间锁不提前失效', async () => {
    const lock = createInMemoryLock();
    const target = { scope: 'system', resource: 'watchdog' } as const;

    await lock.withLock({ target, ttlMs: 300, autoRenew: true }, async () => {
      await new Promise((r) => setTimeout(r, 420));
      // 超过初始 300ms TTL 后，锁仍被续期持有，并发抢锁应失败
      const contender = await lock.acquire({ target, ttlMs: 300 });
      expect(contender).toBeNull();
    });

    // 退出 withLock 后已释放且停止 Watchdog
    const after = await lock.acquire({ target, ttlMs: 300 });
    expect(after).not.toBeNull();
    await after!.release();
  });
});
