import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import { createLogger, IdFactory, RedisKeys, type FileId, type TenantId, type UserId } from '@lingshu/shared';
import { coalesceQueuedMessages, type QueuedMessagePayload } from './coalesce.js';
import { createRedisAgentCoordinator, type RedisAgentCoordinator } from './redis-coordinator.js';

const REDIS_URL = process.env['TEST_REDIS_URL'] ?? 'redis://localhost:6379/0';

describe('RedisAgentCoordinator real Redis Lua integration (T4 / AC-02 / AC-03 / F-02 / F-06)', () => {
  let redisHandle: RedisHandle;
  let redis: Redis;
  let coordinator: RedisAgentCoordinator;
  const tenantId = IdFactory.tenant();
  const userId = IdFactory.user();
  const cleanupKeys: string[] = [];

  beforeAll(async () => {
    const logger = createLogger('test-redis-coordinator');
    redisHandle = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    redis = redisHandle.client;
    await redisHandle.ping();
    coordinator = createRedisAgentCoordinator(redis);
  });

  afterAll(async () => {
    if (cleanupKeys.length > 0) {
      await redis.del(...cleanupKeys);
    }
    const pattern = `ls:${tenantId}:*`;
    const leftover = await redis.keys(pattern);
    if (leftover.length > 0) {
      await redis.del(...leftover);
    }
    await redisHandle.close();
  });

  function makePayload(content: string, idempotencyKey: string, thinkingMode: 'AUTO' | 'DEEP' = 'AUTO'): QueuedMessagePayload {
    return {
      idempotencyKey,
      triggeredBy: userId as UserId,
      traceId: IdFactory.trace(),
      content,
      fileIds: [],
      thinkingMode,
      enqueuedAtIso: new Date().toISOString(),
    };
  }

  it('acquires lock, deduplicates queued idempotencyKey (F-06), enforces queue cap 5, and atomically coalesces on finish', async () => {
    const sessionId = IdFactory.session();
    const run1 = IdFactory.agentRun();
    const run2 = IdFactory.agentRun();
    cleanupKeys.push(
      RedisKeys.agentSessionActive(tenantId, sessionId),
      RedisKeys.agentSessionQueue(tenantId, sessionId),
    );

    const first = await coordinator.acquireOrEnqueue({
      tenantId,
      sessionId,
      candidateRunId: run1,
      policy: 'QUEUE_COALESCE',
      payload: makePayload('消息0', 'idem-0'),
    });
    expect(first).toEqual({ outcome: 'DISPATCH', runId: run1 });

    // REJECT policy returns BUSY
    const rejected = await coordinator.acquireOrEnqueue({
      tenantId,
      sessionId,
      candidateRunId: IdFactory.agentRun(),
      policy: 'REJECT',
      payload: makePayload('拒绝消息', 'idem-reject'),
    });
    expect(rejected).toEqual({ outcome: 'BUSY', activeRunId: run1 });

    // Enqueue 5 messages + 1 duplicate idempotencyKey retry
    for (let i = 1; i <= 5; i += 1) {
      const q = await coordinator.acquireOrEnqueue({
        tenantId,
        sessionId,
        candidateRunId: IdFactory.agentRun(),
        policy: 'QUEUE_COALESCE',
        payload: makePayload(`消息${i}`, `idem-${i}`, i === 3 ? 'DEEP' : 'AUTO'),
      });
      expect(q).toEqual({ outcome: 'QUEUED', activeRunId: run1, queuePosition: i });
    }

    // F-06: duplicate idempotencyKey retry does not enqueue again or trigger QUEUE_FULL
    const dup = await coordinator.acquireOrEnqueue({
      tenantId,
      sessionId,
      candidateRunId: IdFactory.agentRun(),
      policy: 'QUEUE_COALESCE',
      payload: makePayload('消息2重试', 'idem-2'),
    });
    expect(dup.outcome).toBe('QUEUED_DUPLICATE');
    if (dup.outcome === 'QUEUED_DUPLICATE') {
      expect(dup.activeRunId).toBe(run1);
    }

    // 6th distinct message hits QUEUE_FULL
    const full = await coordinator.acquireOrEnqueue({
      tenantId,
      sessionId,
      candidateRunId: IdFactory.agentRun(),
      policy: 'QUEUE_COALESCE',
      payload: makePayload('消息6', 'idem-6'),
    });
    expect(full).toEqual({ outcome: 'QUEUE_FULL', activeRunId: run1 });

    // Atomic finish hands over lock to run2 and returns all 5 queued items
    const finish = await coordinator.finishOrDequeue({
      tenantId,
      sessionId,
      currentRunId: run1,
      nextRunId: run2,
    });
    expect(finish.outcome).toBe('COALESCE_NEXT');
    if (finish.outcome === 'COALESCE_NEXT') {
      expect(finish.nextRunId).toBe(run2);
      expect(finish.items).toHaveLength(5);
      const coalesced = coalesceQueuedMessages(run1, run2, finish.items);
      expect(coalesced.coalescedMessageCount).toBe(5);
      expect(coalesced.thinkingMode).toBe('DEEP');
      expect(coalesced.content).toBe('消息1\n消息2\n消息3\n消息4\n消息5');
      expect(coalesced.idempotencyKey).toBe(`coalesce:${run1}:${run2}`);
    }

    // Lock is now held by run2
    expect(await coordinator.verifySessionLockOwner(tenantId, sessionId, run2)).toBe(true);
    const released = await coordinator.finishOrDequeue({
      tenantId,
      sessionId,
      currentRunId: run2,
      nextRunId: IdFactory.agentRun(),
    });
    expect(released).toEqual({ outcome: 'RELEASED' });
  });

  it('enforces tenant ZSET concurrency limit, cleans zombie slots, swaps on coalesce, and clears queue on cancel', async () => {
    const t2: TenantId = IdFactory.tenant();
    const s2 = IdFactory.session();
    const r1 = IdFactory.agentRun();
    const r2 = IdFactory.agentRun();
    const r3 = IdFactory.agentRun();
    const now = Date.now();

    try {
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r1, limit: 2, leaseMs: 1000, nowMs: now })).toBe(true);
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r2, limit: 2, leaseMs: 1000, nowMs: now })).toBe(true);
      expect(await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r3, limit: 2, leaseMs: 1000, nowMs: now })).toBe(false);

      // Zombie cleanup after lease expires
      expect(
        await coordinator.acquireConcurrencySlot({ tenantId: t2, runId: r3, limit: 2, leaseMs: 5000, nowMs: now + 2000 }),
      ).toBe(true);

      // Swap r3 -> r2
      await coordinator.swapConcurrencySlot({ tenantId: t2, oldRunId: r3, nextRunId: r2, leaseMs: 5000, nowMs: now + 2000 });
      await coordinator.releaseConcurrencySlot(t2, r2);

      // Cancel clears queued messages and sets cancel key
      await coordinator.acquireOrEnqueue({
        tenantId: t2,
        sessionId: s2,
        candidateRunId: r1,
        policy: 'QUEUE_COALESCE',
        payload: makePayload('首条', 'c-1'),
      });
      await coordinator.acquireOrEnqueue({
        tenantId: t2,
        sessionId: s2,
        candidateRunId: r2,
        policy: 'QUEUE_COALESCE',
        payload: makePayload('排队待取消', 'c-2'),
      });
      await coordinator.requestCancel({ tenantId: t2, sessionId: s2, runId: r1 });
      expect(await coordinator.isCancelled(t2, r1)).toBe(true);

      const abortFinish = await coordinator.finishOrDequeue({
        tenantId: t2,
        sessionId: s2,
        currentRunId: r1,
        nextRunId: r3,
        skipDequeue: true,
      });
      expect(abortFinish).toEqual({ outcome: 'RELEASED' });
    } finally {
      const keys = await redis.keys(`ls:${t2}:*`);
      if (keys.length > 0) await redis.del(...keys);
    }
  });

  it('授权续跑独占原子交接，沿用 OAuth 回调返回的运行 ID', async () => {
    const sessionId = IdFactory.session();
    const original = IdFactory.agentRun();
    const resumed = IdFactory.agentRun();
    const queued = { tenantId, sessionId, policy: 'QUEUE_COALESCE' as const };
    await coordinator.acquireOrEnqueue({
      ...queued, candidateRunId: original, payload: makePayload('开始授权', 'auth-original'),
    });
    const authPayload = {
      ...makePayload('', 'auth-resume'), kind: 'AUTH_RESUME' as const, resumeRunId: resumed,
    };
    const auth = await coordinator.acquireOrEnqueue({
      ...queued, candidateRunId: resumed, payload: authPayload,
    });
    expect(auth.outcome).toBe('QUEUED');
    await coordinator.acquireOrEnqueue({
      ...queued, candidateRunId: IdFactory.agentRun(), payload: makePayload('后续消息', 'auth-after'),
    });
    const handoff = await coordinator.finishOrDequeue({
      tenantId, sessionId, currentRunId: original, nextRunId: IdFactory.agentRun(),
    });
    expect(handoff).toEqual({ outcome: 'COALESCE_NEXT', nextRunId: resumed, items: [authPayload] });
    expect(await coordinator.verifySessionLockOwner(tenantId, sessionId, resumed)).toBe(true);
    const next = IdFactory.agentRun();
    const after = await coordinator.finishOrDequeue({
      tenantId, sessionId, currentRunId: resumed, nextRunId: next,
    });
    expect(after).toMatchObject({ outcome: 'COALESCE_NEXT', nextRunId: next, items: [{ content: '后续消息' }] });
  });

  it('保留排队消息显式的连接器范围，并取交集防止合并放宽屏蔽', () => {
    const first = IdFactory.agentRun();
    const next = IdFactory.agentRun();
    const a = { ...makePayload('A', 'scope-a'), selectedConnectorIds: ['conn_alpha', 'conn_shared'] };
    const b = { ...makePayload('B', 'scope-b'), selectedConnectorIds: ['conn_beta', 'conn_shared'] };
    const automatic = makePayload('C', 'scope-c');
    expect(coalesceQueuedMessages(first, next, [automatic, a, b]).selectedConnectorIds).toEqual(['conn_shared']);
    expect(coalesceQueuedMessages(first, next, [a, { ...b, selectedConnectorIds: [] }]).selectedConnectorIds).toEqual([]);
    expect(coalesceQueuedMessages(first, next, [automatic]).selectedConnectorIds).toBeUndefined();
  });

  it('deduplicates fileIds in coalesceQueuedMessages', () => {
    const f1 = IdFactory.file() as FileId;
    const f2 = IdFactory.file() as FileId;
    const r1 = IdFactory.agentRun();
    const r2 = IdFactory.agentRun();
    const res = coalesceQueuedMessages(r1, r2, [
      { ...makePayload('A', 'k1'), fileIds: [f1, f2] },
      { ...makePayload('B', 'k2'), fileIds: [f2] },
    ]);
    expect(res.fileIds).toEqual([f1, f2]);
  });
});
