import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  createLogger,
  IdFactory,
  JOB_QUEUES,
  type KbDocumentId,
  type KbId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  kbDocumentRepository,
  kbReplayRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createBullMqQueueRegistry, createBullMqWorkerHost, createRedisClient, type RedisHandle } from '@lingshu/redis';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import {
  acquireKbIngestSlot,
  createJiebaTokenizer,
  createKbIngestPipeline,
  createKbManagementService,
  createKbSearchService,
} from '@lingshu/kb';
import { createKbWorkerHandlers } from './kb-handlers.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

function makeUnitVector(dim: number, seed: number): number[] {
  const vec = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

describe('941 满槽放行与失败重跑真机消费', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:kb-941-delay-release', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_delayrel941_${suffix}` as TenantId;
  const userId = `usr_delayrel941_${suffix}` as UserId;
  const prefix = `ls:bullmq:t941rel_${suffix}`;
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
    entitlements: { planCode: 'TRIAL', kbIngestConcurrency: 1 },
  };

  const fakeMetering = {
    estimateAndHold: vi.fn(async () => ({
      holdId: IdFactory.hold(),
      meterKey: 'kb.ingest',
      rateCardVersion: 1,
      estimatedPoints: 6,
      estimatedCostCnyMicros: 1000,
      expiresAt: new Date(Date.now() + 300_000),
      netAvailableAfterHold: 994,
      replayed: false,
    })),
    settleAggregatedCommit: vi.fn(async (_c, input) => ({
      settledMode: 'COMMITTED' as const,
      holdId: input.holdId,
      actualPoints: input.actualPoints,
      costCnyMicros: input.costCnyMicros,
      revenueCnyMicros: 0,
      rateCardVersion: 1,
      isOffPeak: false,
      replayed: false,
    })),
    releaseHold: vi.fn(async (_c, input) => ({ holdId: input.holdId, status: 'RELEASED' as const, replayed: false })),
    renewHold: vi.fn(async (_c, input) => ({ holdId: input.holdId, status: 'HELD' as const, renewed: true })),
  } as unknown as MeteringService;

  const fakeModelRuntime = {
    embedding: {
      embedBatch: vi.fn(async (_c, req) => ({
        vectors: req.texts.map((t: string) => makeUnitVector(req.dimensions ?? 1024, t.length)),
        dimensions: req.dimensions ?? 1024,
        batchCount: req.texts.length,
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'emb.test',
          protocol: 'embedding_openai' as const,
          usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 5,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 1, costCnyMicros: 100 },
      })),
    },
    rerank: {
      rerank: vi.fn(async (_c, req) => ({
        results: req.documents.map((_doc: string, index: number) => ({ index, relevanceScore: 0.9, relevanceBps: 9000 })),
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'rerank.test',
          protocol: 'rerank_standard' as const,
          usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 4,
          attempts: [],
        },
        billingSummary: { billingMode: 'CREDIT_HOLD_COMMIT' as const, points: 1, costCnyMicros: 50 },
      })),
    },
    moderation: {
      check: vi.fn(async () => ({
        decision: 'pass',
        categories: [],
        reasonSummary: '通过',
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'mod.test',
          protocol: 'moderation_aliyun' as const,
          usage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 3,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 1, costCnyMicros: 50 },
      })),
    },
  } as unknown as ModelRuntimeClient;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-941-delay-release' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`INSERT INTO tenants (id, name, status) VALUES ('${tenantId}', '941延迟库_${suffix}', 'ACTIVE')`);
    });
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        await tx.execute(`DELETE FROM kb_search_logs WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
        await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
      });
      const keys = await redisHandle.client.keys(`${prefix}:*`);
      const tenantKeys = await redisHandle.client.keys(`ls:${tenantId}:*`);
      const all = [...keys, ...tenantKeys];
      if (all.length > 0) await redisHandle.client.del(...all);
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  async function seedPlainDoc(phrase: string) {
    const tokenizer = createJiebaTokenizer();
    const mgmt = createKbManagementService({
      db: dbHandle.db,
      jobQueue: { enqueue: vi.fn(async () => ({ jobId: 'j', queueName: 'async_workload' as const, deduplicated: false })), upsertScheduler: vi.fn(async () => undefined) },
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      tokenizer,
      logger,
    });
    const kb = await mgmt.createMerchantKb(ctx, { name: `延迟库_${phrase.slice(-6)}`, scope: 'TENANT_GLOBAL' });
    const doc = await mgmt.submitDocument(ctx, kb.id as KbId, {
      title: phrase,
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: `# 手册\n${phrase}`,
      duplicatePolicy: 'REJECT',
    });
    return { mgmt, kbId: kb.id as KbId, docId: doc.id as KbDocumentId, tokenizer };
  }

  it('AC-04：真实队列连续十次满槽延迟后放行，最终只成功一次', async () => {
    const phrase = `满槽放行句_${suffix}`;
    const { docId, kbId, tokenizer } = await seedPlainDoc(phrase);
    const ingest = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix });
    const handlers = createKbWorkerHandlers({
      db: dbHandle.db,
      jobQueue: registry,
      kbIngestPipeline: ingest,
      kbReindexService: { executeReindexJob: async () => undefined } as never,
    });
    const occupied = await acquireKbIngestSlot(redisHandle.client, ctx, `occupy_${suffix}`);
    await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
      traceId: IdFactory.trace(),
      tenantId,
      idempotencyKey: 'k'.repeat(128),
      deliveryId: `dlv_slot0_${suffix}`,
      triggerSource: 'event',
      payload: { tenantId, kbId, documentId: docId, targetVersion: 1, sourceType: 'PLAIN_TEXT' },
    });
    const host = createBullMqWorkerHost({
      redisUrl: TEST_REDIS_URL!,
      queueRegistry: registry,
      logger,
      workers: [{ queueName: JOB_QUEUES.ASYNC_WORKLOAD, concurrency: 1, handlers: new Map([[ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, handlers.ingestDocument]]) }],
    });
    await host.start();
    try {
      const queue = registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
      const seen = new Set<string>();
      const delayDeadline = Date.now() + 70_000;
      while (Date.now() < delayDeadline && seen.size < 11) {
        const jobs = await queue.getJobs(['waiting', 'delayed', 'active', 'completed', 'failed'], 0, 50, true);
        for (const job of jobs) {
          const deliveryId = (job.data as { deliveryId?: string }).deliveryId;
          if (deliveryId) seen.add(deliveryId);
        }
        if (seen.size < 11) await new Promise((r) => setTimeout(r, 200));
      }
      expect(seen.size).toBeGreaterThanOrEqual(11);
      expect([...seen].every((id) => id.length <= 128)).toBe(true);
      await occupied.release();
      const readyDeadline = Date.now() + 20_000;
      let ready = false;
      while (Date.now() < readyDeadline && !ready) {
        const current = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, tenantId, docId),
        );
        ready = current?.status === 'READY' && current.activeVersion === 1;
        if (!ready) await new Promise((r) => setTimeout(r, 100));
      }
      expect(ready).toBe(true);
      const search = createKbSearchService({ db: dbHandle.db, modelRuntime: fakeModelRuntime, tokenizer, logger });
      const hits = await search.search(ctx, { query: phrase, callerSource: 'agent_chat', topK: 5 });
      expect(hits.hits.filter((h) => h.content.includes(phrase))).toHaveLength(1);
    } finally {
      await occupied.release().catch(() => undefined);
      await host.close();
      await registry.close();
    }
  }, 90_000);

  it('AC-06：失败任务仍保留时重跑会被 Worker 再次消费', async () => {
    const phrase = `失败重跑句_${suffix}`;
    const { mgmt, docId, kbId, tokenizer } = await seedPlainDoc(phrase);
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbReplayRepository.deleteByDocument(tx, tenantId, docId),
    );
    const ingest = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    const registry = createBullMqQueueRegistry({ redisUrl: TEST_REDIS_URL!, logger, prefix: `${prefix}_retry` });
    const handlers = createKbWorkerHandlers({
      db: dbHandle.db,
      jobQueue: registry,
      kbIngestPipeline: ingest,
      kbReindexService: { executeReindexJob: async () => undefined } as never,
    });
    await registry.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
      traceId: IdFactory.trace(),
      tenantId,
      idempotencyKey: `kb.ingest:${docId}:v1`,
      deliveryId: `dlv_fail_${suffix}`,
      triggerSource: 'event',
      payload: { tenantId, kbId, documentId: docId, targetVersion: 1, sourceType: 'PLAIN_TEXT' },
    });
    const host = createBullMqWorkerHost({
      redisUrl: TEST_REDIS_URL!,
      queueRegistry: registry,
      logger,
      workers: [{ queueName: JOB_QUEUES.ASYNC_WORKLOAD, concurrency: 1, handlers: new Map([[ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, handlers.ingestDocument]]) }],
    });
    await host.start();
    try {
      const failDeadline = Date.now() + 15_000;
      let failed = false;
      while (Date.now() < failDeadline && !failed) {
        const current = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, tenantId, docId),
        );
        failed = current?.status === 'FAILED';
        if (!failed) await new Promise((r) => setTimeout(r, 100));
      }
      expect(failed).toBe(true);
      const queue = registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
      const retainedJobs = await queue.getJobs(['failed', 'completed'], 0, 20, true);
      expect(retainedJobs.length).toBeGreaterThan(0);
      await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        kbReplayRepository.upsert(tx, tenantId, {
          id: `kbri_${docId}_1`.slice(0, 64),
          documentId: docId,
          targetVersion: 1,
          sourceType: 'PLAIN_TEXT',
          plainText: `# 手册\n${phrase}`,
        }),
      );
      const retryMgmt = createKbManagementService({
        db: dbHandle.db,
        jobQueue: registry,
        fileService: {} as never,
        fileQueryPort: {} as never,
        modelRuntime: fakeModelRuntime,
        meteringService: fakeMetering,
        tokenizer,
        logger,
      });
      await retryMgmt.retryFailedDocument(ctx, kbId, docId);
      const readyDeadline = Date.now() + 20_000;
      let ready = false;
      while (Date.now() < readyDeadline && !ready) {
        const current = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
          kbDocumentRepository.findDocumentById(tx, tenantId, docId),
        );
        ready = current?.status === 'READY' && current.activeVersion === 1;
        if (!ready) await new Promise((r) => setTimeout(r, 100));
      }
      expect(ready).toBe(true);
      const leftoverRetained = await queue.getJobs(['failed', 'completed'], 0, 20, true);
      expect(leftoverRetained.length).toBeGreaterThan(0);
    } finally {
      await host.close();
      await registry.close();
      const cleaner = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
      try {
        const keys = await cleaner.client.keys(`${prefix}_retry:*`);
        if (keys.length > 0) await cleaner.client.del(...keys);
      } finally {
        await cleaner.close();
      }
    }
  }, 40_000);
});
