import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IdFactory,
  KB_CONSTANTS,
  OFFICIAL_COMMON_KB_IDS,
  OFFICIAL_KB_IDS,
  PLATFORM_TENANT_ID,
  SYSTEM_KB_SEED_ACTOR_ID,
  createLogger,
  type KbDocumentId,
  type KbId,
  type KbMetadata,
  type StoreId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  createDbPool,
  kbDocumentRepository,
  kbRepository,
  withTenantTransaction,
  type DbPoolHandle,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import {
  OFFICIAL_KB_SEEDS,
  computeSourceTierMultiplier,
  createJiebaTokenizer,
  createKbSearchService,
  createOfficialKbMountService,
  rankRerankedCandidates,
  seedOfficialKnowledgeBases,
  validateOfficialKbSpecs,
  type OfficialKbEmbeddingProvider,
} from './index.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL;
const logger = createLogger('official-kb-integration-test');

/** 确定性 1024 维测试向量（按字符哈希分布，用于真机 pgvector 检索验收，零外部 API 依赖） */
function makeDeterministicVector(text: string, dims = KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS): number[] {
  const vec = new Array<number>(dims).fill(0);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const idx = (code * 31 + i) % dims;
    vec[idx] = (vec[idx] ?? 0) + 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

const TEST_EMBEDDING_MODEL_KEY = 'embedding.test_deterministic';

const deterministicEmbeddingProvider: OfficialKbEmbeddingProvider = {
  modelKey: TEST_EMBEDDING_MODEL_KEY,
  dimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
  async embedBatch(texts) {
    return texts.map((t) => makeDeterministicVector(t));
  },
};

describe('906 纯函数契约：11 个官方库静态校验与双阶段全正向加权（AC-01 / AC-07）', () => {
  it('11 个平台级官方知识库满足篇数、问答数、受众、细分赛道与去黑话契约', () => {
    expect(OFFICIAL_KB_SEEDS).toHaveLength(11);
    expect(() => validateOfficialKbSpecs(OFFICIAL_KB_SEEDS)).not.toThrow();
    const commonCount = OFFICIAL_KB_SEEDS.filter((k) => k.industry === null).length;
    const indCount = OFFICIAL_KB_SEEDS.filter((k) => k.industry !== null).length;
    expect(commonCount).toBe(3);
    expect(indCount).toBe(8);
  });

  it('双阶段全正向阶梯加权：门店 > 企业自有 > 官方精准细分 > 官方通用 > 官方他赛道，且不压破冷启动阈值', () => {
    const storeId = 'str_t1' as StoreId;
    const mStore = computeSourceTierMultiplier(
      { scope: 'STORE_SCOPED', storeId, documentMetadata: {} },
      { currentStoreId: storeId, tenantSubIndustry: 'b2b_saas' },
    );
    const mGlobal = computeSourceTierMultiplier(
      { scope: 'TENANT_GLOBAL', storeId: null, documentMetadata: {} },
      { currentStoreId: storeId, tenantSubIndustry: 'b2b_saas' },
    );
    const mSub = computeSourceTierMultiplier(
      { scope: 'PLATFORM_SHARED', storeId: null, documentMetadata: { subIndustry: 'b2b_saas' } },
      { currentStoreId: storeId, tenantSubIndustry: 'b2b_saas' },
    );
    const mAll = computeSourceTierMultiplier(
      { scope: 'PLATFORM_SHARED', storeId: null, documentMetadata: { subIndustry: 'all' } },
      { currentStoreId: storeId, tenantSubIndustry: 'b2b_saas' },
    );
    const mOther = computeSourceTierMultiplier(
      { scope: 'PLATFORM_SHARED', storeId: null, documentMetadata: { subIndustry: 'legal_finance' } },
      { currentStoreId: storeId, tenantSubIndustry: 'b2b_saas' },
    );

    expect(mStore.multiplier).toBeGreaterThan(mGlobal.multiplier);
    expect(mGlobal.multiplier).toBeGreaterThan(mSub.multiplier);
    expect(mSub.multiplier).toBeGreaterThan(mAll.multiplier);
    expect(mAll.multiplier).toBeGreaterThan(mOther.multiplier);
    expect(mOther.multiplier).toBeGreaterThanOrEqual(1.0);

    // 高分场景（raw=0.95）不得因 Math.min(1, ...) 打平，且冷启动 raw=0.26 不得被 0.25 阈值误杀
    const makeCand = (id: string, scope: 'STORE_SCOPED' | 'TENANT_GLOBAL' | 'PLATFORM_SHARED', sub?: string) => {
      const documentMetadata: KbMetadata = sub ? { subIndustry: sub } : {};
      return {
        childChunkId: id as never,
        parentChunkId: `p_${id}` as never,
        kbId: `kb_${id}` as never,
        scope,
        storeId: scope === 'STORE_SCOPED' ? storeId : null,
        documentId: `doc_${id}` as never,
        documentTitle: id,
        documentMetadata,
        chunkType: 'TEXT' as const,
        sectionPath: [],
        pageNo: null,
        childContent: id,
        rawScore: 0.9,
        rrfScore: 0.02,
        storeBoosted: false,
        finalScore: 0.02,
      };
    };

    const ranked = rankRerankedCandidates({
      candidates: [
        makeCand('official_other', 'PLATFORM_SHARED', 'legal_finance'),
        makeCand('official_sub', 'PLATFORM_SHARED', 'b2b_saas'),
        makeCand('tenant_global', 'TENANT_GLOBAL'),
        makeCand('store_scoped', 'STORE_SCOPED'),
      ],
      rerankScoreMap: new Map([
        [0, 0.95],
        [1, 0.95],
        [2, 0.95],
        [3, 0.95],
      ]),
      currentStoreId: storeId,
      tenantSubIndustry: 'b2b_saas',
      scoreThreshold: 0.25,
    });
    expect(ranked.map((r) => r.documentTitle)).toEqual([
      'store_scoped',
      'tenant_global',
      'official_sub',
      'official_other',
    ]);

    const coldStartRanked = rankRerankedCandidates({
      candidates: [makeCand('official_cold', 'PLATFORM_SHARED', 'all')],
      rerankScoreMap: new Map([[0, 0.26]]),
      scoreThreshold: 0.25,
    });
    expect(coldStartRanked).toHaveLength(1);
  });
});

describe.skipIf(!TEST_DB_URL)('906 真机 PG 集成验收：官方库幂等 Seed、Zero-Overwrite、防串台与三层排序（AC-01 / AC-07 / AC-08）', () => {
  let dbHandle: DbPoolHandle;
  const createdTenantIds: TenantId[] = [];
  const tokenizer = createJiebaTokenizer();
  const officialKbIdList = OFFICIAL_KB_SEEDS.map((s) => s.id);
  let preExistingRealOfficialKbIds = new Set<string>();

  function createMockModelRuntime(rerankScore = 0.88): ModelRuntimeClient {
    return {
      embedding: {
        async embedBatch(_ctx: TenantContext, req: { texts: string[] }) {
          return {
            vectors: req.texts.map((t) => makeDeterministicVector(t)),
            meta: { invocationId: 'inv_emb', modelKey: TEST_EMBEDDING_MODEL_KEY },
            billingSummary: { points: 0, costCnyMicros: 0 },
          };
        },
      },
      rerank: {
        async rerank(_ctx: TenantContext, req: { documents: string[] }) {
          return {
            results: req.documents.map((_doc, index) => ({ index, relevanceScore: rerankScore })),
            meta: { invocationId: 'inv_rerank', modelKey: 'rerank.default' },
            billingSummary: { points: 0, costCnyMicros: 0 },
          };
        },
      },
    } as unknown as ModelRuntimeClient;
  }

  const mockModelRuntime = createMockModelRuntime(0.88);

  beforeAll(async () => {
    dbHandle = createDbPool({ connectionString: TEST_DB_URL!, applicationName: 'test-906-kb', logger });
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      const res = await client.query<{ id: string; embedding_model_key: string }>(
        `SELECT id, embedding_model_key FROM knowledge_bases WHERE tenant_id = $1 AND id = ANY($2::text[])`,
        [PLATFORM_TENANT_ID, officialKbIdList],
      );
      preExistingRealOfficialKbIds = new Set(
        res.rows
          .filter((r) => !r.embedding_model_key.startsWith('embedding.test_'))
          .map((r) => r.id),
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    // 严格清理临时租户产生的数据，并清除本次测试写入的测试假向量官方库（避免污染共享本地 PG）
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      for (const tid of createdTenantIds) {
        await client.query('DELETE FROM kb_search_logs WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM kb_chunk_vectors WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM kb_child_chunks WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM kb_parent_chunks WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM kb_documents WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM kb_tenant_mounts WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM knowledge_bases WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM stores WHERE tenant_id = $1', [tid]);
        await client.query('DELETE FROM tenants WHERE id = $1', [tid]);
      }
      await client.query(
        `UPDATE kb_documents
         SET metadata_json = metadata_json - 'manuallyEdited'
         WHERE tenant_id = $1 AND id = 'kbdoc_off_b2b_01'`,
        [PLATFORM_TENANT_ID],
      );
      // 清理非预先存在真实向量的官方测试库，杜绝假向量残留
      const kbIdsToClean = officialKbIdList.filter((id) => !preExistingRealOfficialKbIds.has(id));
      if (kbIdsToClean.length > 0) {
        await client.query(
          `DELETE FROM kb_chunk_vectors WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, kbIdsToClean],
        );
        await client.query(
          `DELETE FROM kb_child_chunks WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, kbIdsToClean],
        );
        await client.query(
          `DELETE FROM kb_parent_chunks WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, kbIdsToClean],
        );
        await client.query(
          `DELETE FROM kb_documents WHERE tenant_id = $1 AND kb_id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, kbIdsToClean],
        );
        await client.query(
          `DELETE FROM kb_tenant_mounts WHERE kb_id = ANY($1::text[])`,
          [kbIdsToClean],
        );
        await client.query(
          `DELETE FROM knowledge_bases WHERE tenant_id = $1 AND id = ANY($2::text[])`,
          [PLATFORM_TENANT_ID, kbIdsToClean],
        );
      }
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    await dbHandle.close();
  });

  async function seedOwnDoc(
    tenantId: TenantId,
    kbId: KbId,
    title: string,
    content: string,
  ): Promise<void> {
    const docId = IdFactory.kbDocument();
    const parentId = IdFactory.kbParentChunk();
    const childId = IdFactory.kbChildChunk();
    const vec = makeDeterministicVector(content);
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbDocumentRepository.createDocument(tx, tenantId, {
        id: docId,
        kbId,
        title,
        sourceType: 'PLAIN_TEXT',
        sourceChannel: 'manual_upload',
        fileSizeBytes: Buffer.byteLength(content, 'utf8'),
        metadataJson: {},
        createdBy: 'usr_test_owner' as UserId,
      });
      await kbDocumentRepository.insertParentChunks(tx, tenantId, [
        {
          id: parentId,
          kbId,
          documentId: docId,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'TEXT',
          sectionPath: [title],
          content,
        },
      ]);
      await kbDocumentRepository.insertChildChunks(tx, tenantId, [
        {
          id: childId,
          kbId,
          documentId: docId,
          parentChunkId: parentId,
          docVersion: 1,
          chunkIndex: 0,
          chunkType: 'TEXT',
          sectionPath: [title],
          content,
          tokenString: tokenizer.tokenizeForIndex(content),
        },
      ]);
      await kbDocumentRepository.insertChunkVectors(tx, tenantId, [
        {
          id: IdFactory.kbChunkVector(),
          kbId,
          documentId: docId,
          childChunkId: childId,
          docVersion: 1,
          indexVersion: 1,
          embeddingModelKey: TEST_EMBEDDING_MODEL_KEY,
          embeddingDimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
          embedding: vec,
        },
      ]);
      await kbDocumentRepository.updateDocument(tx, tenantId, docId, {
        activeVersion: 1,
        latestVersion: 1,
        status: 'READY',
        charCount: content.length,
      });
      await kbRepository.recalculateStats(tx, tenantId, kbId);
    });
  }

  it('AC-01: 连续两次执行 11 个官方库 Seed 完全幂等，且人工改写文档被 Zero-Overwrite 100% 跳过', async () => {
    const first = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: deterministicEmbeddingProvider,
      tokenizer,
    });
    expect(first.failedDocs).toHaveLength(0);

    const second = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: deterministicEmbeddingProvider,
      tokenizer,
    });
    expect(second.createdKbs).toBe(0);
    expect(second.updatedKbs).toBe(0);
    expect(second.createdDocs).toBe(0);
    expect(second.updatedDocs).toBe(0);
    expect(second.failedDocs).toHaveLength(0);

    // 模拟管理员人工改写 1 篇官方文档，验证第 3 次 Seed 100% 跳过
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
      const doc = await kbDocumentRepository.findDocumentById(
        tx,
        PLATFORM_TENANT_ID,
        'kbdoc_off_b2b_01' as KbDocumentId,
      );
      expect(doc).not.toBeNull();
      await kbDocumentRepository.updateDocument(tx, PLATFORM_TENANT_ID, doc!.id as KbDocumentId, {
        metadataJson: { ...(doc!.metadataJson ?? {}), manuallyEdited: true },
      });
    });

    const third = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: deterministicEmbeddingProvider,
      tokenizer,
    });
    expect(third.skippedDocs).toBeGreaterThanOrEqual(1);

    // 还原人工标记后验证 P1-2：更换 embeddingModelKey 必触发全部官方文档增量重建向量，而非静默跳过
    await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, async (tx) => {
      const doc = await kbDocumentRepository.findDocumentById(
        tx,
        PLATFORM_TENANT_ID,
        'kbdoc_off_b2b_01' as KbDocumentId,
      );
      if (doc) {
        const nextMeta = { ...(doc.metadataJson ?? {}) };
        delete nextMeta.manuallyEdited;
        await kbDocumentRepository.updateDocument(tx, PLATFORM_TENANT_ID, doc.id as KbDocumentId, {
          metadataJson: nextMeta,
        });
      }
    });

    const totalOfficialDocs = OFFICIAL_KB_SEEDS.reduce((sum, kb) => sum + kb.documents.length + 1, 0);
    const v2Provider: OfficialKbEmbeddingProvider = {
      modelKey: 'embedding.test_deterministic_v2',
      dimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
      embedBatch: deterministicEmbeddingProvider.embedBatch,
    };
    const rebuilt = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: v2Provider,
      tokenizer,
    });
    expect(rebuilt.updatedDocs).toBe(totalOfficialDocs);
    expect(rebuilt.unchangedDocs).toBe(0);
    expect(rebuilt.failedDocs).toHaveLength(0);

    // NFR-02：删除 1 篇非人工改写文档后，以 embeddingProvider=null 重跑应降级标记 FAILED 且不阻断；
    // 随后传入有效 embeddingProvider 重跑幂等恢复为 READY
    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(`DELETE FROM kb_chunk_vectors WHERE tenant_id = $1 AND document_id = 'kbdoc_off_b2b_04'`, [PLATFORM_TENANT_ID]);
      await client.query(`DELETE FROM kb_child_chunks WHERE tenant_id = $1 AND document_id = 'kbdoc_off_b2b_04'`, [PLATFORM_TENANT_ID]);
      await client.query(`DELETE FROM kb_parent_chunks WHERE tenant_id = $1 AND document_id = 'kbdoc_off_b2b_04'`, [PLATFORM_TENANT_ID]);
      await client.query(`DELETE FROM kb_documents WHERE tenant_id = $1 AND id = 'kbdoc_off_b2b_04'`, [PLATFORM_TENANT_ID]);
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const degraded = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: null,
      tokenizer,
    });
    expect(degraded.failedDocs).toHaveLength(1);
    expect(degraded.failedDocs[0]).toMatchObject({
      documentId: 'kbdoc_off_b2b_04',
      errorCode: 'EMBEDDING_PROVIDER_UNCONFIGURED',
    });
    const failedDocRow = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      kbDocumentRepository.findDocumentById(tx, PLATFORM_TENANT_ID, 'kbdoc_off_b2b_04' as KbDocumentId),
    );
    expect(failedDocRow?.status).toBe('FAILED');
    expect(failedDocRow?.errorCode).toBe('EMBEDDING_PROVIDER_UNCONFIGURED');

    const recovered = await seedOfficialKnowledgeBases({
      db: dbHandle.db,
      logger,
      specs: OFFICIAL_KB_SEEDS,
      embeddingProvider: deterministicEmbeddingProvider,
      tokenizer,
    });
    expect(recovered.failedDocs).toHaveLength(0);
    const recoveredDocRow = await withTenantTransaction(dbHandle.db, PLATFORM_TENANT_ID, (tx) =>
      kbDocumentRepository.findDocumentById(tx, PLATFORM_TENANT_ID, 'kbdoc_off_b2b_04' as KbDocumentId),
    );
    expect(recoveredDocRow?.status).toBe('READY');
    expect(recoveredDocRow?.errorCode).toBeNull();
  }, 45_000);

  it('AC-07 / AC-08: 畅营家样板验证双阶段三层优先级、wecom_cs 外客防串台（不误杀自有库）与 SCOPED 同行业召回', async () => {
    const tenantId = IdFactory.tenant();
    const storeId = IdFactory.store();
    createdTenantIds.push(tenantId);

    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO tenants (id, name, industry, sub_industry, status)
         VALUES ($1, '畅营家样板测试企业', 'b2b_service', 'b2b_saas', 'ACTIVE')`,
        [tenantId],
      );
      await client.query(
        `INSERT INTO stores (id, tenant_id, name, status)
         VALUES ($1, $2, '杭州总部直营店', 'ACTIVE')`,
        [storeId, tenantId],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const mountSvc = createOfficialKbMountService({ db: dbHandle.db, logger });
    const mounted = await mountSvc.autoMountForTenant(tenantId, 'b2b_service');
    expect(mounted.mountedKbIds).toEqual(
      expect.arrayContaining([...OFFICIAL_COMMON_KB_IDS, OFFICIAL_KB_IDS.IND_B2B_SERVICE]),
    );

    // 创建企业通用价目库（TENANT_GLOBAL）与门店专属优惠库（STORE_SCOPED）
    const globalKbId = IdFactory.kb();
    const storeKbId = IdFactory.kb();
    await withTenantTransaction(dbHandle.db, tenantId, async (tx) => {
      await kbRepository.create(tx, tenantId, {
        id: globalKbId,
        name: '畅营家 2026 官方价目表',
        scope: 'TENANT_GLOBAL',
        bizScope: 'brand_product',
        status: 'ACTIVE',
        embeddingModelKey: TEST_EMBEDDING_MODEL_KEY,
        embeddingDimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
        createdBy: SYSTEM_KB_SEED_ACTOR_ID,
      });
      await kbRepository.create(tx, tenantId, {
        id: storeKbId,
        storeId,
        name: '杭州总部专属优惠',
        scope: 'STORE_SCOPED',
        bizScope: 'brand_product',
        status: 'ACTIVE',
        embeddingModelKey: TEST_EMBEDDING_MODEL_KEY,
        embeddingDimensions: KB_CONSTANTS.DEFAULT_EMBEDDING_DIMENSIONS,
        createdBy: SYSTEM_KB_SEED_ACTOR_ID,
      });
    });

    await seedOwnDoc(
      tenantId,
      globalKbId,
      '畅营家 2026 套餐价目表',
      '畅营家专业版企业数字化获客系统年费价目表：免费 AI 工具无法替代企业闭环，数据安全独立隔离。',
    );
    await seedOwnDoc(
      tenantId,
      storeKbId,
      '杭州总部直营店签约优惠',
      '杭州总部直营店本月免费 AI 体检与企业数字化获客系统签约专享赠送 2 个月陪跑服务。',
    );

    const searchSvc = createKbSearchService({
      db: dbHandle.db,
      modelRuntime: mockModelRuntime,
      tokenizer,
      logger,
    });
    const ctx: TenantContext = {
      tenantId,
      storeId,
      userId: 'usr_test_owner' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_906_search' as TraceId,
    };

    // 1) 开启 Rerank 精排：门店专属 > 企业自有 > 官方行业参考
    const rankedRes = await searchSvc.search(ctx, {
      query: '免费 AI 工具 企业数字化获客系统 价目 优惠 数据安全',
      storeId,
      topK: 10,
      enableRerank: true,
      callerSource: 'agent_chat',
    });
    const scopes = rankedRes.hits.map((h) => h.scope);
    const firstStore = scopes.indexOf('STORE_SCOPED');
    const firstGlobal = scopes.indexOf('TENANT_GLOBAL');
    const firstOfficial = scopes.indexOf('PLATFORM_SHARED');
    expect(firstStore).toBeGreaterThanOrEqual(0);
    expect(firstGlobal).toBeGreaterThan(firstStore);
    expect(firstOfficial).toBeGreaterThan(firstGlobal);
    expect(rankedRes.hits[firstStore]?.sourceTierLabel).toBe('门店专属');
    expect(rankedRes.hits[firstGlobal]?.sourceTierLabel).toBe('企业自有');
    expect(rankedRes.hits[firstOfficial]?.sourceTierLabel).toBe('官方行业参考');

    // 2) wecom_cs 外客视角：正常召回无 audience 的企业自有文档与官方 customer_facing QA，零召回 internal_ops 文档
    const wecomRes = await searchSvc.search(ctx, {
      query: '广告法 极限词 爆款钩子 免费 AI 够用 价目表 数据安全',
      storeId,
      topK: 10,
      enableRerank: true,
      callerSource: 'wecom_cs',
    });
    expect(wecomRes.hits.some((h) => h.scope === 'TENANT_GLOBAL' || h.scope === 'STORE_SCOPED')).toBe(true);
    const officialWecomHits = wecomRes.hits.filter((h) => h.scope === 'PLATFORM_SHARED');
    expect(officialWecomHits.length).toBeGreaterThan(0);
    for (const h of officialWecomHits) {
      expect(h.chunkType).toBe('QA');
      expect(h.kbId).not.toBe(OFFICIAL_KB_IDS.COMPLIANCE_REDLINES);
      expect(h.kbId).not.toBe(OFFICIAL_KB_IDS.VIRAL_GEO_GUIDE);
    }

    // 3) SCOPED 模式（如 legal 仅推荐合规库）：自动纳入同行业官方知识包 kb_official_ind_b2b_service
    const scopedRes = await searchSvc.search(ctx, {
      query: '免费 AI 够用了 数据安全 试用 7 天激活',
      storeId,
      topK: 8,
      bizScopes: ['compliance_legal'],
      recommendedPlatformKbIds: [OFFICIAL_KB_IDS.COMPLIANCE_REDLINES],
      enableRerank: true,
      callerSource: 'agent_chat',
    });
    expect(scopedRes.hits.some((h) => h.kbId === OFFICIAL_KB_IDS.IND_B2B_SERVICE)).toBe(true);

    // 4) AC-07 细分赛道真机检索：同一行业库内，subIndustry='b2b_saas' 文档排序高于 'legal_finance'
    const subIndustryRes = await searchSvc.search(ctx, {
      query: '买单词母库 企业软件与数字化 律所与财税咨询 以案说法 避坑对比评测',
      storeId,
      kbIds: [OFFICIAL_KB_IDS.IND_B2B_SERVICE],
      topK: 20,
      enableRerank: true,
      callerSource: 'agent_chat',
    });
    const saasIdx = subIndustryRes.hits.findIndex((h) => h.documentId === 'kbdoc_off_b2b_02');
    const legalIdx = subIndustryRes.hits.findIndex((h) => h.documentId === 'kbdoc_off_b2b_03');
    expect(saasIdx).toBeGreaterThanOrEqual(0);
    expect(legalIdx).toBeGreaterThan(saasIdx);
  }, 30_000);

  it('AC-07 冷启动租户 C：零自有文档开启 Rerank（低原始分 0.26）不被 scoreThreshold 误杀', async () => {
    const coldTenantId = IdFactory.tenant();
    const coldStoreId = IdFactory.store();
    createdTenantIds.push(coldTenantId);

    const client = await dbHandle.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.is_platform_admin', 'true', true)`);
      await client.query(
        `INSERT INTO tenants (id, name, industry, sub_industry, status)
         VALUES ($1, '冷启动租户C', 'b2b_service', 'b2b_saas', 'ACTIVE')`,
        [coldTenantId],
      );
      await client.query(
        `INSERT INTO stores (id, tenant_id, name, status)
         VALUES ($1, $2, '冷启动默认店', 'ACTIVE')`,
        [coldStoreId, coldTenantId],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const mountSvc = createOfficialKbMountService({ db: dbHandle.db, logger });
    await mountSvc.autoMountForTenant(coldTenantId, 'b2b_service');

    const lowScoreSearchSvc = createKbSearchService({
      db: dbHandle.db,
      modelRuntime: createMockModelRuntime(0.26),
      tokenizer,
      logger,
    });
    const coldCtx: TenantContext = {
      tenantId: coldTenantId,
      storeId: coldStoreId,
      userId: 'usr_cold_owner' as UserId,
      role: 'tenant_owner',
      traceId: 'trc_906_cold' as TraceId,
    };
    const res = await lowScoreSearchSvc.search(coldCtx, {
      query: '免费 AI 够用了 数据安全',
      storeId: coldStoreId,
      topK: 5,
      scoreThreshold: 0.25,
      enableRerank: true,
      callerSource: 'agent_chat',
    });
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits.every((h) => h.scope === 'PLATFORM_SHARED')).toBe(true);
    expect(res.hits[0]?.sourceTierLabel).toBe('官方行业参考');
  }, 30_000);
});
