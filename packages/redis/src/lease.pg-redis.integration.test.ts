import { createServer, connect, type Socket } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import { IdFactory, RedisKeys, createLogger } from '@lingshu/shared';
import { requireTestEnv } from '@lingshu/shared/test-env';
import { acquireModelSlot, acquireSlot, createRedisLock } from './index.js';

let redis: Redis;
let url: URL;
const logger = createLogger('lease-it', 'silent');
beforeAll(async () => {
  url = new URL(requireTestEnv({ redis: true }).redisUrl!);
  redis = new Redis(url.href);
  expect(await redis.ping()).toBe('PONG');
});
afterAll(() => redis?.disconnect());

it('同任务独占，旧代释放不清新映射，短槽不缩短长槽期限', async () => {
  const tenantId = IdFactory.tenant();
  const options = { pool: 'kb' as const, tenantId, limit: 2, task: 'ingest', ttlMs: 300 };
  const key = RedisKeys.kbIngestConcurrency(tenantId);
  const old = await acquireSlot(redis, options);
  const other = await acquireSlot(redis, { ...options, task: 'other', ttlMs: 60000 });
  try {
    expect(old && other).toBeTruthy();
    expect(await acquireSlot(redis, options)).toBeNull();
    await delay(400);
    const fresh = await acquireSlot(redis, options);
    try {
      expect(fresh).toBeTruthy();
      expect(await old!.extend()).toBe(false);
      expect(await old!.release()).toBe(false);
      expect(await redis.pttl(key)).toBeGreaterThan(110000);
      await fresh!.checkpoint('remote');
      expect(await redis.zcard(key)).toBe(2);
    } finally { await fresh?.release(); }
  } finally {
    await old?.release();
    await other?.release();
    expect(await redis.exists(key, RedisKeys.leaseOwners(key))).toBe(0);
  }
});

it('组合准入拒绝时两个窗口均无扣减，损坏计数器不产生半笔写入', async () => {
  const tenantId = IdFactory.tenant();
  const input = { tenantId, pool: 'standard' as const, minute: 'test', limit: 1, rpm: 2,
    tpm: 50, tokens: 20, ttlMs: 5000 };
  const rpm = RedisKeys.modelRuntimeRpm(tenantId, input.pool, input.minute);
  const tpm = RedisKeys.modelRuntimeTpm(tenantId, input.pool, input.minute);
  const pool = RedisKeys.modelRuntimeConcurrency(tenantId, input.pool);
  const lease = await acquireModelSlot(redis, input, logger);
  try {
    await expect(acquireModelSlot(redis, input, logger)).rejects.toMatchObject({ code: 'MODEL_RATE_LIMITED' });
    expect(await redis.mget(rpm, tpm)).toEqual(['1', '20']);
    await lease?.release();
    await redis.set(tpm, '01');
    await expect(acquireModelSlot(redis, input, logger)).rejects.toMatchObject({ code: 'LEASE_UNAVAILABLE' });
    expect(await redis.get(rpm)).toBe('1');
    expect(await redis.zcard(pool)).toBe(0);
  } finally {
    await lease?.release();
    await redis.del(rpm, tpm, pool);
  }
});

it('真实网络丢续期回包后读回修订，断链超过窗口时仅中止一次', async () => {
  const sockets = new Set<Socket>();
  let drop: 'once' | 'always' | 'never' = 'never';
  const proxy = createServer(client => {
    const upstream = connect(Number(url.port || 6379), url.hostname);
    for (const [a, b] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(a);
      a.on('error', () => a.destroy());
      a.on('close', () => { sockets.delete(a); b.destroy(); });
    }
    client.pipe(upstream);
    upstream.on('data', data => {
      if (drop === 'never') client.write(data);
      else if (drop === 'once') drop = 'never';
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const addr = proxy.address();
  if (!addr || typeof addr === 'string') throw Error('代理未启动');
  const local = new URL(url);
  local.hostname = '127.0.0.1';
  local.port = String(addr.port);
  const via = new Redis(local.href, { lazyConnect: true });
  const target = { scope: 'tenant' as const, tenantId: IdFactory.tenant(), resource: 'fault' };
  let lease: import('./lease.js').LockHandle | null = null;
  try {
    lease = await createRedisLock(via).acquire({ target, ttlMs: 12000 });
    const original = await redis.get(lease!.key);
    drop = 'once';
    const renewing = lease!.extend();
    const concurrent = Array.from({ length: 16 }, () => lease!.extend());
    expect(lease!.checkLocal()).toBe('paused');
    expect(await renewing).toBe(true);
    expect(await Promise.all(concurrent)).toEqual(Array(16).fill(true));
    expect(await redis.get(lease!.key)).not.toBe(original);
    let count = 0;
    lease!.signal.addEventListener('abort', () => count++);
    drop = 'always';
    const start = performance.now();
    await expect(lease!.checkpoint('remote')).rejects.toMatchObject({ code: 'LEASE_UNAVAILABLE' });
    expect(performance.now() - start).toBeLessThan(5400);
    expect(count).toBe(1);
    expect(() => lease!.checkLocal()).toThrow();
  } finally {
    drop = 'never';
    await lease?.release();
    via.disconnect();
    for (const socket of sockets) socket.destroy();
    proxy.close();
    if (lease) expect(await redis.exists(lease.key)).toBe(0);
  }
}, 15000);

it('暂停超过五秒后业务先于定时器恢复时本地检查立即失权', async () => {
  const sockets = new Set<Socket>();
  let drop = false;
  const proxy = createServer(client => {
    const upstream = connect(Number(url.port || 6379), url.hostname);
    for (const [a, b] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(a);
      a.on('error', () => a.destroy());
      a.on('close', () => { sockets.delete(a); b.destroy(); });
    }
    client.pipe(upstream);
    upstream.on('data', data => { if (!drop) client.write(data); });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const addr = proxy.address();
  if (!addr || typeof addr === 'string') throw Error('代理未启动');
  const local = new URL(url);
  local.hostname = '127.0.0.1';
  local.port = String(addr.port);
  const via = new Redis(local.href, { lazyConnect: true });
  const target = { scope: 'tenant' as const, tenantId: IdFactory.tenant(), resource: 'pause' };
  let lease: import('./lease.js').LockHandle | null = null;
  try {
    lease = await createRedisLock(via).acquire({ target, ttlMs: 12000 });
    drop = true;
    const pending = lease!.extend();
    const rejected = expect(pending).rejects.toMatchObject({ code: 'LEASE_UNAVAILABLE' });
    expect(lease!.checkLocal()).toBe('paused');
    await delay(5100);
    expect(() => lease!.checkLocal()).toThrow();
    await rejected;
  } finally {
    drop = false;
    await lease?.release();
    via.disconnect();
    for (const socket of sockets) socket.destroy();
    proxy.close();
  }
}, 15000);

it('令牌被替换后延迟旧核验不得恢复资格或覆盖新持有者', async () => {
  const sockets = new Set<Socket>();
  let delayMs = 0;
  const proxy = createServer(client => {
    const upstream = connect(Number(url.port || 6379), url.hostname);
    for (const [a, b] of [[client, upstream], [upstream, client]] as const) {
      sockets.add(a);
      a.on('error', () => a.destroy());
      a.on('close', () => { sockets.delete(a); b.destroy(); });
    }
    client.pipe(upstream);
    upstream.on('data', data => {
      if (delayMs > 0) setTimeout(() => client.write(data), delayMs);
      else client.write(data);
    });
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const addr = proxy.address();
  if (!addr || typeof addr === 'string') throw Error('代理未启动');
  const local = new URL(url);
  local.hostname = '127.0.0.1';
  local.port = String(addr.port);
  const via = new Redis(local.href, { lazyConnect: true });
  const target = { scope: 'tenant' as const, tenantId: IdFactory.tenant(), resource: 'stale' };
  let lease: import('./lease.js').LockHandle | null = null;
  try {
    lease = await createRedisLock(via).acquire({ target, ttlMs: 12000 });
    const commands = vi.spyOn(Redis.prototype, 'sendCommand');
    try {
      for (let i = 0; i < 10000; i++) lease!.checkLocal();
      expect(commands).not.toHaveBeenCalled();
    } finally {
      commands.mockRestore();
    }
    delayMs = 250;
    const checking = lease!.checkpoint('remote');
    await delay(40);
    const replacement = `${'n'.repeat(36)}${'r'.repeat(36)}`;
    await redis.set(lease!.key, replacement, 'PX', 12000);
    await expect(checking).rejects.toMatchObject({ code: 'LEASE_LOST' });
    expect(await redis.get(lease!.key)).toBe(replacement);
    expect(() => lease!.checkLocal()).toThrow();
  } finally {
    delayMs = 0;
    await lease?.release();
    via.disconnect();
    for (const socket of sockets) socket.destroy();
    proxy.close();
    if (lease) await redis.del(lease.key);
  }
}, 15000);

it('旧写者停止后保留旧槽计数，排空再切换，回退前新槽及所有权均清空', async () => {
  const tenantId = IdFactory.tenant();
  const key = RedisKeys.kbIngestConcurrency(tenantId);
  const options = { pool: 'kb' as const, tenantId, limit: 1, task: 'probe', ttlMs: 10000 };
  let probe;
  try {
    await redis.zadd(key, Date.now() + 30000, 'legacy');
    await redis.pexpire(key, 60000);
    expect(await acquireSlot(redis, options)).toBeNull();
    expect(await redis.zcard(key)).toBe(1);
    await redis.zrem(key, 'legacy');
    probe = await acquireSlot(redis, options);
    expect(probe).toBeTruthy();
    expect(await redis.zcard(key)).toBe(1);
    await probe!.release();
    expect(await redis.exists(key, RedisKeys.leaseOwners(key))).toBe(0);
    expect(await redis.zadd(key, 'NX', Date.now() + 30000, 'rollback')).toBe(1);
    expect(await redis.zcard(key)).toBe(1);
  } finally {
    await probe?.release();
    await redis.del(key, RedisKeys.leaseOwners(key));
  }
});
