/**
 * Agent 运行时分布式协调原子 Lua 脚本集合（H-15 拆出以保持协调器文件 ≤ 300 行）
 */

/**
 * LUA_ACQUIRE_OR_ENQUEUE（含排队幂等去重）：
 * KEYS[1] = ls:{tenantId}:agent:sess_active:{sessionId}
 * KEYS[2] = ls:{tenantId}:agent:sess_queue:{sessionId}
 * KEYS[3] = ls:{tenantId}:idem:agent_msg:{idempotencyKey}
 */
export const LUA_ACQUIRE_OR_ENQUEUE = `
local active = redis.call('GET', KEYS[1])
if not active then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
  return { 'DISPATCH', ARGV[1] }
end

if ARGV[3] == 'REJECT' then
  return { 'BUSY', active }
end

local dedupOk = redis.call('SET', KEYS[3], active, 'PX', tonumber(ARGV[6]), 'NX')
if not dedupOk then
  local curLen = redis.call('LLEN', KEYS[2])
  return { 'QUEUED_DUPLICATE', active, tostring(curLen) }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen >= tonumber(ARGV[4]) then
  redis.call('DEL', KEYS[3])
  return { 'QUEUE_FULL', active }
end

local newLen = redis.call('RPUSH', KEYS[2], ARGV[5])
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[6]))
return { 'QUEUED', active, tostring(newLen) }
`;

/** LUA_FINISH_OR_DEQUEUE：原子校验写锁归属并在队列非空时原地将写锁交接给 nextRunId */
export const LUA_FINISH_OR_DEQUEUE = `
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then
  return { 'LOCK_MISMATCH' }
end

if ARGV[4] == '1' then
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[1])
  return { 'RELEASED' }
end

local qlen = redis.call('LLEN', KEYS[2])
if qlen > 0 then
  local items = redis.call('LRANGE', KEYS[2], 0, -1)
  redis.call('DEL', KEYS[2])
  redis.call('SET', KEYS[1], ARGV[2], 'PX', tonumber(ARGV[3]))
  local res = { 'COALESCE_NEXT', ARGV[2] }
  for i = 1, #items do
    res[#res + 1] = items[i]
  end
  return res
end

redis.call('DEL', KEYS[1])
return { 'RELEASED' }
`;

/** LUA_ACQUIRE_CONCURRENCY：租户级 ZSET 并发槽（自动清理过期僵尸槽） */
export const LUA_ACQUIRE_CONCURRENCY = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[2]))
local current = redis.call('ZCARD', KEYS[1])
if current >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], tonumber(ARGV[2]) + tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 4)
return 1
`;

/** LUA_SWAP_CONCURRENCY：Coalesce 原地切换 runId，不额外占槽且防插队 */
export const LUA_SWAP_CONCURRENCY = `
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[1], tonumber(ARGV[3]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[4]) * 4)
return 1
`;

/** LUA_RENEW_LOCK_AND_CONCURRENCY：Watchdog 同步续期会话写锁与租户并发槽，若写锁已易主返回 0 */
export const LUA_RENEW_LOCK_AND_CONCURRENCY = `
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then
  return 0
end
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[2]))
redis.call('ZADD', KEYS[2], tonumber(ARGV[3]), ARGV[1])
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[2]) * 4)
return 1
`;

/** LUA_RELEASE_LOCK_IF_OWNER：原子比较并删除会话写锁，消除 TOCTOU 误删窗口 */
export const LUA_RELEASE_LOCK_IF_OWNER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;
