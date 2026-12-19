import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLogger,
  IdFactory,
  type KbDocumentId,
  type KbId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  kbDocumentRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisCreditGateAdapter } from '@lingshu/billing';
import {
  createCreditQueryPort,
  createCreditService,
  createPgCreditStore,
} from '@lingshu/core-domains/credit';
import {
  createMeteringService,
  createPgCatalogPricingStore,
  createPgTenantAccessGuard,
  createPricingService,
  createRedisCatalogPricingCache,
} from '@lingshu/core-domains/catalog-pricing';
import { createRedisClient, createRedisLock, type RedisHandle } from '@lingshu/redis';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  acquireKbIngestSlot,
  createJiebaTokenizer,
  createKbIngestPipeline,
  createKbManagementService,
  createKbSearchService,
  KbIngestConcurrencyLimitedError,
} from '@lingshu/kb';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';
import { acquireBatchWalkSerialLock, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS, type BatchWalkSerialLock } from '../batch-walk-serial-lock.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;

function makeUnitVector(dim: number, seed: number): number[] {
  const vec = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

describe('941 知识库入库真实积分冻结与结算', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  let serial: BatchWalkSerialLock | undefined;
  const logger = createLogger('test:kb-941-credit', 'silent');
  const suffix = Date.now().toString(36);
  const tenantId = `tn_kb941c_${suffix}` as TenantId;
  const userId = `usr_kb941c_${suffix}` as UserId;
  const ctx: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId,
    userId,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO', kbIngestConcurrency: 1 },
  };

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
    // 本套件会在共享库开户，必须与全量对账真机共用同一把串行锁。
    serial = await acquireBatchWalkSerialLock(TEST_REDIS_URL!);
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-941-credit' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady, BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS);

  afterAll(async () => {
    try {
      if (dbHandle) {
        await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
          await tx.execute(`DELETE FROM kb_search_logs WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_ledger_allocations WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_ledger WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_holds WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_buckets WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM credit_accounts WHERE tenant_id = '${tenantId}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tenantId}'`);
        });
      }
      if (redisHandle) {
        const keys = await redisHandle.client.keys(`ls:${tenantId}:*`);
        if (keys.length > 0) await redisHandle.client.del(...keys);
      }
    } finally {
      await serial?.release();
      await redisHandle?.close();
      await dbHandle?.close();
    }
  }, 120_000);

  it('AC-03/AC-04/AC-10：满槽放行后只成功一次，真实积分只结算一次', async () => {
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(`INSERT INTO tenants (id, name, status) VALUES ('${tenantId}', '941积分库_${suffix}', 'ACTIVE')`);
    });
    const lock = createRedisLock(redisHandle.client, logger);
    const creditStore = createPgCreditStore(dbHandle.db);
    const creditService = createCreditService({
      store: creditStore,
      gate: createRedisCreditGateAdapter(redisHandle.client),
      lock,
      logger,
      config: { redisAvailTtlSeconds: 3600, maxActiveHoldsPerTenant: 20, maxSingleHoldPoints: 100_000, lowBalanceThresholdPoints: 10 },
    });
    const meteringService = createMeteringService({
      pricingService: createPricingService({
        store: createPgCatalogPricingStore(dbHandle.db),
        cache: createRedisCatalogPricingCache(redisHandle.client, logger),
        logger,
      }),
      creditService,
      creditQueryPort: createCreditQueryPort(creditStore),
      tenantAccessGuard: createPgTenantAccessGuard(dbHandle.db),
      logger,
    });
    await creditService.grantCredits(ctx, {
      points: 1_000,
      bucketCategory: 'TOPUP',
      priority: 30,
      unitValueMicros: 10_000,
      sourceDomain: 'test_941',
      sourceType: 'TOPUP',
      sourceRefId: `ref_${suffix}`,
      idempotencyKey: `grant_${suffix}`,
    });

    const tokenizer = createJiebaTokenizer();
    const mgmt = createKbManagementService({
      db: dbHandle.db,
      jobQueue: { enqueue: vi.fn(async () => ({ jobId: 'j', queueName: 'async_workload' as const, deduplicated: false })), upsertScheduler: vi.fn(async () => undefined) },
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: fakeModelRuntime,
      meteringService,
      tokenizer,
      logger,
    });
    const ingest = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService,
      fileService: {} as never,
      fileQueryPort: {} as never,
      tokenizer,
      logger,
    });
    const search = createKbSearchService({ db: dbHandle.db, modelRuntime: fakeModelRuntime, tokenizer, logger });
    const phrase = `真实积分句_KB941_${suffix}`;
    const kb = await mgmt.createMerchantKb(ctx, { name: '积分库', scope: 'TENANT_GLOBAL' });
    const doc = await mgmt.submitDocument(ctx, kb.id as KbId, {
      title: '积分文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: `# 手册\n${phrase}`,
      duplicatePolicy: 'REJECT',
    });
    const payload = {
      tenantId,
      kbId: kb.id as KbId,
      documentId: doc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT' as const,
    };

    const occupied = await acquireKbIngestSlot(redisHandle.client, ctx, `occupy_${suffix}`);
    for (let i = 0; i < 10; i += 1) {
      await expect(
        ingest.executeIngestJob(ctx, payload, {
          jobId: `j_slot_${i}_${suffix}`,
          envelope: {
            traceId: IdFactory.trace(),
            tenantId,
            idempotencyKey: `kb.ingest:${doc.id}:v1`,
            deliveryId: `dlv_slot_${i}_${suffix}`,
            triggerSource: 'event',
            enqueuedAt: new Date().toISOString(),
            payload,
          },
        }),
      ).rejects.toBeInstanceOf(KbIngestConcurrencyLimitedError);
    }
    await occupied.release();

    await ingest.executeIngestJob({ ...ctx, traceId: IdFactory.trace() }, payload, {
      jobId: `j_credit_a_${suffix}`,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `kb.ingest:${doc.id}:v1`,
        deliveryId: `dlv_credit_a_${suffix}`,
        triggerSource: 'event',
        enqueuedAt: new Date().toISOString(),
        payload,
      },
    });
    await ingest.executeIngestJob({ ...ctx, traceId: IdFactory.trace() }, payload, {
      jobId: `j_credit_b_${suffix}`,
      envelope: {
        traceId: IdFactory.trace(),
        tenantId,
        idempotencyKey: `kb.ingest:${doc.id}:v1`,
        deliveryId: `dlv_credit_b_${suffix}`,
        triggerSource: 'schedule',
        enqueuedAt: new Date().toISOString(),
        payload,
      },
    });

    const holdClient = await dbHandle.pool.connect();
    let holdRows: { rows: Array<{ id: string; status: string; idempotency_key: string }> };
    try {
      await holdClient.query('BEGIN');
      await holdClient.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      holdRows = await holdClient.query(
        `SELECT id, status, idempotency_key FROM credit_holds WHERE tenant_id = $1`,
        [tenantId],
      );
      await holdClient.query('COMMIT');
    } finally {
      holdClient.release();
    }
    const committed = holdRows.rows.filter((row) => row.status === 'COMMITTED');
    expect(committed).toHaveLength(1);
    expect(committed[0]?.idempotency_key.startsWith(`kb_ingest:${doc.id}:v1:`)).toBe(true);
    expect(holdRows.rows.filter((row) => row.status === 'HELD')).toHaveLength(0);
    const published = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantId, doc.id as KbDocumentId),
    );
    expect(published?.status).toBe('READY');
    expect(published?.activeHoldId).toBeNull();
    const hits = await search.search(ctx, { query: phrase, callerSource: 'agent_chat', topK: 5 });
    expect(hits.hits.filter((h) => h.content.includes(phrase))).toHaveLength(1);
  });
});
