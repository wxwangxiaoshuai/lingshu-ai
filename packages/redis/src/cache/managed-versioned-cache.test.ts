import { describe, expect, it, vi } from 'vitest';
import {
  AppError,
  DEFAULT_CACHE_POLICIES,
  createLogger,
} from '@lingshu/shared';
import {
  DEGRADED_REFRESH_VERSION,
  createManagedVersionedCache,
  withRedisTimeout,
} from '../index.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('withRedisTimeout & createManagedVersionedCache', () => {
  const logger = createLogger('managed-cache-test');

  it('withRedisTimeout 超时后底层 Promise 延迟 reject 不触发 unhandledRejection', async () => {
    const d = deferred<string>();
    await expect(withRedisTimeout(d.promise, 10, 'test:timeout')).rejects.toThrow(/timeout/i);
    d.reject(new Error('late boom'));
    await new Promise((r) => setTimeout(r, 15));
  });

  it('拒绝使用 BILLING / AUTH 策略构造进程内缓存', () => {
    expect(() =>
      createManagedVersionedCache({
        policy: DEFAULT_CACHE_POLICIES.BILLING,
        logger,
        keyOf: (k: string) => k,
        load: async () => 'x',
      }),
    ).toThrow(AppError);
    expect(() =>
      createManagedVersionedCache({
        policy: DEFAULT_CACHE_POLICIES.AUTH,
        logger,
        keyOf: (k: string) => k,
        load: async () => 'x',
      }),
    ).toThrow(AppError);
  });

  it('有界 LRU 淘汰严格满足 currentSize <= maxEntries，且 maxEntries=1 更新同键不误计淘汰', async () => {
    let clock = 1_000;
    let ver = '1';
    const singleSlot = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG, maxEntries: 1, idleTtlMs: 5_000 },
      logger,
      now: () => clock,
      keyOf: (k) => k,
      readVersion: async () => ver,
      load: async (k, v) => `${k}@${v}`,
    });

    expect(await singleSlot.get('global')).toBe('global@1');
    ver = '2';
    expect(await singleSlot.get('global')).toBe('global@2');
    expect(singleSlot.getStats().evictions).toBe(0);
    expect(singleSlot.getStats().currentSize).toBe(1);

    // 高基数 60 键写入 maxEntries=5 的缓存
    const lru = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.DERIVED_MICRO_CACHE, maxEntries: 5, idleTtlMs: 60_000 },
      logger,
      now: () => clock,
      keyOf: (k) => k,
      load: async (k) => `val:${k}`,
    });
    for (let i = 0; i < 60; i++) {
      await lru.get(`k${i}`);
    }
    expect(lru.getStats().currentSize).toBe(5);
    expect(lru.getStats().evictions).toBe(55);
  });

  it('compareVersion 拦截 readVersion 乱序返回，防止旧版本反杀新版本或倒退覆写', async () => {
    const v1Read = deferred<string>();
    const v2Load = deferred<string>();
    let readCall = 0;
    const loadSpy = vi.fn(async (_k: string, v: string) => {
      if (v === '2') return v2Load.promise;
      return `loaded:${v}`;
    });

    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.COMPLIANCE, maxEntries: 10 },
      logger,
      keyOf: (k) => k,
      compareVersion: (a, b) => Number(a) - Number(b),
      readVersion: async () => {
        readCall++;
        return readCall === 1 ? v1Read.promise : '2';
      },
      load: loadSpy,
    });

    // R1 先发起 readVersion（慢返回 v1），R2 后发起快速拿到 v2 并开始查库
    const r1 = cache.get('t1');
    const r2 = cache.get('t1');
    await new Promise((r) => setTimeout(r, 5));
    // R1 晚拿到旧版本 v1 -> 不得标 stale 踢掉 R2 的 v2 单飞
    v1Read.resolve('1');
    v2Load.resolve('loaded:2');

    expect(await r2).toBe('loaded:2');
    expect(await r1).toBe('loaded:2');
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(loadSpy).toHaveBeenCalledWith('t1', '2');
  });

  it('clear() 跨 await readVersion() TOCTOU 防护与在途旧加载晚到绝不覆写', async () => {
    const readGate = deferred<string>();
    const slowLoad = deferred<string>();
    let readCount = 0;
    let loadCount = 0;

    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.COMPLIANCE, maxEntries: 10 },
      logger,
      keyOf: (k) => k,
      readVersion: async () => {
        readCount++;
        return readCount === 1 ? readGate.promise : '2';
      },
      load: async (_k, v) => {
        loadCount++;
        if (loadCount === 1) return slowLoad.promise;
        return `fresh:${v}`;
      },
    });

    // R1 挂起在 readVersion；期间 clear() 发生；R1 唤醒后检测到 invalidationEpoch 变化重读拿到 v2
    const r1 = cache.get('t1');
    await new Promise((r) => setTimeout(r, 5));
    cache.clear();
    readGate.resolve('1');
    slowLoad.resolve('fresh:2');
    expect(await r1).toBe('fresh:2');
    expect(readCount).toBe(2);

    // 再验证在途旧加载晚到不覆写 clear() 后的新版本
    const oldLoad = deferred<string>();
    let phase = 0;
    const cache2 = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG, maxEntries: 1, idleTtlMs: 60_000 },
      logger,
      keyOf: () => 'global',
      readVersion: async () => (phase === 0 ? '1' : '2'),
      load: async (_k, v) => (v === '1' ? oldLoad.promise : 'new:2'),
    });

    const pOld = cache2.get('global');
    await new Promise((r) => setTimeout(r, 5));
    phase = 1;
    cache2.clear();
    expect(await cache2.get('global')).toBe('new:2');
    oldLoad.resolve('old:1');
    expect(await pOld).toBe('old:1');
    // 缓存仍保留 new:2，未被晚到的 old:1 覆写
    expect(await cache2.get('global')).toBe('new:2');
  });

  it('宽限期内复用、超 maxStaleMs 强制回源（以发起时刻为基准）、双故障 fail-closed 与恢复收敛', async () => {
    let clock = 10_000;
    let redisDown = false;
    let pgDown = false;
    let remoteVer = 'p1:t1';
    let pgData = 'v1-rules';

    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.COMPLIANCE, maxEntries: 10, maxStaleMs: 30_000, idleTtlMs: 900_000 },
      logger,
      now: () => clock,
      keyOf: (k) => k,
      readVersion: async () => {
        if (redisDown) throw new Error('ECONNREFUSED');
        return remoteVer;
      },
      load: async (_k, ver) => {
        if (pgDown) throw new Error('PG_DOWN');
        // 模拟慢查询耗时 5s：verifiedAtMs 应按发起时刻记录而非完成时刻
        clock += 5_000;
        return `${pgData}@${ver}`;
      },
      onFailClosed: (err, ctx) => AppError.complianceUnavailable('unavailable', { err, ctx }),
    });

    // 1. 冷启动（T=10s 发起，T=15s 完成 -> verifiedAtMs = 10s）
    expect(await cache.get('t1')).toBe('v1-rules@p1:t1');

    // 2. Redis 断连，T=35s（35-10=25s <= 30s 宽限期）-> 复用本地
    redisDown = true;
    clock = 35_000;
    expect(await cache.get('t1')).toBe('v1-rules@p1:t1');
    expect(cache.getStats().staleHits).toBe(1);

    // 3. T=41s（41-10=31s > 30s，验证未使用完成时刻 15s 放大陈旧期）-> 强制回源 PG 命中新词
    pgData = 'v2-rules';
    clock = 41_000;
    expect(await cache.get('t1')).toBe(`v2-rules@${DEGRADED_REFRESH_VERSION}`);
    expect(cache.getStats().forcedRefreshes).toBe(1);

    // 4. T=75s（超 30s）且 PG 同时故障 -> fail-closed 503
    pgDown = true;
    clock = 75_000;
    await expect(cache.get('t1')).rejects.toMatchObject({ code: 'COMPLIANCE_UNAVAILABLE', httpStatus: 503 });
    expect(cache.getStats().failClosedCount).toBe(1);

    // 5. Redis 恢复且 PG 恢复 -> 自动收敛到真实版本 p1:t2
    redisDown = false;
    pgDown = false;
    remoteVer = 'p1:t2';
    clock = 76_000;
    expect(await cache.get('t1')).toBe('v2-rules@p1:t2');
    expect(await cache.get('t1')).toBe('v2-rules@p1:t2');
    expect(cache.getStats().hits).toBe(1);
  });

  it('degraded:refresh 不反杀在途健康单飞', async () => {
    let call = 0;
    const healthyLoad = deferred<string>();
    const loadSpy = vi.fn(async () => healthyLoad.promise);

    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.COMPLIANCE, maxEntries: 10 },
      logger,
      keyOf: (k) => k,
      readVersion: async () => {
        call++;
        if (call === 1) return 'p1:t1';
        throw new Error('REDIS_FLAKY');
      },
      load: loadSpy,
    });

    const pHealthy = cache.get('t1');
    await new Promise((r) => setTimeout(r, 5));
    const pDegraded = cache.get('t1');
    healthyLoad.resolve('healthy-result');

    expect(await pHealthy).toBe('healthy-result');
    expect(await pDegraded).toBe('healthy-result');
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it('opts.load 同步抛错不滞留 inflight，后续重试可自动恢复', async () => {
    let attempt = 0;
    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.DERIVED_MICRO_CACHE, maxEntries: 5, idleTtlMs: 60_000 },
      logger,
      keyOf: (k) => k,
      load: () => {
        attempt++;
        if (attempt === 1) throw new Error('SYNC_BOOM');
        return Promise.resolve('recovered');
      },
    });

    await expect(cache.get('k1')).rejects.toThrow('SYNC_BOOM');
    expect(await cache.get('k1')).toBe('recovered');
    expect(attempt).toBe(2);
  });

  it('按键失效 epoch 隔离：invalidateMatching(tenantA) 不触发 tenantB 重读或强制回源', async () => {
    const readB = deferred<string>();
    let readsB = 0;
    const cache = createManagedVersionedCache<string, string>({
      policy: { ...DEFAULT_CACHE_POLICIES.COMPLIANCE, maxEntries: 10 },
      logger,
      keyOf: (k) => k,
      readVersion: async (k) => {
        if (k === 'tenantB:ch') {
          readsB++;
          return readsB === 1 ? readB.promise : 'p1:t1';
        }
        return 'p1:t1';
      },
      load: async (k, v) => `${k}@${v}`,
    });

    // tenantB 正挂起在 readVersion；此时 tenantA 与 tenantC 接连失效
    const pB = cache.get('tenantB:ch');
    await new Promise((r) => setTimeout(r, 5));
    cache.invalidateMatching((k) => k.startsWith('tenantA:'));
    cache.invalidateMatching((k) => k.startsWith('tenantC:'));
    readB.resolve('p1:t1');

    expect(await pB).toBe('tenantB:ch@p1:t1');
    expect(readsB).toBe(1);
    expect(cache.getStats().forcedRefreshes).toBe(0);
  });
});
