import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AppError,
  createLogger,
  IdFactory,
  JOB_DLQ_QUEUES,
  JOB_QUEUES,
} from '@lingshu/shared';
import {
  createBullMqQueueRegistry,
  createBullMqWorkerHost,
  createRedisClient,
  sanitizeBullMqJobId,
  type BullMqQueueRegistry,
  type BullMqWorkerHost,
  type JobHandler,
} from '../index.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

requireTestEnv({ redis: true });

const RAW_REDIS_URL = process.env.TEST_REDIS_URL;
// 使用独立 Redis DB /4，避免并行测试中其他套件 FLUSHDB 干扰
const REDIS_URL = (() => {
  const u = new URL(RAW_REDIS_URL!);
  u.pathname = '/4';
  return u.toString();
})();
const logger = createLogger('redis-bullmq-test', 'error');

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error(`waitFor 超时（${timeoutMs}ms）`);
}

describe('@lingshu/redis BullMQ 适配器与 DLQ 真 Redis 集成测试', () => {
  const testPrefix = `ls:bullmq:test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let registry: BullMqQueueRegistry;
  let workerHost: BullMqWorkerHost;
  let succeedCount = 0;
  let nonRetryableCount = 0;
  let retryableCount = 0;
  let replayTargetSucceed = false;
  const executedTenants = new Set<string>();
  let otherJobCount = 0;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    const probe = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    try {
      await assertTestPing(await probe.ping(), 'Redis');
    } finally {
      await probe.close();
    }
    registry = createBullMqQueueRegistry({
      redisUrl: REDIS_URL,
      logger,
      prefix: testPrefix,
      defaultAttempts: 2,
      defaultBackoffDelayMs: 50,
    });

    const handlers = new Map<string, JobHandler>([
      [
        'test.ok',
        async (ctx) => {
          succeedCount += 1;
          executedTenants.add(String(ctx.envelope.tenantId));
          return { ok: true, traceId: ctx.envelope.traceId };
        },
      ],
      [
        'test.other',
        async () => {
          otherJobCount += 1;
          return { ok: true };
        },
      ],
      [
        'test.non-retryable',
        async (ctx) => {
          if (ctx.envelope.triggerSource === 'dlq_replay') {
            replayTargetSucceed = true;
            return { replayed: true };
          }
          nonRetryableCount += 1;
          throw AppError.of({
            code: 'VALIDATION_FAILED',
            httpStatus: 422,
            message: '业务参数不可恢复错误',
            retryable: false,
          });
        },
      ],
      [
        'test.retryable',
        async () => {
          retryableCount += 1;
          throw new Error('模拟临时抖动错误');
        },
      ],
    ]);

    workerHost = createBullMqWorkerHost({
      redisUrl: REDIS_URL,
      queueRegistry: registry,
      logger,
      workers: [
        { queueName: JOB_QUEUES.SYSTEM_MAINTENANCE, concurrency: 2, handlers },
        { queueName: JOB_QUEUES.ASYNC_WORKLOAD, concurrency: 2, handlers: new Map() },
      ],
    });
    await workerHost.start();
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    await workerHost.close();
    await registry.close();

    // 清理本次测试命名空间在 Redis 中的全部残留键
    const cleaner = createRedisClient({ url: REDIS_URL, purpose: 'general', logger });
    try {
      const keys = await cleaner.client.keys(`${testPrefix}:*`);
      if (keys.length > 0) {
        await cleaner.client.del(...keys);
      }
    } finally {
      await cleaner.close();
    }
  });

  it('sanitizeBullMqJobId 应去除冒号并防止超长键截断碰撞', () => {
    expect(sanitizeBullMqJobId('simple_key-123')).toBe('simple_key-123');
    const withColon = sanitizeBullMqJobId('tenant:order:123');
    expect(withColon).not.toContain(':');

    const base = 'a'.repeat(80);
    const k1 = sanitizeBullMqJobId(`${base}_suffix_1`);
    const k2 = sanitizeBullMqJobId(`${base}_suffix_2`);
    expect(k1).not.toBe(k2);
    expect(k1).not.toContain(':');
  });

  it('入队强制校验 JobEnvelope 且相同 deliveryId 不重复执行', async () => {
    await expect(
      registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
        traceId: '' as never,
        tenantId: 'SYSTEM',
        idempotencyKey: 'bad_env',
        deliveryId: 'dlv_bad',
        triggerSource: 'manual',
        payload: {},
      }),
    ).rejects.toThrow();

    const key = `idem:${IdFactory.trace()}`;
    const deliveryId = `dlv_${IdFactory.trace()}`;
    const first = await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: key,
      deliveryId,
      triggerSource: 'manual',
      payload: { v: 1 },
    });
    const second = await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: key,
      deliveryId,
      triggerSource: 'manual',
      payload: { v: 1 },
    });
    expect(first.jobId).toBe(second.jobId);
    expect(second.deduplicated).toBe(true);
    expect(first.jobId).not.toContain(':');

    await expect(
      registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
        traceId: IdFactory.trace(),
        tenantId: 'SYSTEM',
        idempotencyKey: key,
        deliveryId,
        triggerSource: 'manual',
        payload: { v: 2 },
      }),
    ).rejects.toMatchObject({ code: 'JOB_DELIVERY_CONFLICT' });

    await waitFor(() => succeedCount >= 1);
    await new Promise((r) => setTimeout(r, 150));
    expect(succeedCount).toBe(1);
  });

  it('同一追踪和时间下并发写入仍区分输赢与异参冲突', async () => {
    for (const value of [1, 2]) {
      const envelope = {
        traceId: IdFactory.trace(), enqueuedAt: new Date().toISOString(), tenantId: 'SYSTEM' as const,
        idempotencyKey: IdFactory.trace(), deliveryId: IdFactory.trace(), triggerSource: 'manual' as const,
      };
      const results = await Promise.allSettled([1, value].map((v) =>
        registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', { ...envelope, payload: { v, optional: undefined } }, { delayMs: 60000 }),
      ));
      expect(results).toContainEqual(expect.objectContaining({ value: expect.objectContaining({ deduplicated: false }) }));
      if (value === 1) {
        expect(results).toContainEqual(expect.objectContaining({ value: expect.objectContaining({ deduplicated: true }) }));
      } else {
        expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'JOB_DELIVERY_CONFLICT' } });
      }
    }
  });

  it('AC-01/AC-02/AC-05：同 deliveryId 跨租户与跨任务都执行，129 长度入队前拒绝', async () => {
    const deliveryId = `dlv_scope_${IdFactory.trace()}`;
    const businessKey = `same_biz_${IdFactory.trace()}`;
    const tenantA = IdFactory.tenant();
    const tenantB = IdFactory.tenant();
    executedTenants.clear();
    otherJobCount = 0;
    await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      idempotencyKey: businessKey,
      deliveryId,
      triggerSource: 'manual',
      payload: { v: 1 },
    });
    await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: tenantB,
      idempotencyKey: businessKey,
      deliveryId,
      triggerSource: 'manual',
      payload: { v: 1 },
    });
    await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.other', {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      idempotencyKey: businessKey,
      deliveryId,
      triggerSource: 'manual',
      payload: { v: 1 },
    });
    await waitFor(() => executedTenants.has(tenantA) && executedTenants.has(tenantB) && otherJobCount >= 1);
    expect(executedTenants.has(tenantA)).toBe(true);
    expect(executedTenants.has(tenantB)).toBe(true);
    expect(otherJobCount).toBe(1);

    await expect(
      registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
        traceId: IdFactory.trace(),
        tenantId: tenantA,
        idempotencyKey: 'k'.repeat(129),
        deliveryId: 'd'.repeat(8),
        triggerSource: 'manual',
        payload: {},
      }),
    ).rejects.toThrow();
    await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      idempotencyKey: 'a',
      deliveryId: 'b',
      triggerSource: 'manual',
      payload: { len: 1 },
    });
    await registry.enqueue(JOB_QUEUES.SYSTEM_MAINTENANCE, 'test.ok', {
      traceId: IdFactory.trace(),
      tenantId: tenantA,
      idempotencyKey: 'k'.repeat(128),
      deliveryId: 'd'.repeat(128),
      triggerSource: 'manual',
      payload: { len: 128 },
    });
  });

  it('AC-20：缺 deliveryId 的坏信封进入 DLQ，不会 skipped', async () => {
    const queue = registry.getQueue(JOB_QUEUES.SYSTEM_MAINTENANCE);
    const raw = await queue.add('test.ok', {
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: `legacy_${IdFactory.trace()}`,
      triggerSource: 'manual',
      enqueuedAt: new Date().toISOString(),
      payload: {},
    });
    const dlq = registry.getDlqQueue(JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ);
    await waitFor(async () => {
      const jobs = await dlq.getJobs(['waiting', 'completed', 'failed'], 0, 50, true);
      return jobs.some((job) => (job.data as { sourceJobId?: string }).sourceJobId === String(raw.id));
    });
    const failed = await queue.getJob(String(raw.id));
    expect(failed).toBeTruthy();
  });

  it('AppError(retryable=false) 绝不重试直入 DLQ，且支持单条安全重放', async () => {
    const traceId = IdFactory.trace();
    await registry.enqueue(
      JOB_QUEUES.SYSTEM_MAINTENANCE,
      'test.non-retryable',
      {
        traceId,
        tenantId: 'SYSTEM',
        idempotencyKey: `nr_${traceId}`,
        deliveryId: `dlv_nr_${traceId}`,
        triggerSource: 'manual',
        payload: { test: true },
      },
      { attempts: 3, backoffDelayMs: 50 },
    );

    await waitFor(async () => {
      const dlq = await registry.listDlqJobs({
        sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
        page: 1,
        pageSize: 20,
      });
      return dlq.items.some((i) => i.sourceJobName === 'test.non-retryable');
    });

    // 确认仅执行了 1 次（未做无效重试）
    expect(nonRetryableCount).toBe(1);

    const dlqBefore = await registry.listDlqJobs({
      sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
      page: 1,
      pageSize: 20,
    });
    const target = dlqBefore.items.find((i) => i.sourceJobName === 'test.non-retryable');
    expect(target).toBeDefined();
    expect(target!.retryable).toBe(false);
    expect(target!.errorCode).toBe('VALIDATION_FAILED');
    expect(target!.originalEnvelope.traceId).toBe(traceId);

    // 重放 DLQ 任务并验证被 Worker 成功消费且 DLQ 记录已清理
    const replayed = await registry.replayDlqJob(
      JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ,
      target!.dlqJobId,
      { traceId: IdFactory.trace(), triggeredBy: 'usr_admin_test' },
    );
    expect(replayed.targetQueue).toBe(JOB_QUEUES.SYSTEM_MAINTENANCE);

    await waitFor(() => replayTargetSucceed);
    const dlqAfter = await registry.listDlqJobs({
      sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
      page: 1,
      pageSize: 20,
    });
    expect(dlqAfter.items.some((i) => i.dlqJobId === target!.dlqJobId)).toBe(false);
  });

  it('可重试错误按退避重试至上限后精确写入 DLQ 一次', async () => {
    const traceId = IdFactory.trace();
    await registry.enqueue(
      JOB_QUEUES.SYSTEM_MAINTENANCE,
      'test.retryable',
      {
        traceId,
        tenantId: 'SYSTEM',
        idempotencyKey: `rt_${traceId}`,
        deliveryId: `dlv_rt_${traceId}`,
        triggerSource: 'manual',
        payload: {},
      },
      { attempts: 2, backoffDelayMs: 50 },
    );

    await waitFor(async () => {
      const dlq = await registry.listDlqJobs({
        sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
        page: 1,
        pageSize: 20,
      });
      return dlq.items.some((i) => i.sourceJobName === 'test.retryable');
    });

    expect(retryableCount).toBe(2);
    const dlq = await registry.listDlqJobs({
      sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
      page: 1,
      pageSize: 20,
    });
    const matched = dlq.items.filter((i) => i.sourceJobName === 'test.retryable');
    expect(matched).toHaveLength(1);
    expect(matched[0]!.retryable).toBe(true);
    expect(matched[0]!.attemptsMade).toBe(2);
  });

  it('队列暂停/恢复、总览统计与 Scheduler 注册正常工作', async () => {
    await registry.pauseQueue(JOB_QUEUES.ASYNC_WORKLOAD);
    const overviewsPaused = await registry.listQueueOverviews();
    const asyncPaused = overviewsPaused.find((q) => q.queueName === JOB_QUEUES.ASYNC_WORKLOAD);
    expect(asyncPaused?.paused).toBe(true);

    await registry.resumeQueue(JOB_QUEUES.ASYNC_WORKLOAD);
    const overviewsResumed = await registry.listQueueOverviews();
    const asyncResumed = overviewsResumed.find((q) => q.queueName === JOB_QUEUES.ASYNC_WORKLOAD);
    expect(asyncResumed?.paused).toBe(false);

    await registry.upsertScheduler(JOB_QUEUES.SYSTEM_MAINTENANCE, {
      schedulerId: 'sched_test_cron',
      jobName: 'order.timeout-sweep',
      pattern: '0 4 * * *',
      tz: 'Asia/Shanghai',
      payload: {},
    });
    const schedulers = await registry.listSchedulers();
    const found = schedulers.find((s) => s.schedulerId === 'sched_test_cron');
    expect(found).toBeDefined();
    expect(found?.tz).toBe('Asia/Shanghai');
    expect(found?.pattern).toBe('0 4 * * *');
  });

  it('损坏的 DLQ 载荷重放应抛出标准 JOB_DLQ_REPLAY_FAILED 错误（P1-2）', async () => {
    const dlqQueue = registry.getDlqQueue(JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ);
    const brokenJob = await dlqQueue.add('dlq.broken', { broken: true });
    await expect(
      registry.replayDlqJob(
        JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ,
        String(brokenJob.id),
        { traceId: IdFactory.trace(), triggeredBy: 'usr_admin_test' },
      ),
    ).rejects.toMatchObject({
      code: 'JOB_DLQ_REPLAY_FAILED',
      httpStatus: 422,
    });
    await brokenJob.remove();
  });
});
