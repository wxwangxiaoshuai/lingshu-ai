import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type HoldId, type TenantId } from '@lingshu/shared';
import { PRIVATE_OVERDRAFT_LIMIT_POINTS } from '../domain/buckets.js';
import type { CommitHoldInput, CreditHoldPort, HoldCreditsInput, HoldCreditsOutput } from '../ports/billing-ports.js';

/**
 * Redis Lua 原子预冻结脚本（防多 Agent 并发穿仓）：
 * KEYS[1]: ls:{tenantId}:billing:avail   可用积分余额
 * KEYS[2]: ls:{tenantId}:billing:hold:{holdId}  单次冻结记录（带 TTL 兜底）
 * ARGV[1]: estimatedPoints
 * ARGV[2]: ttlSeconds
 * ARGV[3]: minAllowedBalance（0 或 -50 透支缓冲）
 */
const LUA_HOLD = `
local availKey = KEYS[1]
local holdKey = KEYS[2]
local est = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local minBal = tonumber(ARGV[3])

-- 幂等重放：已存在同一 holdId 直接返回原冻结额
local existing = redis.call('GET', holdKey)
if existing then
  local cur = tonumber(redis.call('GET', availKey) or '0')
  return {1, tonumber(existing), cur}
end

local cur = tonumber(redis.call('GET', availKey) or '0')
if (cur - est) < minBal then
  return {0, 0, cur}
end

local nextBal = cur - est
redis.call('SET', availKey, tostring(nextBal))
redis.call('SET', holdKey, tostring(est), 'EX', ttl)
return {1, est, nextBal}
`;

/**
 * Redis Lua 原子结算脚本（Commit 真实消耗并退还差额 Release）：
 * 若 actualPoints < heldPoints，差额退回可用余额；若超过则补扣差额
 */
const LUA_COMMIT = `
local availKey = KEYS[1]
local holdKey = KEYS[2]
local actual = tonumber(ARGV[1])

local heldRaw = redis.call('GET', holdKey)
if not heldRaw then
  local cur = tonumber(redis.call('GET', availKey) or '0')
  return {0, cur}
end

local held = tonumber(heldRaw)
local diff = held - actual
local cur = tonumber(redis.call('GET', availKey) or '0')
local nextBal = cur + diff
redis.call('SET', availKey, tostring(nextBal))
redis.call('DEL', holdKey)
return {diff, nextBal}
`;

/** Redis Lua 原子释放脚本（任务失败/取消时全额退回冻结积分） */
const LUA_RELEASE = `
local availKey = KEYS[1]
local holdKey = KEYS[2]
local heldRaw = redis.call('GET', holdKey)
if not heldRaw then
  return 0
end
local held = tonumber(heldRaw)
local cur = tonumber(redis.call('GET', availKey) or '0')
redis.call('SET', availKey, tostring(cur + held))
redis.call('DEL', holdKey)
return held
`;

export function createRedisLuaHoldAdapter(redis: Redis): CreditHoldPort {
  const availKey = (tenantId: TenantId) => RedisKeys.tenant(tenantId, 'billing', 'avail');
  const holdKey = (tenantId: TenantId, holdId: HoldId) => RedisKeys.tenant(tenantId, 'billing', `hold:${holdId}`);

  return {
    async seedAvailableBalance(tenantId, points) {
      await redis.set(availKey(tenantId), String(Math.trunc(points)));
    },

    async hold(input: HoldCreditsInput): Promise<HoldCreditsOutput> {
      const ttl = input.ttlSeconds ?? 900; // 默认 15 分钟超时兜底
      const minBal = input.allowOverdraft ? -PRIVATE_OVERDRAFT_LIMIT_POINTS : 0;
      const res = (await redis.eval(
        LUA_HOLD,
        2,
        availKey(input.tenantId),
        holdKey(input.tenantId, input.holdId),
        String(Math.trunc(input.estimatedPoints)),
        String(ttl),
        String(minBal),
      )) as [number, number, number];

      if (res[0] !== 1) {
        throw AppError.insufficientCredits('算力积分不足，无法启动任务', {
          availablePoints: res[2],
          estimatedPoints: input.estimatedPoints,
        });
      }
      return { holdId: input.holdId, heldPoints: res[1], availableAfterHold: res[2] };
    },

    async commit(input: CommitHoldInput) {
      const res = (await redis.eval(
        LUA_COMMIT,
        2,
        availKey(input.tenantId),
        holdKey(input.tenantId, input.holdId),
        String(Math.trunc(input.actualPoints)),
      )) as [number, number];
      return { releasedPoints: res[0], availableAfterCommit: res[1] };
    },

    async release(tenantId, holdId) {
      const released = (await redis.eval(LUA_RELEASE, 2, availKey(tenantId), holdKey(tenantId, holdId))) as number;
      return { releasedPoints: released };
    },

    async getAvailableBalance(tenantId) {
      const raw = await redis.get(availKey(tenantId));
      return Number(raw ?? '0');
    },
  };
}

/** 内存原子防穿仓适配器：用于单元测试与无 Redis 本地验证 */
export function createInMemoryHoldAdapter(): CreditHoldPort {
  const balances = new Map<string, number>();
  const holds = new Map<string, number>();

  return {
    async seedAvailableBalance(tenantId, points) {
      balances.set(tenantId, Math.trunc(points));
    },

    async hold(input) {
      const key = `${input.tenantId}:${input.holdId}`;
      const existing = holds.get(key);
      if (existing !== undefined) {
        return { holdId: input.holdId, heldPoints: existing, availableAfterHold: balances.get(input.tenantId) ?? 0 };
      }
      const cur = balances.get(input.tenantId) ?? 0;
      const minBal = input.allowOverdraft ? -PRIVATE_OVERDRAFT_LIMIT_POINTS : 0;
      if (cur - input.estimatedPoints < minBal) {
        throw AppError.insufficientCredits('算力积分不足，无法启动任务', { availablePoints: cur });
      }
      const next = cur - input.estimatedPoints;
      balances.set(input.tenantId, next);
      holds.set(key, input.estimatedPoints);
      return { holdId: input.holdId, heldPoints: input.estimatedPoints, availableAfterHold: next };
    },

    async commit(input) {
      const key = `${input.tenantId}:${input.holdId}`;
      const held = holds.get(key);
      if (held === undefined) {
        return { releasedPoints: 0, availableAfterCommit: balances.get(input.tenantId) ?? 0 };
      }
      const diff = held - input.actualPoints;
      const next = (balances.get(input.tenantId) ?? 0) + diff;
      balances.set(input.tenantId, next);
      holds.delete(key);
      return { releasedPoints: diff, availableAfterCommit: next };
    },

    async release(tenantId, holdId) {
      const key = `${tenantId}:${holdId}`;
      const held = holds.get(key) ?? 0;
      if (held > 0) {
        balances.set(tenantId, (balances.get(tenantId) ?? 0) + held);
        holds.delete(key);
      }
      return { releasedPoints: held };
    },

    async getAvailableBalance(tenantId) {
      return balances.get(tenantId) ?? 0;
    },
  };
}
