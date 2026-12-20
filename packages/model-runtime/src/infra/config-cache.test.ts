import { describe, expect, it, vi } from 'vitest';
import type { Redis } from 'ioredis';
import type { LingShuDb } from '@lingshu/db';
import { createModelConfigCache } from './config-cache.js';

const listMocks = vi.hoisted(() => ({
  providers: vi.fn(),
  assets: vi.fn(),
  profiles: vi.fn(),
}));

vi.mock('@lingshu/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lingshu/db')>();
  return {
    ...actual,
    withPlatformAdminTransaction: async <T>(_db: LingShuDb, fn: (tx: unknown) => Promise<T>) => fn({}),
    modelProviderRepository: { listPlatform: listMocks.providers },
    modelAssetRepository: { listPlatform: listMocks.assets },
    modelRoutingProfileRepository: { listPlatform: listMocks.profiles },
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('createModelConfigCache (936 P08)', () => {
  it('invalidateAllInstances 期间在途慢加载晚到绝不覆写新快照，且 Redis 超时降级产出唯一 degraded 版本', async () => {
    const slowProviders = deferred<unknown[]>();
    let loadSeq = 0;
    listMocks.providers.mockImplementation(() => {
      loadSeq++;
      return loadSeq === 1 ? slowProviders.promise : Promise.resolve([]);
    });
    listMocks.assets.mockResolvedValue([]);
    listMocks.profiles.mockResolvedValue([]);

    let remoteVer = '1';
    let hangRedis = false;
    const redis = {
      get: vi.fn(async () => (hangRedis ? new Promise<string | null>(() => {}) : remoteVer)),
      incr: vi.fn(async () => {
        remoteVer = String(Number(remoteVer) + 1);
        return Number(remoteVer);
      }),
    } as unknown as Redis;

    let clock = 1_000;
    const cache = createModelConfigCache({
      db: {} as LingShuDb,
      redis,
      credentialSecret: 'test-secret-32-chars-minimum-00000',
      l1TtlMs: 60_000,
      redisTimeoutMs: 25,
      now: () => clock,
    });

    // 1. 启动慢加载 v1，期间触发 invalidateAllInstances() 切到 v2
    const pOld = cache.getSnapshot();
    await new Promise((r) => setTimeout(r, 5));
    await cache.invalidateAllInstances();
    const snapV2 = await cache.getSnapshot();
    expect(snapV2.version).toBe('2');

    // 2. 旧加载晚到完成，缓存必须仍保留 v2
    slowProviders.resolve([]);
    await pOld;
    const snapAfter = await cache.getSnapshot();
    expect(snapAfter.version).toBe('2');

    // 3. Redis 挂起超时 -> 25ms 内超时直查 PG，且两次降级快照版本号严格区分
    hangRedis = true;
    clock += 100;
    const deg1 = await cache.getSnapshot();
    expect(deg1.version).toMatch(/^degraded:/);
    clock += 100;
    const deg2 = await cache.getSnapshot();
    expect(deg2.version).toMatch(/^degraded:/);
    expect(deg2.version).not.toBe(deg1.version);
    expect(cache.getStats!().forcedRefreshes).toBeGreaterThanOrEqual(2);

    // 4. invalidateAllInstances 在 redis.incr 失败时仍先清本机且记录 invalidationFailures 不抛错
    hangRedis = false;
    (redis.incr as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('REDIS_INCR_DOWN'));
    const beforeFail = cache.getStats!().invalidationFailures;
    await expect(cache.invalidateAllInstances()).resolves.toBeUndefined();
    expect(cache.getStats!().invalidationFailures).toBe(beforeFail + 1);
  });
});
