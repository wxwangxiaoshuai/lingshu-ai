import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Logger } from '@lingshu/shared';
import { TEST_RUN_STALE_MS, assertTestRunId } from '@lingshu/shared/test-env';
import { createRedisLock } from './lock.js';
import { canDeleteRedisKey, canUsePrefix } from './test-run-predicate.js';

const SWEEP_LOCK = 'test_run:sweep';
const HEARTBEAT_MS = 30_000;
const SWEEP_LOCK_TTL_MS = 30_000;

export interface TestRunReclaimInput {
  readonly runId: string;
  readonly tenantIds: readonly string[];
  readonly userIds: readonly string[];
}

export interface CreateTestRunOptions {
  /** 拟定心跳超时。测试可改小，生产测试路径保持 15 分钟。 */
  readonly staleMs?: number;
  /** 只用于把心跳写成过去的时间，不替换 Redis。 */
  readonly now?: () => number;
  readonly reclaimMarkedPg?: (input: TestRunReclaimInput) => Promise<void>;
  readonly logger?: Logger;
}

export interface TestRun {
  readonly runId: string;
  trackTenant(tenantId: string): Promise<void>;
  trackUser(userId: string): Promise<void>;
  trackRedisKey(key: string): Promise<void>;
  trackPrefix(prefix: string): Promise<void>;
  /** 删掉本次已登记且已打标的业务键，运行记录保留。用于模拟热键被驱逐。 */
  clearTrackedKeys(): Promise<void>;
  finish(): Promise<void>;
}

export function testRunRedisKeys(runId: string) {
  const root = `ls:sys:test_run:${runId}`;
  return {
    index: 'ls:sys:test_run:index',
    record: root,
    tenants: `${root}:tenants`,
    users: `${root}:users`,
    keys: `${root}:keys`,
    marks: `${root}:marks`,
    prefixes: `${root}:prefixes`,
  };
}

async function literalKeysStartingWith(redis: Redis, prefix: string): Promise<string[]> {
  // 不把前缀交给 Redis 通配。前缀里即使混入特殊字符，也只按字面开头过滤。
  const found: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'COUNT', 200);
    cursor = next;
    for (const key of keys) {
      if (key.startsWith(prefix)) found.push(key);
    }
  } while (cursor !== '0');
  return found;
}

async function deleteMarkedKeys(redis: Redis, runId: string): Promise<void> {
  const names = testRunRedisKeys(runId);
  const registry = await redis.smembers(names.keys);
  const marks = new Set(await redis.smembers(names.marks));
  for (const key of registry) {
    if (!canDeleteRedisKey({ key, inRegistry: true, inMarks: marks.has(key) })) continue;
    await redis.del(key);
  }
  const prefixes = await redis.smembers(names.prefixes);
  for (const prefix of prefixes) {
    if (!canUsePrefix(runId, prefix)) continue;
    for (const key of await literalKeysStartingWith(redis, prefix)) {
      if (!key.startsWith(prefix)) continue;
      if (!canDeleteRedisKey({ key, inRegistry: true, inMarks: true })) continue;
      await redis.del(key);
    }
  }
}

/** finish 与超时清扫共用的删除过程。清扫不得另写一套。 */
export async function deleteRun(
  redis: Redis,
  runId: string,
  reclaimMarkedPg?: (input: TestRunReclaimInput) => Promise<void>,
): Promise<void> {
  const names = testRunRedisKeys(runId);
  const tenantIds = await redis.smembers(names.tenants);
  const userIds = await redis.smembers(names.users);
  await deleteMarkedKeys(redis, runId);
  if (reclaimMarkedPg) await reclaimMarkedPg({ runId, tenantIds, userIds });
}

async function retireRun(
  redis: Redis,
  runId: string,
  reclaimMarkedPg?: (input: TestRunReclaimInput) => Promise<void>,
): Promise<void> {
  const names = testRunRedisKeys(runId);
  await deleteRun(redis, runId, reclaimMarkedPg);
  await redis.hset(names.record, 'closed', '1');
  await redis.del(names.tenants, names.users, names.keys, names.marks, names.prefixes);
  await redis.srem(names.index, runId);
}

async function sweepStaleRuns(
  redis: Redis,
  clock: () => number,
  staleMs: number,
  reclaimMarkedPg: CreateTestRunOptions['reclaimMarkedPg'],
  logger?: Logger,
): Promise<void> {
  const lock = createRedisLock(redis, logger);
  const handle = await lock.acquire({
    target: { scope: 'system', resource: SWEEP_LOCK },
    ttlMs: SWEEP_LOCK_TTL_MS,
    waitTimeoutMs: 0,
  });
  // 抢不到就跳过这一轮。锁约到期后的下一次启动再清。
  if (!handle) return;
  try {
    const index = testRunRedisKeys('placeholder').index;
    for (const runId of await redis.smembers(index)) {
      const names = testRunRedisKeys(runId);
      const closed = await redis.hget(names.record, 'closed');
      if (closed === '1') {
        await redis.srem(index, runId);
        continue;
      }
      const heartbeat = Number(await redis.hget(names.record, 'heartbeatAt'));
      const stale = !Number.isFinite(heartbeat) || clock() - heartbeat >= staleMs;
      if (!stale) continue;
      await retireRun(redis, runId, reclaimMarkedPg);
    }
  } finally {
    await handle.release();
  }
}

export async function createTestRun(redis: Redis, options: CreateTestRunOptions = {}): Promise<TestRun> {
  const runId = randomUUID();
  assertTestRunId(runId);
  const clock = options.now ?? (() => Date.now());
  const staleMs = options.staleMs ?? TEST_RUN_STALE_MS;
  const names = testRunRedisKeys(runId);
  await sweepStaleRuns(redis, clock, staleMs, options.reclaimMarkedPg, options.logger);
  await redis.hset(names.record, 'heartbeatAt', String(clock()), 'closed', '0');
  await redis.sadd(names.index, runId);
  const timer = setInterval(() => {
    void redis.hset(names.record, 'heartbeatAt', String(clock())).catch((err: unknown) => {
      const errName = err instanceof Error ? err.name : 'unknown';
      options.logger?.warn({ errName, runId }, '测试运行心跳刷新失败');
    });
  }, HEARTBEAT_MS);
  timer.unref();
  let finished = false;

  const ensureOpen = () => {
    if (finished) throw new Error('测试运行已结束');
  };

  return {
    runId,
    async trackTenant(tenantId) {
      ensureOpen();
      await redis.sadd(names.tenants, tenantId);
    },
    async trackUser(userId) {
      ensureOpen();
      await redis.sadd(names.users, userId);
    },
    async trackRedisKey(key) {
      ensureOpen();
      await redis.sadd(names.keys, key);
      await redis.sadd(names.marks, key);
    },
    async trackPrefix(prefix) {
      ensureOpen();
      if (!canUsePrefix(runId, prefix)) return;
      await redis.sadd(names.prefixes, prefix);
    },
    async clearTrackedKeys() {
      ensureOpen();
      await deleteMarkedKeys(redis, runId);
      await redis.del(names.keys, names.marks);
    },
    async finish() {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      await retireRun(redis, runId, options.reclaimMarkedPg);
    },
  };
}
