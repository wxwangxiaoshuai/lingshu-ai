import { cleanupStaleVectors } from './services/kb-vector-cleanup.js';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  RedisKeys,
  type FileId,
  type HoldId,
  type JobQueuePort,
  type KbChunkAssetId,
  type KbDocumentId,
  type KbId,
  type KbReindexJobId,
  type KbParentChunkId,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  kbDocumentRepository,
  kbRepository,
  kbSearchRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  createFileQueryPort,
  createFileScenePolicyRegistry,
  createFileService,
  createPgFileStore,
} from '@lingshu/core-domains/file';
import {
  createMockTencentCosAdapter,
  createStorageProviderRegistry,
} from '@lingshu/core-domains/infra/storage';
import type { MeteringService } from '@lingshu/core-domains/catalog-pricing';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  acquireKbIngestSlot,
  createJiebaTokenizer,
  createKbAssetService,
  createKbIngestPipeline,
  createKbManagementService,
  createKbReindexService,
  createKbSearchService,
  fetchExtractedImageFromUrl,
  getPdfPageCount,
  KbIngestConcurrencyLimitedError,
} from './index.js';
import { requireTestEnv, assertTestPing, runSuiteSetupOnce } from '@lingshu/shared/test-env';

const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? process.env.TEST_RLS_DATABASE_URL;
const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
const SHOULD_RUN = Boolean(TEST_DB_URL && TEST_REDIS_URL);

function makeUnitVector(dim: number, seed: number): number[] {
  const vec = Array.from({ length: dim }, (_, i) => Math.sin((i + 1) * seed));
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

describe('Feature 976: @lingshu/kb 真机 PG16 + Redis 全链路与跨租户隔离验收', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const logger = createLogger('test:kb-976');
  const suffix = Date.now().toString(36);
  const tenantA = `tn_kb_a_${suffix}` as TenantId;
  const tenantB = `tn_kb_b_${suffix}` as TenantId;
  const storeA1 = `st_kb_a1_${suffix}` as StoreId;
  const storeA2 = `st_kb_a2_${suffix}` as StoreId;
  const userA = `usr_kb_a_${suffix}` as UserId;
  const userB = `usr_kb_b_${suffix}` as UserId;
  const adminUser = `usr_kb_admin_${suffix}` as UserId;

  const ctxA: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    storeId: storeA1,
    userId: userA,
    role: 'tenant_owner',
    entitlements: { planCode: 'PRO' },
  };
  const ctxAStoreManager1: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    storeId: storeA1,
    userId: `usr_kb_sm1_${suffix}` as UserId,
    role: 'store_manager',
    entitlements: { planCode: 'PRO' },
  };
  const ctxAStoreOperator1: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantA,
    storeId: storeA1,
    userId: `usr_kb_op1_${suffix}` as UserId,
    role: 'store_operator',
    entitlements: { planCode: 'PRO' },
  };
  const ctxB: TenantContext = {
    traceId: IdFactory.trace(),
    tenantId: tenantB,
    userId: userB,
    role: 'tenant_owner',
    entitlements: { planCode: 'LITE' },
  };

  let createdPlatformKbId: KbId | null = null;
  let moderationMode: 'pass' | 'block' = 'pass';
  const settledHolds: Array<{ holdId: string; actualPoints: number; mode: string }> = [];
  const releasedHolds: Array<{ holdId: string; reason: string }> = [];
  const embedTargetHistory: Array<{ mode: string; modelKey?: string; profileKey?: string }> = [];
  const ocrRequestHistory: Array<{ pageCount: number; hasPageRange: boolean }> = [];

  const fakeJobQueue: JobQueuePort = {
    enqueue: vi.fn(async () => ({ jobId: `job_${Date.now()}`, queueName: 'async_workload' as const, deduplicated: false })),
    upsertScheduler: vi.fn(async () => undefined),
  };

  const fakeMetering = {
    estimateAndHold: vi.fn(async (_c, input) => ({
      holdId: IdFactory.hold(),
      meterKey: input.meterKey,
      rateCardVersion: 1,
      estimatedPoints: 6,
      estimatedCostCnyMicros: 1000,
      expiresAt: new Date(Date.now() + 300_000),
      netAvailableAfterHold: 994,
      replayed: false,
    })),
    settleAggregatedCommit: vi.fn(async (_c, input) => {
      settledHolds.push({ holdId: input.holdId, actualPoints: input.actualPoints, mode: 'COMMITTED' });
      return {
        settledMode: 'COMMITTED' as const,
        holdId: input.holdId as HoldId,
        actualPoints: input.actualPoints,
        costCnyMicros: input.costCnyMicros,
        revenueCnyMicros: input.actualPoints * 1000,
        rateCardVersion: 1,
        isOffPeak: false,
        replayed: false,
      };
    }),
    releaseHold: vi.fn(async (_c, input) => {
      releasedHolds.push({ holdId: input.holdId, reason: input.failureReason });
      return { holdId: input.holdId as HoldId, status: 'RELEASED' as const, replayed: false };
    }),
    renewHold: vi.fn(async (_c, input) => ({ holdId: input.holdId as HoldId, status: 'HELD' as const, renewed: true })),
  } as unknown as MeteringService;

  // 在外调返回前移走真实 Redis 槽，保留文档锁，隔离两种执行权。
  let loseSlot = false;
  const fakeModelRuntime = {
    embedding: {
      embedBatch: vi.fn(async (_c, req) => {
        if (loseSlot) {
          loseSlot = false;
          const key = RedisKeys.kbIngestConcurrency(tenantA);
          const members = await redisHandle.client.zrange(key, 0, -1);
          expect(members).toHaveLength(1);
          await redisHandle.client.zrem(key, members[0]!);
        }
        embedTargetHistory.push(req.target);
        const dim = req.dimensions ?? 1024;
        return {
          vectors: req.texts.map((t: string) =>
            makeUnitVector(dim, t.includes('热玛吉') || t.includes('X200Pro') ? 1.5 : 3.2),
          ),
          dimensions: dim,
          batchCount: req.texts.length,
          meta: {
            invocationId: IdFactory.modelInvocation(),
            modelKey: req.target?.mode === 'model' ? req.target.modelKey : dim === 1536 ? 'emb.openai.large' : 'emb.qwen.v3',
            protocol: 'embedding_openai' as const,
            usage: { inputUncachedTokens: 100, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
            latencyMs: 12,
            attempts: [],
          },
          billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 2, costCnyMicros: 500 },
        };
      }),
    },
    ocr: {
      parse: vi.fn(async (_c, req) => {
        const subPageCount = req.source?.buffer ? await getPdfPageCount(req.source.buffer) : 1;
        ocrRequestHistory.push({ pageCount: subPageCount, hasPageRange: req.pageRange !== undefined });
        return {
          pages: Array.from({ length: subPageCount }, (_, idx) => ({
            pageNo: idx + 1,
            content: `# OCR 第 ${idx + 1} 页\n热玛吉光子嫩肤套餐价 2999 元。`,
            extractedImages:
              idx === 0
                ? [
                    {
                      imageId: 'ocr_img_1',
                      url: 'https://cdn.example.com/ocr-crop-1.png',
                      mimeType: 'image/png',
                      caption: '热玛吉套餐对比图',
                    },
                  ]
                : [],
          })),
          meta: {
            invocationId: IdFactory.modelInvocation(),
            modelKey: 'ocr.zhipu.glm',
            protocol: 'ocr_zhipu_layout' as const,
            usage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
            latencyMs: 20,
            attempts: [],
          },
          billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 3, costCnyMicros: 800 },
        };
      }),
    },
    rerank: {
      rerank: vi.fn(async (_c, req) => ({
        results: req.documents.map((doc: string, index: number) => ({
          index,
          relevanceScore: doc.includes('热玛吉') || doc.includes('X200Pro') ? 0.94 : 0.42,
          relevanceBps: doc.includes('热玛吉') || doc.includes('X200Pro') ? 9400 : 4200,
        })),
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'rerank.qwen.v1',
          protocol: 'rerank_standard' as const,
          usage: { inputUncachedTokens: 50, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 10,
          attempts: [],
        },
        billingSummary: { billingMode: 'CREDIT_HOLD_COMMIT' as const, points: 1, costCnyMicros: 200 },
      })),
    },
    moderation: {
      check: vi.fn(async () => ({
        decision: moderationMode,
        categories: [],
        reasonSummary: moderationMode === 'pass' ? '通过' : '命中违规词测试拦截',
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'mod.aliyun.green',
          protocol: 'moderation_aliyun' as const,
          usage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
          latencyMs: 8,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 1, costCnyMicros: 300 },
      })),
    },
    chat: {
      invoke: vi.fn(async () => ({
        text: '活动海报主标题：秋季热玛吉 3999 元限时特惠。',
        toolCalls: [],
        meta: {
          invocationId: IdFactory.modelInvocation(),
          modelKey: 'llm.qwen.vl',
          protocol: 'openai_chat' as const,
          routingMode: 'fixed' as const,
          resolvedTier: null,
          tierDecisionSource: 'default' as const,
          usage: { inputUncachedTokens: 200, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 0 },
          latencyMs: 30,
          chargedPoints: 0,
          costCnyMicros: 600,
          attempts: [],
        },
        billingSummary: { billingMode: 'AGGREGATED_SUB_CALL' as const, points: 2, costCnyMicros: 600 },
      })),
    },
  } as unknown as ModelRuntimeClient;

  const ensureSuiteReady = runSuiteSetupOnce(async () => {
    requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'kb-976-test' });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    redisHandle = createRedisClient({ url: TEST_REDIS_URL!, purpose: 'general', logger });
    await assertTestPing(await redisHandle.ping(), 'Redis');
  });
  beforeEach(ensureSuiteReady);

  afterAll(async () => {
    // 铁律 3：彻底清理测试产生的全部 PG 行与 Redis Key，零残留
    try {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        const targetTenants = [tenantA, tenantB];
        for (const tid of targetTenants) {
          await tx.execute(`DELETE FROM kb_search_logs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_reindex_jobs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_chunk_assets WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_documents WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM kb_tenant_mounts WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM storage_file_parse_caches WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM storage_files WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM audit_logs WHERE tenant_id = '${tid}'`);
          await tx.execute(`DELETE FROM tenants WHERE id = '${tid}'`);
        }
        await tx.execute(`DELETE FROM audit_logs WHERE actor_user_id = '${adminUser}'`);
        if (createdPlatformKbId) {
          await tx.execute(`DELETE FROM kb_chunk_assets WHERE kb_id = '${createdPlatformKbId}'`);
          await tx.execute(`DELETE FROM kb_chunk_vectors WHERE kb_id = '${createdPlatformKbId}'`);
          await tx.execute(`DELETE FROM kb_child_chunks WHERE kb_id = '${createdPlatformKbId}'`);
          await tx.execute(`DELETE FROM kb_parent_chunks WHERE kb_id = '${createdPlatformKbId}'`);
          await tx.execute(`DELETE FROM kb_document_replay_inputs WHERE document_id IN (SELECT id FROM kb_documents WHERE kb_id = '${createdPlatformKbId}')`);
          await tx.execute(`DELETE FROM kb_documents WHERE kb_id = '${createdPlatformKbId}'`);
          await tx.execute(`DELETE FROM knowledge_bases WHERE id = '${createdPlatformKbId}'`);
        }
      });
    } finally {
      await Promise.all([
        redisHandle?.client.del(RedisKeys.kbIngestConcurrency(tenantA), RedisKeys.kbIngestConcurrency(tenantB)),
        dbHandle?.close(),
      ]).finally(() => redisHandle?.close());
    }
  });

  it('AC-01~AC-14 核心链路：入库切片、混合检索、跨租户 FORCE RLS 隔离、平台库挂载与 Re-index 平滑切换', async () => {
    const fileStore = createPgFileStore(dbHandle.db);
    const storageRegistry = createStorageProviderRegistry('TENCENT_COS');
    storageRegistry.register(createMockTencentCosAdapter().adapter);
    const policyRegistry = createFileScenePolicyRegistry();
    policyRegistry.register({
      bizDomain: 'kb',
      bizScene: 'extracted_asset',
      allowedMimeTypes: ['image/png', 'image/jpeg'],
      maxSizeBytes: 20 * 1024 * 1024,
      accessLevel: 'PRIVATE',
      uploadMode: 'SERVER_ONLY',
    });
    const fileService = createFileService({ fileStore, policyRegistry, storageRegistry, logger });
    const fileQueryPort = createFileQueryPort({ fileStore, storageRegistry });
    const tokenizer = createJiebaTokenizer();

    const mgmt = createKbManagementService({
      db: dbHandle.db,
      jobQueue: fakeJobQueue,
      fileService,
      fileQueryPort,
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
      fileService,
      fileQueryPort,
      tokenizer,
      logger,
    });
    const search = createKbSearchService({ db: dbHandle.db, modelRuntime: fakeModelRuntime, tokenizer, logger });
    const reindex = createKbReindexService({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      jobQueue: fakeJobQueue,
      logger,
    });
    const assetService = createKbAssetService({ db: dbHandle.db, fileService });

    // CHG-02: 前端直调 SERVER_ONLY 场景被 403 拒绝
    await expect(
      fileService.presignUpload(ctxA, {
        bizDomain: 'kb',
        bizScene: 'extracted_asset',
        fileName: 'x.png',
        mimeType: 'image/png',
        declaredSizeBytes: 1024,
        idempotencyKey: `idem_srv_only_${suffix}`,
      }),
    ).rejects.toMatchObject({ code: 'FILE_SCENE_SERVER_ONLY', httpStatus: 403 });

    // 1. 租户 A 创建品牌库 + 门店专属库并入库纯文本 + Q&A
    const kbGlobalA = await mgmt.createMerchantKb(ctxA, { name: '品牌通用知识库', scope: 'TENANT_GLOBAL' });
    const docA = await mgmt.submitDocument(ctxA, kbGlobalA.id as KbId, {
      title: '热玛吉与 X200Pro 价目手册',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: '# 项目价目\n热玛吉单次特惠 3999 元，美容仪 X200Pro 享两年全国联保。',
      duplicatePolicy: 'REJECT',
    });
    loseSlot = true;
    const beforeLoss = settledHolds.length;
    await expect(ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: docA.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
      plainText: '# 项目价目\n热玛吉单次特惠 3999 元，美容仪 X200Pro 享两年全国联保。',
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });

    const interrupted = await withTenantTransaction(dbHandle.db, tenantA, tx =>
      kbDocumentRepository.findDocumentById(tx, tenantA, docA.id as KbDocumentId));
    expect(interrupted?.activeVersion).toBe(0);
    expect(settledHolds).toHaveLength(beforeLoss);
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: docA.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
      plainText: '# 项目价目\n热玛吉单次特惠 3999 元，美容仪 X200Pro 享两年全国联保。',
    });

    // FR-15 指纹去重
    await expect(
      mgmt.submitDocument(ctxA, kbGlobalA.id as KbId, {
        title: '重复文档',
        sourceType: 'PLAIN_TEXT',
        sourceChannel: 'manual_upload',
        plainText: '# 项目价目\n热玛吉单次特惠 3999 元，美容仪 X200Pro 享两年全国联保。',
        duplicatePolicy: 'REJECT',
      }),
    ).rejects.toMatchObject({
      code: 'KB_DUPLICATE_DOCUMENT',
      httpStatus: 409,
      meta: {
        existingDocumentId: docA.id,
        existingDocumentTitle: '热玛吉与 X200Pro 价目手册',
      },
    });

    // 2. 租户 A 混合检索命中，租户 B 严禁召回租户 A 数据（AC-11）
    const searchResA = await search.search(ctxA, {
      query: 'X200Pro 热玛吉多少钱',
      callerSource: 'agent_chat',
      topK: 5,
    });
    expect(searchResA.hits.length).toBeGreaterThanOrEqual(1);
    expect(searchResA.hits[0]?.content).toContain('3999');

    const searchResB = await search.search(ctxB, {
      query: 'X200Pro 热玛吉多少钱',
      callerSource: 'agent_chat',
      topK: 5,
    });
    expect(searchResB.hits).toHaveLength(0);

    // 3. 安全审核 Fail-Close 驳回（REJECTED_UNSAFE + 按实结算防白嫖）
    moderationMode = 'block';
    const unsafeDoc = await mgmt.submitDocument(ctxA, kbGlobalA.id as KbId, {
      title: '违规测试文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: '这是一段触发审核拦截的测试内容',
      duplicatePolicy: 'REJECT',
    });
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: unsafeDoc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
      plainText: '这是一段触发审核拦截的测试内容',
    });
    const reloadedUnsafe = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.findDocumentById(tx, tenantA, unsafeDoc.id as KbDocumentId),
    );
    expect(reloadedUnsafe?.status).toBe('REJECTED_UNSAFE');
    expect(settledHolds.length).toBeGreaterThanOrEqual(2);
    moderationMode = 'pass';

    // 4. 平台官方行业库发布 + 租户 A 挂载检索命中，未挂载的租户 B 不可见
    const platformKb = await mgmt.createPlatformKbAdmin(
      { traceId: IdFactory.trace(), actorId: adminUser },
      { name: '医美官方行业库' },
    );
    createdPlatformKbId = platformKb.id as KbId;
    await mgmt.updatePlatformKbAdmin(
      { traceId: IdFactory.trace(), actorId: adminUser },
      createdPlatformKbId,
      { status: 'PUBLISHED' },
    );
    await mgmt.mountPlatformKb(ctxA, createdPlatformKbId);
    const catalogA = await mgmt.listPlatformCatalog(ctxA);
    expect(catalogA.find((c) => c.id === createdPlatformKbId)?.mounted).toBe(true);

    // 5. 平滑 Re-index（1024 -> 1536 维，平台免扣，原子翻切 active_index_version = 2，写审计日志且走直连模型目标 + 并发池）
    embedTargetHistory.length = 0;
    const rJob = await reindex.triggerReindexAdmin({
      traceId: IdFactory.trace(),
      actorId: adminUser,
      kbId: kbGlobalA.id as KbId,
      targetModelKey: 'emb.openai.large',
      targetDimensions: 1536,
      billingOwner: 'PLATFORM',
    });
    const auditRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(
        `SELECT action, target_id FROM audit_logs WHERE tenant_id = '${tenantA}' AND action = 'kb.admin.trigger_reindex'`,
      ),
    );
    expect(auditRows.rows.length).toBeGreaterThanOrEqual(1);

    // 验证 Re-index 受租户并发槽约束（TRIAL=1 占满时抛出 KbIngestConcurrencyLimitedError）
    const occupiedLease = await acquireKbIngestSlot(
      redisHandle.client,
      { ...ctxA, entitlements: { planCode: 'TRIAL' } },
      'other_ingest_job',
    );
    await expect(
      reindex.executeReindexJob(
        IdFactory.trace(),
        { tenantId: tenantA, kbId: kbGlobalA.id as KbId, reindexJobId: rJob.id as never },
        { entitlements: { planCode: 'TRIAL' } },
      ),
    ).rejects.toBeInstanceOf(KbIngestConcurrencyLimitedError);
    await occupiedLease.release();

    const reindexPayload = {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      reindexJobId: rJob.id as KbReindexJobId,
    };
    loseSlot = true;
    await expect(reindex.executeReindexJob(IdFactory.trace(), reindexPayload, {
      entitlements: { planCode: 'PRO' },
    })).rejects.toMatchObject({ code: 'RESOURCE_CONFLICT' });
    const unchanged = await withTenantTransaction(dbHandle.db, tenantA, tx =>
      kbRepository.findById(tx, tenantA, reindexPayload.kbId));
    expect(unchanged?.activeIndexVersion).toBe(1);
    vi.mocked(fakeJobQueue.enqueue).mockRejectedValueOnce(new Error('清理队列暂不可用'));
    await expect(reindex.executeReindexJob(IdFactory.trace(), reindexPayload, {
      entitlements: { planCode: 'PRO' },
    })).rejects.toThrow('清理队列暂不可用');

    const completedJob = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbRepository.findReindexJobById(tx, tenantA, reindexPayload.reindexJobId),
    );
    expect(completedJob?.status).toBe('COMPLETED');
    // 模拟清理消息丢失，补扫只处理本轮测试库，重复消费不影响新版本。
    const stale = () => withPlatformAdminTransaction(dbHandle.db, tx => kbRepository.listStaleVectorsPlatform(tx));
    const target = { tenantId: tenantA, kbId: kbGlobalA.id };
    expect(await stale()).toContainEqual(target);
    await cleanupStaleVectors(dbHandle.db, tenantA, reindexPayload.kbId);
    await cleanupStaleVectors(dbHandle.db, tenantA, reindexPayload.kbId);
    expect(await stale()).not.toContainEqual(target);
    const embedCalls = embedTargetHistory.length;
    await reindex.executeReindexJob(IdFactory.trace(), reindexPayload);
    expect(embedTargetHistory).toHaveLength(embedCalls);
    expect(fakeJobQueue.enqueue).toHaveBeenLastCalledWith(expect.anything(), 'kb.cleanup-deleted', expect.objectContaining({
      idempotencyKey: `kb.cleanup.idx:${kbGlobalA.id}:below_2`,
      deliveryId: expect.stringMatching(/^dlv_/),
    }));
    expect(embedTargetHistory.some((t) => t.mode === 'model' && t.modelKey === 'emb.openai.large')).toBe(true);

    const updatedKb = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbRepository.findById(tx, tenantA, kbGlobalA.id as KbId),
    );
    expect(updatedKb?.activeIndexVersion).toBe(2);
    expect(updatedKb?.embeddingDimensions).toBe(1536);

    // 切换后检索同样透传直连模型键
    embedTargetHistory.length = 0;
    const postReindexSearch = await search.search(ctxA, {
      query: 'X200Pro 热玛吉',
      callerSource: 'agent_chat',
      topK: 3,
    });
    expect(postReindexSearch.hits.length).toBeGreaterThanOrEqual(1);
    expect(embedTargetHistory.some((t) => t.mode === 'model' && t.modelKey === 'emb.openai.large')).toBe(true);

    // 6. 未挂载资产越权访问拦截
    await expect(
      assetService.getControlledAssetDownloadUrl(ctxB, 'kba_nonexistent' as KbChunkAssetId),
    ).rejects.toMatchObject({ code: 'KB_PLATFORM_MOUNT_REQUIRED', httpStatus: 403 });

    // 7. AC-06：零停机文档覆盖（覆盖期间 v1 仍可检索）+ 切片停用/微调（kb.ingest 聚合结算 + 停用态不误激活向量）
    await mgmt.overrideDocument(ctxA, kbGlobalA.id as KbId, docA.id as KbDocumentId, {
      title: '热玛吉与 X200Pro 价目手册 v2',
      plainText: '# 项目价目 v2\n热玛吉单次秋季特惠 4599 元，X200Pro 升级三年全国联保。',
    });
    // 此时文档状态为 QUEUED，但旧版 v1 仍必须可检索（P0-1 修复验证）
    const duringOverride = await search.search(ctxA, {
      query: '热玛吉 3999',
      callerSource: 'agent_chat',
      topK: 5,
    });
    expect(duringOverride.hits.some((h) => h.content.includes('3999'))).toBe(true);

    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: docA.id as KbDocumentId,
      targetVersion: 2,
      sourceType: 'PLAIN_TEXT',
      plainText: '# 项目价目 v2\n热玛吉单次秋季特惠 4599 元，X200Pro 升级三年全国联保。',
    });
    const afterOverride = await search.search(ctxA, {
      query: '热玛吉 4599',
      callerSource: 'agent_chat',
      topK: 5,
    });
    expect(afterOverride.hits.some((h) => h.content.includes('4599'))).toBe(true);
    expect(afterOverride.hits.some((h) => h.content.includes('3999'))).toBe(false);

    // 停用切片（免算力）→ 停用态下微调正文（走 kb.ingest 聚合结算且子块/向量保持停用态）
    const chunksPage = await mgmt.listDocChunks(ctxA, kbGlobalA.id as KbId, docA.id as KbDocumentId, 1, 10);
    const firstChunkId = chunksPage.items[0]!.id as KbParentChunkId;
    const holdsBeforeToggle = settledHolds.length;
    await mgmt.updateChunk(ctxA, kbGlobalA.id as KbId, firstChunkId, { isEnabled: false });
    expect(settledHolds.length).toBe(holdsBeforeToggle);

    const holdsBeforeEdit = settledHolds.length;
    await mgmt.updateChunk(ctxA, kbGlobalA.id as KbId, firstChunkId, {
      content: '热玛吉双十一内购 4199 元（停用态编辑）',
    });
    expect(settledHolds.length).toBe(holdsBeforeEdit + 1);
    const disabledVecRows = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(
        `SELECT v.is_active, c.is_enabled FROM kb_chunk_vectors v INNER JOIN kb_child_chunks c ON c.id = v.child_chunk_id AND c.tenant_id = v.tenant_id WHERE v.tenant_id = '${tenantA}' AND c.tenant_id = '${tenantA}' AND c.parent_chunk_id = '${firstChunkId}' AND c.deleted_at IS NULL`,
      ),
    );
    expect(disabledVecRows.rows.length).toBeGreaterThanOrEqual(1);
    expect(disabledVecRows.rows.every((r) => r.is_active === false && r.is_enabled === false)).toBe(true);

    // 重新启用并验证可检索
    await mgmt.updateChunk(ctxA, kbGlobalA.id as KbId, firstChunkId, { isEnabled: true });
    const afterChunkEnable = await search.search(ctxA, {
      query: '热玛吉 4199',
      callerSource: 'agent_chat',
      topK: 5,
    });
    expect(afterChunkEnable.hits.some((h) => h.content.includes('4199'))).toBe(true);

    // 8. AC-08：门店角色权限与多门店隔离（store_manager / store_operator 严禁越权查看或检索其他门店库）
    const kbStore1 = await mgmt.createMerchantKb(ctxA, {
      name: '静安店专属库',
      scope: 'STORE_SCOPED',
      storeId: storeA1,
    });
    const kbStore2 = await mgmt.createMerchantKb(ctxA, {
      name: '徐汇店专属库',
      scope: 'STORE_SCOPED',
      storeId: storeA2,
    });
    const store2Doc = await mgmt.submitDocument(ctxA, kbStore2.id as KbId, {
      title: '徐汇店私密折扣',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: '徐汇店专属暗语：XUHUI_SECRET_888',
      duplicatePolicy: 'REJECT',
    });
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbStore2.id as KbId,
      documentId: store2Doc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
      plainText: '徐汇店专属暗语：XUHUI_SECRET_888',
    });

    const sm1Kbs = await mgmt.listMerchantKbs(ctxAStoreManager1);
    expect(sm1Kbs.ownKbs.some((k) => k.id === kbStore1.id)).toBe(true);
    expect(sm1Kbs.ownKbs.some((k) => k.id === kbStore2.id)).toBe(false);
    await expect(mgmt.getKbDetail(ctxAStoreManager1, kbStore2.id as KbId)).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      search.search(ctxAStoreManager1, { query: 'XUHUI_SECRET_888', storeId: storeA2, callerSource: 'agent_chat' }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    const sm1Search = await search.search(ctxAStoreManager1, {
      query: 'XUHUI_SECRET_888',
      callerSource: 'agent_chat',
    });
    expect(sm1Search.hits.some((h) => h.content.includes('XUHUI_SECRET_888'))).toBe(false);

    // store_operator 只读：禁止创建/修改/跨门店检索
    await expect(
      mgmt.createMerchantKb(ctxAStoreOperator1, { name: '非法建库', scope: 'STORE_SCOPED', storeId: storeA1 }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    await expect(
      search.search(ctxAStoreOperator1, { query: 'XUHUI_SECRET_888', storeId: storeA2, callerSource: 'agent_chat' }),
    ).rejects.toMatchObject({ httpStatus: 403 });
    // store_manager 不能挂载平台库
    await expect(mgmt.mountPlatformKb(ctxAStoreManager1, createdPlatformKbId)).rejects.toMatchObject({ httpStatus: 403 });

    // 9. AC-13：FAILED 文档不锁死同内容重传 + 有效期自动退出召回
    const failedDoc = await mgmt.submitDocument(ctxA, kbGlobalA.id as KbId, {
      title: '失败重传测试文档',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: '唯一失败重传内容_RETRY_OK_976',
      duplicatePolicy: 'REJECT',
    });
    await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.updateDocument(tx, tenantA, failedDoc.id as KbDocumentId, { status: 'FAILED' }),
    );
    // 历史 FAILED 文档不阻断同内容重传（P1-2 修复验证）
    const reuploadedDoc = await mgmt.submitDocument(ctxA, kbGlobalA.id as KbId, {
      title: '失败重传测试文档（重试）',
      sourceType: 'PLAIN_TEXT',
      sourceChannel: 'manual_upload',
      plainText: '唯一失败重传内容_RETRY_OK_976',
      duplicatePolicy: 'REJECT',
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    await ingest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: reuploadedDoc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'PLAIN_TEXT',
      plainText: '唯一失败重传内容_RETRY_OK_976',
    });
    // 已过期的文档严禁被检索召回
    const expiredSearch = await search.search(ctxA, {
      query: '唯一失败重传内容_RETRY_OK_976',
      callerSource: 'agent_chat',
    });
    expect(expiredSearch.hits.some((h) => h.documentId === reuploadedDoc.id)).toBe(false);

    // 10. AC-14：观测统计与 30 天日志清理
    await new Promise((r) => setTimeout(r, 150));
    const analytics = await mgmt.getMerchantAnalyticsOverview(ctxA, 7);
    expect(analytics.totalSearches).toBeGreaterThanOrEqual(1);
    const expiredLogId = IdFactory.kbSearchLog();
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `INSERT INTO kb_search_logs (id, tenant_id, caller_source, kb_ids, query_summary, top_score_bps, hit_count, is_zero_hit, hit_doc_ids, hit_chunk_ids, latency_ms, trace_id, created_at)
         VALUES ('${expiredLogId}', '${tenantA}', 'agent_chat', ARRAY[]::text[], '31天前过期日志', 0, 0, true, ARRAY[]::text[], ARRAY[]::text[], 10, '${IdFactory.trace()}', NOW() - INTERVAL '31 days')`,
      );
    });
    const cutoff30d = new Date(Date.now() - 30 * 86_400_000);
    const purged = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      kbSearchRepository.purgeExpiredSearchLogsPlatform(tx, cutoff30d, 100),
    );
    expect(purged).toBeGreaterThanOrEqual(1);
    const remainingExpired = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`SELECT id FROM kb_search_logs WHERE tenant_id = '${tenantA}' AND id = '${expiredLogId}'`),
    );
    expect(remainingExpired.rows).toHaveLength(0);

    // 11. P0-2 & P1-3：PDF 混合分页路由不传越界 pageRange + URL 形式内嵌图转存 COS 与 SSRF 守卫
    await expect(fetchExtractedImageFromUrl('http://127.0.0.1/internal.png')).rejects.toThrow(/内网|回环/);
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const p1 = pdfDoc.addPage([400, 400]);
    p1.drawText('Page 1 clean local text content exceeding threshold for local extraction route.', { x: 20, y: 300, size: 12, font });
    pdfDoc.addPage([400, 400]); // Page 2 blank -> OCR
    pdfDoc.addPage([400, 400]); // Page 3 blank -> OCR
    const pdfBytes = Buffer.from(await pdfDoc.save());

    // 构造合法 >5KB 128x128 PNG 头用于 URL 内嵌图拉取
    const fakePng = Buffer.alloc(6000, 0x11);
    fakePng.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    fakePng.writeUInt32BE(128, 16);
    fakePng.writeUInt32BE(128, 20);

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(fakePng, {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(fakePng.byteLength) },
      }),
    );

    const pdfIngest = createKbIngestPipeline({
      db: dbHandle.db,
      redis: redisHandle.client,
      modelRuntime: fakeModelRuntime,
      meteringService: fakeMetering,
      fileService,
      fileQueryPort,
      tokenizer,
      logger,
      downloadFileBuffer: async () => ({
        buffer: pdfBytes,
        mimeType: 'application/pdf',
        fileName: 'mixed-3pages.pdf',
      }),
    });
    const pdfKbDoc = await withTenantTransaction(dbHandle.db, tenantA, (tx) =>
      kbDocumentRepository.createDocument(tx, tenantA, {
        id: IdFactory.kbDocument(),
        kbId: kbGlobalA.id as KbId,
        title: '混合三页 PDF 测试',
        sourceType: 'FILE',
        sourceChannel: 'manual_upload',
        storageFileId: IdFactory.file(),
        originalFileName: 'mixed-3pages.pdf',
        mimeType: 'application/pdf',
        fileSizeBytes: pdfBytes.byteLength,
        createdBy: userA,
      }),
    );
    ocrRequestHistory.length = 0;
    await pdfIngest.executeIngestJob(ctxA, {
      tenantId: tenantA,
      kbId: kbGlobalA.id as KbId,
      documentId: pdfKbDoc.id as KbDocumentId,
      targetVersion: 1,
      sourceType: 'FILE',
      storageFileId: pdfKbDoc.storageFileId as FileId,
    });
    fetchSpy.mockRestore();

    expect(ocrRequestHistory).toHaveLength(1);
    expect(ocrRequestHistory[0]).toEqual({ pageCount: 2, hasPageRange: false });
    const anchoredAssets = await withPlatformAdminTransaction(dbHandle.db, (tx) =>
      tx.execute(`SELECT id, caption FROM kb_chunk_assets WHERE tenant_id = '${tenantA}' AND document_id = '${pdfKbDoc.id}'`),
    );
    expect(anchoredAssets.rows.length).toBeGreaterThanOrEqual(1);
    expect(anchoredAssets.rows[0]?.caption).toBe('热玛吉套餐对比图');

    // 12. 973 T-03：listDocChunks 批量附带 assets、listDocuments keyword 筛选、assertPlatformSharedKb 越权 404、
    // tenants/overview 汇总统计与 listTenantDocumentsAdmin 租户/知识库可读名 + keyword 过滤
    const pdfChunks = await mgmt.listDocChunks(ctxA, kbGlobalA.id as KbId, pdfKbDoc.id as KbDocumentId, 1, 20);
    expect(pdfChunks.items.some((c) => c.assets.some((a) => a.caption === '热玛吉套餐对比图'))).toBe(true);

    const kwFiltered = await mgmt.listDocuments(ctxA, kbGlobalA.id as KbId, {
      keyword: '混合三页',
      page: 1,
      pageSize: 10,
    });
    expect(kwFiltered.total).toBe(1);
    expect(kwFiltered.items[0]?.id).toBe(pdfKbDoc.id);

    // 非 PLATFORM_SHARED 的租户私域库调用 assertPlatformSharedKb 必抛 404 KB_NOT_FOUND
    await expect(mgmt.assertPlatformSharedKb(kbGlobalA.id as KbId)).rejects.toMatchObject({
      code: 'KB_NOT_FOUND',
      httpStatus: 404,
    });
    const verifiedPlatformKb = await mgmt.assertPlatformSharedKb(createdPlatformKbId);
    expect(verifiedPlatformKb.scope).toBe('PLATFORM_SHARED');

    // 跨租户概览包含 summary + tenants
    const tenantsOverview = await mgmt.getTenantsOverviewAdmin();
    expect(tenantsOverview.summary.totalKbs).toBeGreaterThanOrEqual(2);
    expect(tenantsOverview.summary.totalDocs).toBeGreaterThanOrEqual(1);
    expect(tenantsOverview.tenants.some((t) => t.tenantId === tenantA)).toBe(true);

    // 跨租户脱敏文档列表返回 tenantName / kbName 且支持按 tenantId 精确与名称模糊过滤
    const tenantAName = `知识库测试租户A_${tenantA}`;
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.execute(
        `INSERT INTO tenants (id, name) VALUES ('${tenantA}', '${tenantAName}') ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
      );
    });
    const adminDocsById = await mgmt.listTenantDocumentsAdmin({
      keyword: tenantA,
      page: 1,
      pageSize: 20,
    });
    expect(adminDocsById.total).toBeGreaterThanOrEqual(1);
    expect(adminDocsById.items.every((d) => d.tenantId === tenantA)).toBe(true);
    expect(adminDocsById.items[0]?.tenantName).toBe(tenantAName);
    expect(adminDocsById.items[0]?.kbName).toBeTruthy();

    const adminDocsByName = await mgmt.listTenantDocumentsAdmin({
      keyword: tenantAName,
      page: 1,
      pageSize: 20,
    });
    expect(adminDocsByName.total).toBe(adminDocsById.total);
    expect(adminDocsByName.items.some((d) => d.id === pdfKbDoc.id)).toBe(true);

    // 跨租户脱敏文档列表支持按文档标题与知识库名称模糊检索
    const adminDocsByTitle = await mgmt.listTenantDocumentsAdmin({
      keyword: '混合三页',
      page: 1,
      pageSize: 20,
    });
    expect(adminDocsByTitle.items.some((d) => d.id === pdfKbDoc.id)).toBe(true);

    const adminDocsByKbName = await mgmt.listTenantDocumentsAdmin({
      keyword: kbGlobalA.name,
      page: 1,
      pageSize: 20,
    });
    expect(adminDocsByKbName.items.some((d) => d.kbId === kbGlobalA.id)).toBe(true);

    // 管理端平台官方行业库删除守卫：已发布态拒绝删除（409），归档后可删除并清理挂载
    await expect(
      mgmt.deletePlatformKbAdmin({ traceId: IdFactory.trace(), actorId: adminUser }, createdPlatformKbId),
    ).rejects.toMatchObject({ httpStatus: 409 });

    await mgmt.updatePlatformKbAdmin(
      { traceId: IdFactory.trace(), actorId: adminUser },
      createdPlatformKbId,
      { status: 'ARCHIVED' },
    );
    const deleteRes = await mgmt.deletePlatformKbAdmin(
      { traceId: IdFactory.trace(), actorId: adminUser },
      createdPlatformKbId,
    );
    expect(deleteRes.deleted).toBe(true);
    const platformListAfterDel = await mgmt.listPlatformKbsAdmin();
    expect(platformListAfterDel.some((k) => k.id === createdPlatformKbId)).toBe(false);
  });
});
