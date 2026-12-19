import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  type HoldId,
  type JobQueuePort,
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
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  createJiebaTokenizer,
  createKbIngestPipeline,
  createKbManagementService,
  createKbSearchService,
  loadReplayableIngestPayload,
} from './index.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

function makeUnitVector(dim: number, seed: number): number[] {
  const vec = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

describe('941 知识库重放、重跑与缺输入失败', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:kb-941');
  const suffix = Date.now().toString(36);
  const tenantA = `tn_kb941_a_${suffix}` as TenantId;
  const tenantB = `tn_kb941_b_${suffix}` as TenantId;
  const userA = `usr_kb941_a_${suffix}` as UserId;
  const ctxA: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    userId: userA,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };
  const ctxB: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantB,
    userId: `usr_kb941_b_${suffix}` as UserId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };
  const settled: string[] = [];
  const estimateAndHold = vi.fn(async () => ({
    holdId: IdFactory.hold(),
    meterKey: 'kb.ingest',
    rateCardVersion: 1,
    estimatedPoints: 6,
    estimatedCostCnyMicros: 1000,
    expiresAt: new Date(Date.now() + 300_000),
    netAvailableAfterHold: 994,
    replayed: false,
  }));
  const fakeJobQueue: JobQueuePort = {
    enqueue: vi.fn(async () => ({ jobId: `job_${Date.now()}`, queueName: 'async_workload' as const, deduplicated: false })),
    upsertScheduler: vi.fn(async () => undefined),
  };
  const fakeMetering = {
    estimateAndHold,
    settleAggregatedCommit: vi.fn(async (_c, input) => {
      settled.push(input.holdId);
      return {
        settledMode: 'COMMITTED' as const,
        holdId: input.holdId as HoldId,
        actualPoints: input.actualPoints,
        costCnyMicros: input.costCnyMicros,
        revenueCnyMicros: 0,
        rateCardVersion: 1,
        isOffPeak: false,
        replayed: false,
      };
    }),
    releaseHold: vi.fn(async (_c, input) => ({ holdId: input.holdId as HoldId, status: 'RELEASED' as const, replayed: false })),
    renewHold: vi.fn(async (_c, input) => ({ holdId: input.holdId as HoldId, status: 'HELD' as const, renewed: true })),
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
        results: req.documents.map((_doc: string, index: number) => ({
          index,
          relevanceScore: 0.9,
          relevanceBps: 9000,
        })),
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
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-941-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    try {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const tid of [tenantA, tenantB]) {
          await tx.execute(`DELETE FROM kb_search_logs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tid}'`);
        }
      });
    } finally {
      await redisHandle?.close();
      await dbHandle?.close();
    }
  });

  it('AC-03/06/07/08/10：重复入库只发布一次，失败重跑取回原文，缺输入保留失败且不发布空版本', async () => {
    const tokenizer = createJiebaTokenizer();
    const mgmt = createKbManagementService({
      db: dbHandle.db,
      jobQueue: fakeJobQueue,
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      tokenizer,
      logger,
    });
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
    const search = createKbSearchService({ db: dbHandle.db, modelRuntime: fakeModelRuntime, tokenizer, logger });
    const phrase = `独特句子_KB941_${suffix}`;
    const kb = await mgmt.createMerchantKb(ctxA, { name: '身份库', scope: 'TENANT_GLOBAL' });
    const doc = await mgmt.submitDocument(ctxA, kb.id as KbId, {
      title: '重放文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: `# 手册\n${phrase}`,
      duplicatePolicy: 'REJECT',
    });
    const payload = {
      tenantId: tenantA,
      kbId: kb.id as KbId,
      documentId: doc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT' as const,
    };
    await ingest.executeIngestJob({ ...ctxA, traceId: IdFactory.trace() }, payload);
    await ingest.executeIngestJob({ ...ctxA, traceId: IdFactory.trace() }, payload);
    const hits = await search.search(ctxA, { query: phrase, callerSource: 'agent_chat', topK: 5 });
    expect(hits.hits.filter((h) => h.content.includes(phrase))).toHaveLength(1);
    expect(settled).toHaveLength(1);

    const retryPhrase = `重跑句子_KB941_${suffix}`;
    const retryDoc = await mgmt.submitDocument(ctxA, kb.id as KbId, {
      title: '失败重跑文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: `# 手册\n${retryPhrase}`,
      duplicatePolicy: 'REJECT',
    });
    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.updateDocument(tx, tenantA, retryDoc.id as KbDocumentId, { status: 'FAILED' }),
    );
    await mgmt.retryFailedDocument(ctxA, kb.id as KbId, retryDoc.id as KbDocumentId);
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kb.id as KbId,
      documentId: retryDoc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
    });
    const retried = await search.search(ctxA, { query: retryPhrase, callerSource: 'agent_chat', topK: 5 });
    expect(retried.hits.some((h) => h.content.includes(retryPhrase))).toBe(true);

    const texts = ['第一份覆盖原文', '第二份覆盖原文'];
    const versions = await Promise.all(texts.map((plainText) =>
      mgmt.overrideDocument(ctxA, kb.id as KbId, retryDoc.id as KbDocumentId, { plainText }),
    ));
    expect(versions.map((row) => row.latestVersion).sort()).toEqual([2, 3]);
    const inputs = await Promise.all(versions.map((row) =>
      loadReplayableIngestPayload(dbHandle.db, tenantA, retryDoc.id as KbDocumentId, row.latestVersion),
    ));
    expect(inputs.map((input) => input.plainText)).toEqual(texts);

    const qaPhrase = `问答句子_KB941_${suffix}`;
    const qaDoc = await mgmt.submitQaBatch(ctxA, kb.id as KbId, {
      title: '问答重跑',
      sourceChannel: 'manual_upload',
      items: [{ question: '独特问法', similarQuestions: [], answer: qaPhrase, attachmentFileIds: [] }],
    });
    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.updateDocument(tx, tenantA, qaDoc.id as KbDocumentId, { status: 'FAILED' }),
    );
    await mgmt.retryFailedDocument(ctxA, kb.id as KbId, qaDoc.id as KbDocumentId);
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kb.id as KbId,
      documentId: qaDoc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'QA_SET',
    });
    const qaHits = await search.search(ctxA, { query: qaPhrase, callerSource: 'agent_chat', topK: 5 });
    expect(qaHits.hits.some((h) => h.content.includes(qaPhrase))).toBe(true);

    const fileDocId = IdFactory.kbDocument();
    const storageFileId = IdFactory.file();
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await kbDocumentRepository.createDocument(tx, tenantA, {
        id: fileDocId,
        kbId: kb.id as KbId,
        title: '文件重跑对照',
        sourceType: 'FILE',
        sourceChannel: 'manual_upload',
        storageFileId,
        createdBy: userA,
      });
      await kbDocumentRepository.updateDocument(tx, tenantA, fileDocId, { status: 'FAILED' });
    });
    const filePayload = await loadReplayableIngestPayload(dbHandle.db, tenantA, fileDocId, 1);
    expect(filePayload.storageFileId).toBe(storageFileId);
    const retries = await Promise.allSettled(
      [1, 2].map(() => mgmt.retryFailedDocument(ctxA, kb.id as KbId, fileDocId)),
    );
    expect(retries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(retries.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'RESOURCE_CONFLICT' } });
    const retriedFile = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, fileDocId),
    );
    expect(retriedFile?.status).toBe('QUEUED');
    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await kbDocumentRepository.updateDocument(tx, tenantA, fileDocId, {
        latestVersion: 2, storageFileId: IdFactory.file(), status: 'READY', activeVersion: 2,
      });
      expect(await kbDocumentRepository.retryFailedVersion(tx, tenantA, fileDocId, 1)).toBeNull();
      expect((await kbDocumentRepository.findDocumentById(tx, tenantA, fileDocId))?.status).toBe('READY');
    });
    await expect(loadReplayableIngestPayload(dbHandle.db, tenantA, fileDocId, 1))
      .rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });

    const published = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, doc.id as KbDocumentId),
    );
    expect(published?.activeVersion).toBe(1);
    await ingest.executeIngestJob(ctxA, payload);
    const afterReplayGoneQueue = await search.search(ctxA, { query: phrase, callerSource: 'agent_chat', topK: 5 });
    expect(afterReplayGoneQueue.hits.filter((h) => h.content.includes(phrase))).toHaveLength(1);

    await withTenantTransaction(dbHandle.db, tenantA, async (tx) => {
      await kbReplayRepository.deleteByDocument(tx, tenantA, doc.id as KbDocumentId);
      await kbDocumentRepository.updateDocument(tx, tenantA, doc.id as KbDocumentId, {
        status: 'QUEUED',
        latestVersion: 2,
      });
    });
    const holdBefore = estimateAndHold.mock.calls.length;
    await ingest.executeIngestJob(ctxA, { ...payload, targetVersion: 2 });
    const failed = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, doc.id as KbDocumentId),
    );
    expect(failed?.status).toBe('FAILED');
    expect(failed?.errorCode).toBe('KB_DOCUMENT_SOURCE_MISSING');
    expect(failed?.activeVersion).toBe(1);
    expect(estimateAndHold.mock.calls.length).toBe(holdBefore);
    const stillOld = await search.search(ctxA, { query: phrase, callerSource: 'agent_chat', topK: 5 });
    expect(stillOld.hits.some((h) => h.content.includes(phrase))).toBe(true);
    await expect(mgmt.retryFailedDocument(ctxA, kb.id as KbId, doc.id as KbDocumentId)).rejects.toMatchObject({
      code: 'KB_DOCUMENT_SOURCE_MISSING',
    });
    const afterMissingRetry = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, doc.id as KbDocumentId),
    );
    expect(afterMissingRetry?.status).toBe('FAILED');
    expect(afterMissingRetry?.activeVersion).toBe(1);

    const kbB = await mgmt.createMerchantKb(ctxB, { name: '身份库B', scope: 'TENANT_GLOBAL' });
    await mgmt.deleteMerchantKb(ctxB, kbB.id as KbId);
    const listedB = await mgmt.listMerchantKbs(ctxB);
    expect(listedB.ownKbs.some((item) => item.id === kbB.id)).toBe(false);
  });

  it('AC-17/AC-18/AC-19：乱序与重启后同一版本只发布一次，不同目标版本不是同一业务身份', async () => {
    const tokenizer = createJiebaTokenizer();
    const mgmt = createKbManagementService({
      db: dbHandle.db,
      jobQueue: fakeJobQueue,
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      tokenizer,
      logger,
    });
    const phrase = `乱序句子_KB941_${suffix}`;
    const kb = await mgmt.createMerchantKb(ctxA, { name: '乱序库', scope: 'TENANT_GLOBAL' });
    const doc = await mgmt.submitDocument(ctxA, kb.id as KbId, {
      title: '乱序文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: `# 手册\n${phrase}`,
      duplicatePolicy: 'REJECT',
    });
    const payload = {
      tenantId: tenantA,
      kbId: kb.id as KbId,
      documentId: doc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT' as const,
    };
    const first = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    await first.executeIngestJob(ctxA, payload, {
      jobId: `j_first_${suffix}`,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId: tenantA,
        idempotencyKey: `kb.ingest:${doc.id}:v1`,
        deliveryId: `dlv_first_${suffix}`,
        triggerSource: 'event',
        enqueuedAt: new Date().toISOString(),
        payload,
      },
    });
    const restarted = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    await restarted.executeIngestJob(ctxA, payload, {
      jobId: `j_sweep_${suffix}`,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId: tenantA,
        idempotencyKey: `kb.ingest:${doc.id}:v1`,
        deliveryId: `dlv_sweep_${suffix}`,
        triggerSource: 'schedule',
        enqueuedAt: new Date().toISOString(),
        payload,
      },
    });
    const published = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, doc.id as KbDocumentId),
    );
    expect(published?.activeVersion).toBe(1);
    expect(published?.status).toBe('READY');
    await expect(
      restarted.executeIngestJob(ctxA, { ...payload, targetVersion: 2 }),
    ).resolves.toBeUndefined();
    const afterV2 = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, doc.id as KbDocumentId),
    );
    expect(afterV2?.activeVersion).toBe(1);
    expect(afterV2?.status).toBe('FAILED');
    expect(afterV2?.errorCode).toBe('KB_DOCUMENT_SOURCE_MISSING');
  });
});
