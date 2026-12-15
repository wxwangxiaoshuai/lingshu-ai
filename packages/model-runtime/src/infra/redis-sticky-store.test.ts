import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import { createLogger, type TenantId } from '@lingshu/shared';
import { createRedisStickyStore } from './redis-sticky-store.js';

describe('redis-sticky-store (AC-01 / NFR-01)', () => {
  const logger = createLogger('test:sticky-store');
  const tenantId = 'tnt_sticky_test' as TenantId;

  it('Redis 读取超过 50ms 时 fail-open 返回 null，不阻塞热路径', async () => {
    const slowRedis = {
      get: vi.fn(() => new Promise<string | null>((resolve) => setTimeout(() => resolve('llm.a.v1'), 200))),
      set: vi.fn(),
    } as unknown as Redis;

    const store = createRedisStickyStore(slowRedis, logger, 30);
    const t0 = Date.now();
    const res = await store.getStickyModel({
      tenantId,
      profileKey: 'agent.chat',
      tier: 'fixed',
      affinityKey: 'sess_slow',
    });
    expect(res).toBeNull();
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it('Redis 抛错时读写均 fail-open 不向外抛异常', async () => {
    const brokenRedis = {
      get: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
      set: vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    } as unknown as Redis;

    const store = createRedisStickyStore(brokenRedis, logger);
    await expect(
      store.getStickyModel({
        tenantId,
        profileKey: 'agent.chat',
        tier: 'fast',
        affinityKey: 'sess_err',
      }),
    ).resolves.toBeNull();
    await expect(
      store.setStickyModel({
        tenantId,
        profileKey: 'agent.chat',
        tier: 'fast',
        affinityKey: 'sess_err',
        modelKey: 'llm.a.v1',
        ttlSeconds: 900,
      }),
    ).resolves.toBeUndefined();
  });
});
