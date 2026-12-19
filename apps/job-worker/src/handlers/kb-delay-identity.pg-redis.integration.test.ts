import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  createLogger,
  IdFactory,
  JOB_DLQ_QUEUES,
  JOB_QUEUES,
  RedisKeys,
  type JobQueuePort,
  type TenantId,
} from '@lingshu/shared';
import { createDbPool, kbDocumentRepository, kbRepository, withPlatformAdminTransaction, withTenantTransaction, type DbPoolHandle } from '@lingshu/db';
import { createBullMqQueueRegistry, createBullMqWorkerHost, createRedisClient, type RedisHandle } from '@lingshu/redis';
import { KbIngestConcurrencyLimitedError } from '@lingshu/kb';
import { createKbWorkerHandlers } from './kb-handlers.js';
import { createProactiveRoutineExecuteHandler } from './proactive/execute.handler.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

describe('941 满槽延迟键不增长', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:kb-delay-941', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_delay941_${suffix}` as TenantId;
  const enqueued: Array<{ idempotencyKey: string; deliveryId: string }> = [];

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-delay-941' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      await redisHandle?.client.del(RedisKeys.kbIngestConcurrency(tenantId));
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
      });
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('AC-04：连续十次满槽延迟后业务键保持不变且投递身份每次更新', async () => {
    const kbId = IdFactory.kb();
    const docId = IdFactory.kbDocument();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbRepository.create(tx, tenantId, {
        id: kbId,
        name: '延迟库',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'emb.test',
        embeddingDimensions: 4,
        createdBy: IdFactory.user(),
      });
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docId,
        kbId,
        title: '延迟文档',
        sourceType: 'PLAIN_TEXT',
        sourceChannel: 'manual_upload',
        createdBy: IdFactory.user(),
      });
    });

    const jobQueue: JobQueuePort = {
      enqueue: vi.fn(async (_q, _n, envelope) => {
        enqueued.push({ idempotencyKey: envelope.idempotencyKey, deliveryId: envelope.deliveryId });
        return { jobId: `j_${enqueued.length}`, queueName: 'async_workload' as const, deduplicated: false };
      }),
      upsertScheduler: vi.fn(async () => undefined),
    };
    const handlers = createKbWorkerHandlers({
      db: dbHandle.db,
      jobQueue,
      kbIngestPipeline: {
        executeIngestJob: vi.fn(async () => {
          throw new KbIngestConcurrencyLimitedError(tenantId, 1);
        }),
        resettleReadyHolds: vi.fn(async () => ({ settled: 0 })),
      } as never,
      kbReindexService: { executeReindexJob: vi.fn() } as never,
    });

    const businessKey = 'k'.repeat(128);
    let deliveryId = `dlv_${IdFactory.trace()}`;
    for (let i = 0; i < 10; i += 1) {
      const result = await handlers.ingestDocument({
        jobId: `job_${i}`,
        jobName: ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
        queueName: JOB_QUEUES.ASYNC_WORKLOAD,
        attempt: 1,
        maxAttempts: 3,
        envelope: {
          traceId: IdFactory.trace(),
          tenantId,
          idempotencyKey: businessKey,
          deliveryId,
          triggerSource: 'event',
          enqueuedAt: new Date().toISOString(),
          payload: {
            tenantId,
            kbId,
            documentId: docId,
            targetVersion: 1,
            sourceType: 'PLAIN_TEXT',
          },
        },
        logger,
      });
      expect(result).toMatchObject({ deferred: true });
      deliveryId = enqueued[enqueued.length - 1]!.deliveryId;
    }
    expect(enqueued).toHaveLength(10);
    expect(new Set(enqueued.map((item) => item.idempotencyKey))).toEqual(new Set([businessKey]));
    expect(new Set(enqueued.map((item) => item.deliveryId)).size).toBe(10);
    expect(enqueued.every((item) => item.idempotencyKey.length === 128 && item.deliveryId.length <= 128)).toBe(true);

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.updateDocument(tx, tenantId, docId, { status: 'READY', activeVersion: 1 }),
    );
    await handlers.ingestDocument({
      jobId: 'job_ready',
      jobName: ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
      queueName: JOB_QUEUES.ASYNC_WORKLOAD,
      attempt: 1,
      maxAttempts: 3,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: businessKey,
        deliveryId: `dlv_ready_${suffix}`,
        triggerSource: 'event',
        enqueuedAt: new Date().toISOString(),
        payload: {
          tenantId,
          kbId,
          documentId: docId,
          targetVersion: 1,
          sourceType: 'PLAIN_TEXT',
        },
      },
      logger,
    });
    const ready = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantId, docId),
    );
    expect(ready?.status).toBe('READY');
    expect(ready?.activeVersion).toBe(1);

    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.updateDocument(tx, tenantId, docId, { status: 'PARSING', activeVersion: 0 }),
    );
    const parsingResult = await handlers.ingestDocument({
      jobId: 'job_parsing',
      jobName: ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
      queueName: JOB_QUEUES.ASYNC_WORKLOAD,
      attempt: 1,
      maxAttempts: 3,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: businessKey,
        deliveryId: `dlv_parsing_${suffix}`,
        triggerSource: 'event',
        enqueuedAt: new Date().toISOString(),
        payload: {
          tenantId,
          kbId,
          documentId: docId,
          targetVersion: 1,
          sourceType: 'PLAIN_TEXT',
        },
      },
      logger,
    });
    expect(parsingResult).toMatchObject({ deferred: true });
    const parsing = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantId, docId),
    );
    expect(parsing?.status).toBe('PARSING');
    expect(enqueued).toHaveLength(11);
  });

  it('AC-15：手动触发与死信重放使用新投递身份', async () => {
    const registry = createBullMqQueueRegistry({
      redisUrl: TEST_REDIS_URL!,
      logger,
      prefix: `ls:bullmq:t941_${suffix}`,
    });
    try {
      const first = await registry.triggerMaintenanceJob('order.timeout-sweep', {
        traceId: IdFactory.trace(),
        triggeredBy: 'usr_admin_941',
      });
      const second = await registry.triggerMaintenanceJob('order.timeout-sweep', {
        traceId: IdFactory.trace(),
        triggeredBy: 'usr_admin_941',
      });
      expect(first.jobId).not.toBe(second.jobId);

      const failing = createBullMqQueueRegistry({
        redisUrl: TEST_REDIS_URL!,
        logger,
        prefix: `ls:bullmq:t941_${suffix}`,
        defaultAttempts: 1,
      });
      const host = createBullMqWorkerHost({
        redisUrl: TEST_REDIS_URL!,
        queueRegistry: failing,
        logger,
        workers: [
          {
            queueName: JOB_QUEUES.SYSTEM_MAINTENANCE,
            concurrency: 1,
            handlers: new Map([
              [
                'order.timeout-sweep',
                async () => {
                  throw new Error('模拟守护任务失败进入死信');
                },
              ],
            ]),
          },
        ],
      });
      await host.start();
      try {
        await failing.triggerMaintenanceJob('order.timeout-sweep', {
          traceId: IdFactory.trace(),
          triggeredBy: 'usr_admin_941',
        });
        const deadline = Date.now() + 8_000;
        let dlqJobId = '';
        while (Date.now() < deadline && !dlqJobId) {
          const listed = await failing.listDlqJobs({
            sourceQueue: JOB_QUEUES.SYSTEM_MAINTENANCE,
            page: 1,
            pageSize: 20,
          });
          dlqJobId = listed.items[0]?.dlqJobId ?? '';
          if (!dlqJobId) await new Promise((r) => setTimeout(r, 50));
        }
        expect(dlqJobId).toBeTruthy();
        const replayed = await failing.replayDlqJob(JOB_DLQ_QUEUES.SYSTEM_MAINTENANCE_DLQ, dlqJobId, {
          traceId: IdFactory.trace(),
          triggeredBy: 'usr_admin_941',
        });
        expect(replayed.replayedJobId).toBeTruthy();
      } finally {
        await host.close();
        await failing.close();
      }
    } finally {
      const cleaner = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      try {
        const keys = await cleaner.client.keys(`ls:bullmq:t941_${suffix}:*`);
        if (keys.length > 0) await cleaner.client.del(...keys);
      } finally {
        await cleaner.close();
        await registry.close();
      }
    }
  });

  it('AC-14：主动托管连续重入十次后业务键保持不变', async () => {
    const keys: string[] = [];
    const deliveries: string[] = [];
    let remaining = 10;
    const handler = createProactiveRoutineExecuteHandler({
      executor: {
        executeScheduledRoutine: async () => {
          if (remaining > 0) {
            remaining -= 1;
            return { mode: 'CONCURRENCY_REQUEUE' as const, delayMs: 10 };
          }
          return { mode: 'EXECUTED' as const };
        },
      } as never,
      queuePort: {
        enqueue: async (_q, _n, envelope) => {
          keys.push(envelope.idempotencyKey);
          deliveries.push(envelope.deliveryId);
          return { jobId: `j_${keys.length}`, queueName: 'async_workload', deduplicated: false };
        },
        upsertScheduler: async () => undefined,
      },
    });
    const businessKey = 'p'.repeat(128);
    for (let i = 0; i < 10; i += 1) {
      const result = await handler({
        jobId: `job_p_${i}`,
        jobName: ASYNC_WORKLOAD_JOB_NAMES.PROACTIVE_ROUTINE_EXECUTE,
        queueName: JOB_QUEUES.ASYNC_WORKLOAD,
        attempt: 1,
        maxAttempts: 3,
        envelope: {
          traceId: IdFactory.trace(),
          tenantId,
          idempotencyKey: businessKey,
          deliveryId: `dlv_p_${i}`,
          triggerSource: 'schedule',
          enqueuedAt: new Date().toISOString(),
          payload: { tenantId, routineId: 'prt_941', windowKey: 'w1' },
        },
        logger,
      });
      expect(result).toMatchObject({ requeued: true });
    }
    expect(keys).toHaveLength(10);
    expect(new Set(keys)).toEqual(new Set([businessKey]));
    expect(new Set(deliveries).size).toBe(10);
  });

  it('AC-16：同一模型轮询任务再次投递会得到新的队列身份', async () => {
    const registry = createBullMqQueueRegistry({
      redisUrl: TEST_REDIS_URL!,
      logger,
      prefix: `ls:bullmq:t941p_${suffix}`,
    });
    try {
      const businessKey = `poll:maj_941_${suffix}`;
      const first = await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL, {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: businessKey,
        deliveryId: `dlv_poll_a_${suffix}`,
        triggerSource: 'event',
        payload: { jobId: `maj_941_${suffix}` },
      });
      const second = await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL, {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: businessKey,
        deliveryId: `dlv_poll_b_${suffix}`,
        triggerSource: 'event',
        payload: { jobId: `maj_941_${suffix}` },
      });
      expect(first.jobId).not.toBe(second.jobId);
      expect(first.deduplicated).toBe(false);
      expect(second.deduplicated).toBe(false);
    } finally {
      const cleaner = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      try {
        const keys = await cleaner.client.keys(`ls:bullmq:t941p_${suffix}:*`);
        if (keys.length > 0) await cleaner.client.del(...keys);
      } finally {
        await cleaner.close();
        await registry.close();
      }
    }
  });

  it('AC-21：两租户使用相同清理业务键时各自执行', async () => {
    const tenantB = `tn_delay941_b_${suffix}` as TenantId;
    const kbA = IdFactory.kb();
    const kbB = IdFactory.kb();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbRepository.create(tx, tenantId, {
        id: kbA,
        name: '清理库A',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'emb.test',
        embeddingDimensions: 4,
        createdBy: IdFactory.user(),
      }),
    );
    await withTenantTransaction(dbHandle.db, tenantB, (tx) =>
      kbRepository.create(tx, tenantB, {
        id: kbB,
        name: '清理库B',
        scope: 'TENANT_GLOBAL',
        status: 'ACTIVE',
        embeddingModelKey: 'emb.test',
        embeddingDimensions: 4,
        createdBy: IdFactory.user(),
      }),
    );
    await withTenantTransaction(dbHandle.db, tenantId, (tx) => kbRepository.softDelete(tx, tenantId, kbA));
    await withTenantTransaction(dbHandle.db, tenantB, (tx) => kbRepository.softDelete(tx, tenantB, kbB));

    const executed: string[] = [];
    const prefix = `ls:bullmq:t941c_${suffix}`;
    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix });
    const handlers = createKbWorkerHandlers({
      db: dbHandle.db,
      jobQueue: registry,
      kbIngestPipeline: { executeIngestJob: async () => undefined, resettleReadyHolds: async () => ({ settled: 0 }) } as never,
      kbReindexService: { executeReindexJob: async () => undefined } as never,
    });
    const host = createBullMqWorkerHost({
      redisUrl: TEST_REDIS_URL!,
      queueRegistry: registry,
      logger,
      workers: [
        {
          queueName: JOB_QUEUES.ASYNC_WORKLOAD,
          concurrency: 2,
          handlers: new Map([
            [
              ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED,
              async (ctx) => {
                const result = await handlers.cleanupDeleted(ctx);
                executed.push(String(ctx.envelope.tenantId));
                return result;
              },
            ],
          ]),
        },
      ],
    });
    await host.start();
    try {
      const sharedKey = 'kb.cleanup:shared-shape';
      await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: sharedKey,
        deliveryId: `dlv_clean_a_${suffix}`,
        triggerSource: 'event',
        payload: { tenantId, kbId: kbA },
      });
      await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, {
        traceId: IdFactory.trace(),
        tenantId: tenantB,
        idempotencyKey: sharedKey,
        deliveryId: `dlv_clean_b_${suffix}`,
        triggerSource: 'event',
        payload: { tenantId: tenantB, kbId: kbB },
      });
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline && executed.length < 2) {
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(executed.sort()).toEqual([tenantB, tenantId].sort());
    } finally {
      await host.close();
      await registry.close();
      const cleaner = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      try {
        const keys = await cleaner.client.keys(`${prefix}:*`);
        if (keys.length > 0) await cleaner.client.del(...keys);
      } finally {
        await cleaner.close();
      }
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantB}'`);
      });
    }
  });

  it('AC-20：测试队列排空后只留下带投递身份的新任务', async () => {
    const prefix = `ls:bullmq:t941d_${suffix}`;
    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix });
    try {
      const queue = registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
      await queue.add('kb.ingest-document', {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `legacy_${suffix}`,
        triggerSource: 'event',
        enqueuedAt: new Date().toISOString(),
        payload: { documentId: 'kbd_legacy' },
      });
      await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `kb.ingest:kbd_new:v1`,
        deliveryId: `dlv_keep_${suffix}`,
        triggerSource: 'event',
        payload: { documentId: 'kbd_new' },
      });
      const script = fileURLToPath(new URL('../../../../scripts/drain-legacy-jobs.mjs', import.meta.url));
      await new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [script], {
          env: {
            ...process.env,
            TEST_DATABASE_URL: TEST_DB_URL,
            TEST_REDIS_URL: TEST_REDIS_URL,
            BULLMQ_PREFIX: prefix,
            DRAIN_QUEUE_ONLY: '1',
            DRAIN_ACTIVE_WAIT_MS: '2000',
          },
        });
        child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`drain exit ${code}`))));
        child.on('error', reject);
      });
      const leftover = await queue.getJobs(['waiting', 'delayed', 'failed', 'completed'], 0, 50, true);
      expect(leftover.some((job) => !(job.data as { deliveryId?: string }).deliveryId)).toBe(false);
      expect(leftover.some((job) => (job.data as { deliveryId?: string }).deliveryId === `dlv_keep_${suffix}`)).toBe(true);
    } finally {
      await registry.close();
      const cleaner = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      try {
        const keys = await cleaner.client.keys(`${prefix}:*`);
        if (keys.length > 0) await cleaner.client.del(...keys);
      } finally {
        await cleaner.close();
      }
    }
  });
});
