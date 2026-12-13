/**
 * Agent 运行时分布式协调原子 Lua 脚本集合（L1+L2：队列与写锁已全部迁移至 PG agent_turns，
 * Redis 仅保留租户级并发槽限流租约）
 */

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

/** LUA_RENEW_CONCURRENCY_SLOT：续期租户并发槽租约（PG 租约由 agent_turns.lease_expires_at 独立维护） */
export const LUA_RENEW_CONCURRENCY_SLOT = `
redis.call('ZADD', KEYS[1], tonumber(ARGV[2]), ARGV[1])
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[3]) * 4)
return 1
`;
