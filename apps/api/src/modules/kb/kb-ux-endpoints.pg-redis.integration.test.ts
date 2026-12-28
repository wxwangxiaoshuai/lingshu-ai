import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  createDbPool,
  kbDocumentRepository,
  kbRepository,
  tenantAgentBindingRepository,
  tenants,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import { deleteKbPilotTenantChildren, deleteKbPilotSentinel } from '@lingshu/db/test-run';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import {
  assertTestPing,
  requireTestEnv,
  requiredDatabaseUrl,
  runSuiteSetupOnce,
} from '@lingshu/shared/test-env';
import {
  AppError,
  createLogger,
  IdFactory,
  PLATFORM_TENANT_ID,
  type KbDocumentId,
  type KbId,
  type KbParentChunkId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import { createJiebaTokenizer, createKbManagementService, createKbSearchService } from '@lingshu/kb';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';

describe('KB UX Endpoints & Real AI Ask 真机 PG + Redis 集成测试（零残留）', () => {
  let dbHandle: DbPoolHandle;
  let redisHandle: RedisHandle;
  const suffix = randomUUID().slice(0, 8);
  const tenantId = `tn_kb_ux_${suffix}` as TenantId;
  const ownerId = `usr_kb_ux_${suffix}` as UserId;
  const createdPlatformKbIds: KbId[] = [];
  const logger = createLogger('kb-ux-it', 'silent');

  const ownerCtx: TenantContext = {
    tenantId,
    userId: ownerId,
    role: 'tenant_owner',
    traceId: `tr_kb_ux_${suffix}` as TraceId,
  };

  const ensureReady = runSuiteSetupOnce(async () => {
    const live = requireTestEnv({ database: true, redis: true });
    dbHandle = createDbPool({
      connectionString: requiredDatabaseUrl(live),
      applicationName: 'kb-ux-it',
      logger,
    });
    redisHandle = createRedisClient({ url: live.redisUrl!, purpose: 'general', logger });
    await assertTestPing(await dbHandle.ping(), 'PostgreSQL');
    await assertTestPing(await redisHandle.ping(), 'Redis');
    await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
      await tx.insert(tenants).values({ id: tenantId, name: `知识库体验测试企业_${suffix}`, industry: 'beauty' });
    });
  });

  afterAll(async () => {
    if (dbHandle) {
      await withPlatformAdminTransaction(dbHandle.db, async (tx) => {
        for (const pkbId of createdPlatformKbIds) {
          await kbRepository.softDelete(tx, PLATFORM_TENANT_ID, pkbId);
        }
        await deleteKbPilotTenantChildren(tx, tenantId);
        await deleteKbPilotSentinel(tx, tenantId);
      }).catch(() => undefined);
      await dbHandle.close().catch(() => undefined);
    }
    if (redisHandle) {
      await redisHandle.close().catch(() => undefined);
    }
  });

  it('批量文档提交、聚合状态筛选、切片搜索、问答搜索与单删、关联员工透出及官方库预览权限边界', async () => {
    await ensureReady();
    const enqueueSpy = vi.fn().mockResolvedValue(undefined);
    const mockModelRuntime = {
      embedding: { embedBatch: vi.fn().mockResolvedValue({ vectors: [Array.from({ length: 1024 }, () => 0.01)] }) },
      rerank: { rerank: vi.fn().mockResolvedValue({ results: [{ index: 0, relevanceScore: 0.91 }] }) },
      chat: {
        estimateHold: vi.fn().mockResolvedValue(3),
        invoke: vi.fn().mockResolvedValue({ text: '门店营业时间为每日 09:30 至 21:30 [kb:1]。' }),
      },
    } as unknown as ModelRuntimeClient;

    const management = createKbManagementService({
      db: dbHandle.db,
      jobQueue: { enqueue: enqueueSpy } as never,
      fileService: {} as never,
      fileQueryPort: {} as never,
      modelRuntime: mockModelRuntime,
      meteringService: {} as never,
      tokenizer: createJiebaTokenizer(),
      logger,
    });

    // 1. 建自有库 + 绑定数字员工，验证 listMerchantKbs & getKbDetail 均返回 boundAgentNames
    const ownKb = await management.createMerchantKb(ownerCtx, {
      name: `价目手册_${suffix}`,
      scope: 'TENANT_GLOBAL',
      bizScope: 'brand_product',
    });
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      tenantAgentBindingRepository.upsertBoundKbIds(tx, tenantId, {
        agentCode: 'acquisition',
        boundKbIds: [ownKb.id as KbId],
        updatedBy: ownerId,
      }),
    );
    const listed = await management.listMerchantKbs(ownerCtx);
    const foundInList = listed.ownKbs.find((k) => k.id === ownKb.id);
    expect(foundInList?.boundAgentNames.length).toBeGreaterThan(0);
    const detail = await management.getKbDetail(ownerCtx, ownKb.id as KbId);
    expect(detail.boundAgentNames).toEqual(foundInList?.boundAgentNames);

    // 2. 服务端原生批量提交文档（含 1 条重复），验证返回结构化回执不中断
    const batchRes = await management.submitDocumentsBatch(ownerCtx, ownKb.id as KbId, {
      items: [
        { title: '第一份政策', sourceType: 'PLAIN_TEXT', sourceChannel: 'manual_upload', plainText: '重复测试内容A', duplicatePolicy: 'REJECT' },
        { title: '第一份政策副本', sourceType: 'PLAIN_TEXT', sourceChannel: 'manual_upload', plainText: '重复测试内容A', duplicatePolicy: 'REJECT' },
        { title: '第二份政策', sourceType: 'PLAIN_TEXT', sourceChannel: 'manual_upload', plainText: '唯一测试内容B', duplicatePolicy: 'REJECT' },
      ],
    });
    expect(batchRes.createdCount).toBe(2);
    expect(batchRes.duplicateCount).toBe(1);
    expect(batchRes.failedCount).toBe(0);
    expect(batchRes.results[1]?.status).toBe('DUPLICATE');

    // 3. 聚合状态筛选 statusGroup=PROCESSING
    const procDocs = await management.listDocuments(ownerCtx, ownKb.id as KbId, {
      page: 1,
      pageSize: 10,
      statusGroup: 'PROCESSING',
      contentKind: 'material',
    });
    expect(procDocs.total).toBe(2);

    // 4. 构造文档父切片（1 启用 + 1 停用）与 QA 父切片，测试搜索、筛选与单条删除
    const docId = batchRes.results[0]!.document!.id as KbDocumentId;
    const textChunk1 = IdFactory.kbParentChunk();
    const textChunk2 = IdFactory.kbParentChunk();
    const qaChunk1 = IdFactory.kbParentChunk();
    const qaChunk2 = IdFactory.kbParentChunk();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbDocumentRepository.updateDocument(tx, tenantId, docId, { activeVersion: 1, status: 'READY' });
      await kbDocumentRepository.insertParentChunks(tx, tenantId, [
        { id: textChunk1, kbId: ownKb.id as KbId, documentId: docId, docVersion: 1, chunkIndex: 0, chunkType: 'TEXT', sectionPath: ['价格'], content: '水光针体验价 299 元' },
        { id: textChunk2, kbId: ownKb.id as KbId, documentId: docId, docVersion: 1, chunkIndex: 1, chunkType: 'TEXT', sectionPath: ['售后'], content: '七天无理由退款' },
        { id: qaChunk1, kbId: ownKb.id as KbId, documentId: docId, docVersion: 1, chunkIndex: 2, chunkType: 'QA', sectionPath: [], content: '问：几点营业\n答：09:30 至 21:30', qaQuestion: '门店几点营业', qaSimilarQuestions: ['几点开门'], qaAnswer: '09:30 至 21:30' },
        { id: qaChunk2, kbId: ownKb.id as KbId, documentId: docId, docVersion: 1, chunkIndex: 3, chunkType: 'QA', sectionPath: [], content: '问：能停车吗\n答：免费停车 2 小时', qaQuestion: '可以停车吗', qaSimilarQuestions: ['停车场'], qaAnswer: '免费停车 2 小时' },
      ]);
      await kbDocumentRepository.updateParentChunkAndChildrenFlags(tx, tenantId, textChunk2, { isEnabled: false });
      await kbRepository.adjustStats(tx, tenantId, ownKb.id as KbId, { chunkCount: 4 });
    });

    const filteredChunks = await management.listDocChunks(ownerCtx, ownKb.id as KbId, docId, 1, 10, {
      keyword: '退款',
      enabled: 'disabled',
    });
    expect(filteredChunks.total).toBe(1);
    expect(filteredChunks.items[0]?.id).toBe(textChunk2);

    const qaMatched = await management.listQa(ownerCtx, ownKb.id as KbId, 1, 10, '几点开门');
    expect(qaMatched.total).toBe(1);
    expect(qaMatched.items[0]?.id).toBe(qaChunk1);

    // 禁止删除非 QA 切片；允许删除 QA 切片并递减 chunkCount
    await expect(management.deleteQaChunk(ownerCtx, ownKb.id as KbId, textChunk1)).rejects.toThrow();
    await management.deleteQaChunk(ownerCtx, ownKb.id as KbId, qaChunk2);
    const afterDelQa = await management.listQa(ownerCtx, ownKb.id as KbId, 1, 10);
    expect(afterDelQa.total).toBe(1);
    const kbAfterDel = await management.getKbDetail(ownerCtx, ownKb.id as KbId);
    expect(kbAfterDel.chunkCount).toBe(3);

    // 5. 未挂载官方行业库只读预览边界：同行业 PUBLISHED 可预览；跨行业/草稿一律 404
    const beautyPub = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: IdFactory.kb(),
        name: `医美官方库_${suffix}`,
        scope: 'PLATFORM_SHARED',
        industry: 'beauty',
        bizScope: 'compliance_legal',
        status: 'PUBLISHED',
        createdBy: ownerId,
      }),
    );
    const autoPub = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.create(tx, PLATFORM_TENANT_ID, {
        id: IdFactory.kb(),
        name: `汽修官方库_${suffix}`,
        scope: 'PLATFORM_SHARED',
        industry: 'auto',
        bizScope: 'compliance_legal',
        status: 'PUBLISHED',
        createdBy: ownerId,
      }),
    );
    createdPlatformKbIds.push(beautyPub.id as KbId, autoPub.id as KbId);

    const previewOk = await management.listDocuments(ownerCtx, beautyPub.id as KbId, { page: 1, pageSize: 10 });
    expect(previewOk.total).toBe(0);
    await expect(management.listDocuments(ownerCtx, autoPub.id as KbId, { page: 1, pageSize: 10 })).rejects.toMatchObject({
      code: 'KB_NOT_FOUND',
    });
    // 未挂载官方行业库不得绕过挂载批量导出全量问答（P1-1）
    await expect(management.exportQa(ownerCtx, beautyPub.id as KbId, 'csv')).rejects.toMatchObject({
      code: 'KB_NOT_FOUND',
    });

    // 6. 真实 AI 试问 askSandbox：余额不足最前置拦截 + 0 命中短路不调 LLM
    const blockedSearch = createKbSearchService({
      db: dbHandle.db,
      modelRuntime: mockModelRuntime,
      tokenizer: createJiebaTokenizer(),
      logger,
      checkCreditBalance: async () => {
        throw AppError.of({ code: 'BILLING_INSUFFICIENT_CREDITS', httpStatus: 402, message: '积分不足' });
      },
    });
    await expect(
      blockedSearch.askSandbox(ownerCtx, {
        query: '几点营业？',
        includePlatformShared: false,
        topK: 5,
        scoreThreshold: 0.25,
        enableRerank: false,
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS' });
    expect(mockModelRuntime.embedding.embedBatch).not.toHaveBeenCalled();

    const okSearch = createKbSearchService({
      db: dbHandle.db,
      modelRuntime: mockModelRuntime,
      tokenizer: createJiebaTokenizer(),
      logger,
      checkCreditBalance: async () => undefined,
    });
    const zeroRes = await okSearch.askSandbox(ownerCtx, {
      query: '完全不存在的问题XYZ',
      kbIds: [ownKb.id as KbId],
      includePlatformShared: false,
      topK: 5,
      scoreThreshold: 0.25,
      enableRerank: false,
    });
    expect(zeroRes.status).toBe('ZERO_HIT');
    expect(zeroRes.answer).toBeNull();
    expect(mockModelRuntime.chat.invoke).not.toHaveBeenCalled();

    // 7. 构造 1 条可命中的子切片，验证真实 AI 试问命中、调用 LLM、返回 [kb:1] 与脱敏 citations（无 score/latencyMs）
    const childId = IdFactory.kbChildChunk();
    await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
      kbDocumentRepository.insertChildChunks(tx, tenantId, [
        {
          id: childId,
          kbId: ownKb.id as KbId,
          documentId: docId,
          parentChunkId: qaChunk1,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'QA',
          sectionPath: [],
          content: '门店几点营业 09:30 至 21:30',
          tokenString: '门店 几点 营业 09 30 21 30',
          isEnabled: true,
        },
      ]),
    );
    const hitRes = await okSearch.askSandbox(ownerCtx, {
      query: '门店几点营业',
      kbIds: [ownKb.id as KbId],
      includePlatformShared: false,
      topK: 5,
      scoreThreshold: 0,
      enableRerank: true,
    });
    expect(hitRes.status).toBe('ANSWERED');
    expect(hitRes.answer).toContain('[kb:1]');
    expect(hitRes.citations).toHaveLength(1);
    expect(hitRes.citations[0]?.kbName).toBe(ownKb.name);
    expect('score' in (hitRes.citations[0] as unknown as Record<string, unknown>)).toBe(false);
    expect('latencyMs' in (hitRes as unknown as Record<string, unknown>)).toBe(false);
    expect(mockModelRuntime.chat.invoke).toHaveBeenCalledTimes(1);
  });
});
