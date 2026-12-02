import type { Redis } from 'ioredis';
import { RedisKeys, type TenantId } from '@lingshu/shared';
import type { CreditGatePort, CreditGateSnapshot, TryHoldGateResult } from '../ports/credit-gate.port.js';

/**
 * 1. Redis Lua 原子预冻结热闸门（Hash { avail, ver }）：
 * - Key 缺失返回 {-1, 0, 0}（CACHE_MISS），严禁按 0 误拒正常租户；
 * - 余额不足返回 {0, cur, ver}；通过则扣减 avail、续期 TTL 并返回 {1, nextBal, ver}。
 */
const LUA_TRY_HOLD = `
local key = KEYS[1]
if redis.call('EXISTS', key) == 0 then
  return {-1, 0, 0}
end
local cur = tonumber(redis.call('HGET', key, 'avail'))
local ver = tonumber(redis.call('HGET', key, 'ver') or '0')
local est = tonumber(ARGV[1])
local minBal = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
if (cur - est) < minBal then
  return {0, cur, ver}
end
local nextBal = cur - est
redis.call('HSET', key, 'avail', tostring(nextBal))
redis.call('EXPIRE', key, ttl)
return {1, nextBal, ver}
`;

/** 2. 冷启动回填专用：仅当 Key 不存在时写入 { avail, ver }，绝不覆写并发新入账 */
const LUA_SEED_IF_ABSENT = `
local key = KEYS[1]
if redis.call('EXISTS', key) == 1 then
  return 0
end
redis.call('HSET', key, 'avail', ARGV[1], 'ver', ARGV[2])
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1
`;

/** 3. 版本守卫同步：仅当 Key 缺失或 newVer >= curVer 时覆写，根除并发乱序覆写致 402 误拒 */
const LUA_SYNC_AVAILABLE = `
local key = KEYS[1]
local newVer = tonumber(ARGV[2])
if redis.call('EXISTS', key) == 1 then
  local curVer = tonumber(redis.call('HGET', key, 'ver') or '0')
  if newVer < curVer then
    return 0
  end
end
redis.call('HSET', key, 'avail', ARGV[1], 'ver', tostring(newVer))
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1
`;

/** 4. 版本守卫增量回补：仅当 Key 存在且 curVer == expectedVer 时加减增量，防绝对快照叠加虚高 */
const LUA_ADJUST_DELTA_IF_VERSION = `
local key = KEYS[1]
if redis.call('EXISTS', key) == 0 then
  return 0
end
local curVer = tonumber(redis.call('HGET', key, 'ver') or '0')
if curVer ~= tonumber(ARGV[2]) then
  return 0
end
local nextBal = tonumber(redis.call('HGET', key, 'avail')) + tonumber(ARGV[1])
redis.call('HSET', key, 'avail', tostring(nextBal))
redis.call('EXPIRE', key, tonumber(ARGV[3]))
return 1
`;

export function createRedisCreditGateAdapter(redis: Redis): CreditGatePort {
  const keyOf = (tenantId: TenantId) => RedisKeys.creditAvail(tenantId);

  return {
    async tryHold(params): Promise<TryHoldGateResult> {
      const res = (await redis.eval(
        LUA_TRY_HOLD,
        1,
        keyOf(params.tenantId),
        String(Math.trunc(params.estimatedPoints)),
        String(Math.trunc(params.minAllowedBalance)),
        String(Math.max(1, Math.trunc(params.ttlSeconds))),
      )) as [number, number, number];

      if (res[0] === -1) return { status: 'CACHE_MISS' };
      if (res[0] === 0) return { status: 'INSUFFICIENT', currentAvailable: res[1] };
      return { status: 'OK', availableAfterHold: res[1], gateVersion: res[2] };
    },

    async seedIfAbsent(tenantId, signedNetAvailable, version, ttlSeconds): Promise<boolean> {
      const res = await redis.eval(
        LUA_SEED_IF_ABSENT,
        1,
        keyOf(tenantId),
        String(Math.trunc(signedNetAvailable)),
        String(Math.trunc(version)),
        String(Math.max(1, Math.trunc(ttlSeconds))),
      );
      return Number(res) === 1;
    },

    async syncAvailable(tenantId, signedNetAvailable, version, ttlSeconds): Promise<boolean> {
      const res = await redis.eval(
        LUA_SYNC_AVAILABLE,
        1,
        keyOf(tenantId),
        String(Math.trunc(signedNetAvailable)),
        String(Math.trunc(version)),
        String(Math.max(1, Math.trunc(ttlSeconds))),
      );
      return Number(res) === 1;
    },

    async adjustDeltaIfVersion(tenantId, deltaPoints, expectedVersion, ttlSeconds): Promise<boolean> {
      const res = await redis.eval(
        LUA_ADJUST_DELTA_IF_VERSION,
        1,
        keyOf(tenantId),
        String(Math.trunc(deltaPoints)),
        String(Math.trunc(expectedVersion)),
        String(Math.max(1, Math.trunc(ttlSeconds))),
      );
      return Number(res) === 1;
    },

    async getSnapshot(tenantId): Promise<CreditGateSnapshot | null> {
      const raw = await redis.hmget(keyOf(tenantId), 'avail', 'ver');
      if (raw[0] === null || raw[0] === undefined) return null;
      return { available: Number(raw[0]), version: Number(raw[1] ?? '0') };
    },
  };
}

/** 内存原子防穿仓热闸门适配器（与 Redis Lua { avail, ver } 语义严格一致，供无 Redis 单测使用） */
export function createInMemoryCreditGateAdapter(): CreditGatePort & { clearAll(): void } {
  const store = new Map<TenantId, { available: number; version: number; expiresAtMs: number }>();

  const readLive = (tenantId: TenantId) => {
    const entry = store.get(tenantId);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      store.delete(tenantId);
      return null;
    }
    return entry;
  };

  return {
    clearAll() {
      store.clear();
    },

    async tryHold(params): Promise<TryHoldGateResult> {
      const entry = readLive(params.tenantId);
      if (!entry) return { status: 'CACHE_MISS' };
      const est = Math.trunc(params.estimatedPoints);
      const minBal = Math.trunc(params.minAllowedBalance);
      if (entry.available - est < minBal) {
        return { status: 'INSUFFICIENT', currentAvailable: entry.available };
      }
      entry.available -= est;
      entry.expiresAtMs = Date.now() + Math.max(1, Math.trunc(params.ttlSeconds)) * 1000;
      return { status: 'OK', availableAfterHold: entry.available, gateVersion: entry.version };
    },

    async seedIfAbsent(tenantId, signedNetAvailable, version, ttlSeconds): Promise<boolean> {
      if (readLive(tenantId)) return false;
      store.set(tenantId, {
        available: Math.trunc(signedNetAvailable),
        version: Math.trunc(version),
        expiresAtMs: Date.now() + Math.max(1, Math.trunc(ttlSeconds)) * 1000,
      });
      return true;
    },

    async syncAvailable(tenantId, signedNetAvailable, version, ttlSeconds): Promise<boolean> {
      const entry = readLive(tenantId);
      const newVer = Math.trunc(version);
      if (entry && newVer < entry.version) return false;
      store.set(tenantId, {
        available: Math.trunc(signedNetAvailable),
        version: newVer,
        expiresAtMs: Date.now() + Math.max(1, Math.trunc(ttlSeconds)) * 1000,
      });
      return true;
    },

    async adjustDeltaIfVersion(tenantId, deltaPoints, expectedVersion, ttlSeconds): Promise<boolean> {
      const entry = readLive(tenantId);
      if (!entry || entry.version !== Math.trunc(expectedVersion)) return false;
      entry.available += Math.trunc(deltaPoints);
      entry.expiresAtMs = Date.now() + Math.max(1, Math.trunc(ttlSeconds)) * 1000;
      return true;
    },

    async getSnapshot(tenantId): Promise<CreditGateSnapshot | null> {
      const entry = readLive(tenantId);
      return entry ? { available: entry.available, version: entry.version } : null;
    },
  };
}
