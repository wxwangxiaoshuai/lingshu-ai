import {
  AppError,
  IdFactory,
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type KbChildChunkId,
  type KbChunkAssetId,
  type KbDocumentId,
  type KbId,
  type KbMetadata,
  type KbParentChunkId,
  type KbSandboxAskBody,
  type KbSandboxAskOutputDto,
  type KbSandboxCitationDto,
  type KbScope,
  type KbSearchHitDto,
  type KbSearchOutputDto,
  type KbSourceTierLabel,
  type Logger,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { KB_CHUNK_TYPE_LABELS } from '@lingshu/shared/kb-labels';
import {
  kbDocumentRepository,
  kbRepository,
  kbSearchRepository,
  tenantRepository,
  withTenantTransaction,
  type KbChunkAssetRow,
  type KbParentChunkRow,
  type KbRawSearchCandidate,
  type KnowledgeBaseRow,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import type { KbSearchInput, KbSearchPort } from '../ports/kb-search.port.js';
import type { TokenizerPort } from '../tokenizer/jieba.tokenizer.js';
import {
  dedupeByParentAndApplyBudget,
  fuseAndWeightCandidates,
  rankRerankedCandidates,
  type FusedCandidate,
} from '../search/rrf-fusion.js';

function resolveSourceTierLabel(scope: KbScope): KbSourceTierLabel {
  if (scope === 'STORE_SCOPED') return '门店专属';
  if (scope === 'TENANT_GLOBAL') return '企业自有';
  return '官方行业参考';
}

export interface KbSearchServiceDeps {
  readonly db: LingShuDb;
  readonly modelRuntime: ModelRuntimeClient;
  readonly tokenizer: TokenizerPort;
  readonly logger: Logger;
  /** 最前置只读积分/冻结预检回调（防止余额不足或冻结时白扣 embedding/rerank 积分） */
  readonly checkCreditBalance?: (ctx: TenantContext, minCredits: number) => Promise<void>;
}

export type KbSearchService = KbSearchPort & {
  searchSandbox(ctx: TenantContext, input: Omit<KbSearchInput, 'callerSource' | 'includeDebugScores'>): Promise<KbSearchOutputDto>;
  askSandbox(ctx: TenantContext, input: KbSandboxAskBody): Promise<KbSandboxAskOutputDto>;
};

/** 解析知识库绑定向量模型目标：具体模型键直连，占位默认键走系统路由 Profile */
function resolveEmbeddingTarget(modelKey: string) {
  if (modelKey && modelKey !== 'embedding.default') {
    return { mode: 'model' as const, modelKey };
  }
  return { mode: 'profile' as const, profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING };
}

/** 校验门店角色检索权限：store_manager / store_operator 严禁通过请求体 storeId 越权访问其他门店知识库 */
function resolveAuthorizedSearchStoreId(ctx: TenantContext, requestedStoreId?: StoreId): {
  currentStoreId: StoreId | undefined;
  isStoreScopedRole: boolean;
} {
  const isStoreScopedRole = ctx.role === 'store_manager' || ctx.role === 'store_operator';
  if (!isStoreScopedRole) {
    return { currentStoreId: requestedStoreId ?? ctx.storeId, isStoreScopedRole: false };
  }
  if (requestedStoreId && requestedStoreId !== ctx.storeId) {
    throw AppError.forbidden('门店角色无权检索其他门店专属知识库');
  }
  return { currentStoreId: ctx.storeId, isStoreScopedRole: true };
}

/** 知识库双事务并行混合检索服务（向量 + 全文 + RRF + 门店加权 + Rerank + 父块归并 + 非阻塞观测日志） */
export function createKbSearchService(deps: KbSearchServiceDeps): KbSearchService {
  async function embedQueryByModelGroup(
    ctx: TenantContext,
    query: string,
    kbs: readonly KnowledgeBaseRow[],
  ): Promise<Map<string, readonly number[]>> {
    const groups = new Map<string, { modelKey: string; dimensions: number }>();
    for (const kb of kbs) {
      const key = `${kb.embeddingModelKey}::${kb.embeddingDimensions}`;
      if (!groups.has(key)) {
        groups.set(key, { modelKey: kb.embeddingModelKey, dimensions: kb.embeddingDimensions });
      }
    }

    const vectorByGroup = new Map<string, readonly number[]>();
    await Promise.all(
      [...groups.entries()].map(async ([groupKey, cfg]) => {
        const res = await deps.modelRuntime.embedding.embedBatch(ctx, {
          target: resolveEmbeddingTarget(cfg.modelKey),
          idempotencyKey: `kb_search_emb:${ctx.traceId}:${groupKey}`,
          texts: [query],
          dimensions: cfg.dimensions,
        });
        if (res.vectors[0]) {
          vectorByGroup.set(groupKey, res.vectors[0]);
        }
      }),
    );
    return vectorByGroup;
  }

  async function recallForTenantScope(
    targetTenantId: TenantContext['tenantId'],
    kbs: readonly KnowledgeBaseRow[],
    vectorByGroup: ReadonlyMap<string, readonly number[]>,
    orTsQuery: string,
    metadataFilter: KbSearchInput['metadataFilter'],
    oversampleLimit: number,
  ): Promise<{ vector: KbRawSearchCandidate[]; fts: KbRawSearchCandidate[] }> {
    if (kbs.length === 0) return { vector: [], fts: [] };
    const allKbIds = kbs.map((k) => k.id as KbId);
    const byGroup = new Map<string, { dimensions: number; kbIds: KbId[] }>();
    for (const kb of kbs) {
      const key = `${kb.embeddingModelKey}::${kb.embeddingDimensions}`;
      const existing = byGroup.get(key) ?? { dimensions: kb.embeddingDimensions, kbIds: [] };
      existing.kbIds.push(kb.id as KbId);
      byGroup.set(key, existing);
    }

    return withTenantTransaction(deps.db, targetTenantId, async (tx) => {
      const vectorResults: KbRawSearchCandidate[] = [];
      for (const [groupKey, group] of byGroup) {
        const queryVector = vectorByGroup.get(groupKey);
        if (!queryVector) continue;
        const rows = await kbSearchRepository.searchVectors(tx, targetTenantId, {
          kbIds: group.kbIds,
          queryVector,
          dimensions: group.dimensions,
          metadataFilter,
          limit: oversampleLimit,
        });
        vectorResults.push(...rows);
      }

      const ftsResults = orTsQuery
        ? await kbSearchRepository.searchFullText(tx, targetTenantId, {
            kbIds: allKbIds,
            orTsQuery,
            metadataFilter,
            limit: oversampleLimit,
          })
        : [];

      return { vector: vectorResults, fts: ftsResults };
    });
  }

  function writeSearchLogSafely(params: {
    ctx: TenantContext;
    input: KbSearchInput;
    kbIds: readonly KbId[];
    hits: readonly KbSearchHitDto[];
    latencyMs: number;
  }): void {
    const topScoreBps = params.hits[0] ? Math.round(Math.max(0, Math.min(1, params.hits[0].score)) * 10000) : 0;
    const hitDocIds = [...new Set(params.hits.map((h) => h.documentId))];
    const hitParentIds = [...new Set(params.hits.map((h) => h.parentChunkId))];
    const hitChildIds = [...new Set(params.hits.map((h) => h.matchedChildChunkId))];

    void withTenantTransaction(deps.db, params.ctx.tenantId, async (tx) => {
      await kbSearchRepository.insertSearchLog(tx, params.ctx.tenantId, {
        id: IdFactory.kbSearchLog(),
        storeId:
          params.ctx.role === 'store_manager' || params.ctx.role === 'store_operator'
            ? (params.ctx.storeId ?? null)
            : (params.input.storeId ?? params.ctx.storeId ?? null),
        callerSource: params.input.callerSource,
        kbIds: params.kbIds,
        querySummary: params.input.query.slice(0, 200),
        topScoreBps,
        hitCount: params.hits.length,
        isZeroHit: params.hits.length === 0,
        hitDocIds,
        hitChunkIds: hitParentIds,
        latencyMs: params.latencyMs,
        traceId: params.ctx.traceId,
      });

      // 仅对本租户私有文档/切片递增命中计数（平台库命中计数归属平台租户，避免跨租户写锁）
      const ownHits = params.hits.filter((h) => h.scope !== 'PLATFORM_SHARED');
      if (ownHits.length > 0) {
        await kbSearchRepository.incrementHitCounts(tx, params.ctx.tenantId, {
          docIds: [...new Set(ownHits.map((h) => h.documentId))],
          parentIds: [...new Set(ownHits.map((h) => h.parentChunkId))],
          childIds: [...new Set(ownHits.map((h) => h.matchedChildChunkId))],
        });
      }
    }).catch((err) => {
      deps.logger.warn(
        { traceId: params.ctx.traceId, tenantId: params.ctx.tenantId, err, hitCount: hitChildIds.length },
        '写入知识库检索观测日志或命中计数失败（已降级忽略）',
      );
    });
  }

  async function executeSearch(
    ctx: TenantContext,
    input: KbSearchInput,
  ): Promise<{ output: KbSearchOutputDto; kbNameMap: Map<string, string> }> {
    const startMs = Date.now();
    const topK = Math.min(KB_CONSTANTS.MAX_TOP_K, Math.max(1, input.topK ?? KB_CONSTANTS.DEFAULT_TOP_K));
    const scoreThreshold = input.scoreThreshold ?? KB_CONSTANTS.DEFAULT_SCORE_THRESHOLD;
    const enableRerank = input.enableRerank ?? true;
    const includePlatformShared = input.includePlatformShared ?? true;
    const { currentStoreId, isStoreScopedRole } = resolveAuthorizedSearchStoreId(ctx, input.storeId);

    // 1) 在租户事务内解析本租户活跃知识库与已挂载平台库 ID
    const isPlatformCaller = ctx.tenantId === PLATFORM_TENANT_ID;
    // F-02 修复：只要 bizScopes 显式为空数组，无论调用方是否传了 input.kbIds，一律跳过租户自有库检索（防跨库越权）
    const skipOwnForScopedPlatformOnly =
      !isPlatformCaller &&
      input.bizScopes !== undefined &&
      input.bizScopes.length === 0;
    const { tenantKbs, mountedPlatformKbIds, tenantIndustry, tenantSubIndustry } = await withTenantTransaction(
      deps.db,
      ctx.tenantId,
      async (tx) => {
        const ownKbs = skipOwnForScopedPlatformOnly
          ? []
          : await kbRepository.listByTenant(tx, ctx.tenantId, {
              // 平台官方库发布态是 PUBLISHED，管理端试跑按指定库读取，不套用商家 ACTIVE 过滤
              status: isPlatformCaller ? undefined : 'ACTIVE',
              scope: isPlatformCaller ? 'PLATFORM_SHARED' : undefined,
              bizScopes: input.bizScopes,
              kbIds: input.kbIds,
            });
        const hasExplicitKbIds = Boolean(input.kbIds && input.kbIds.length > 0);
        const visibleOwn = ownKbs.filter((kb) => {
          if (isPlatformCaller) return kb.status === 'PUBLISHED' || kb.status === 'ACTIVE';
          if (kb.scope === 'TENANT_GLOBAL') return true;
          if (isStoreScopedRole) return Boolean(currentStoreId && kb.storeId === currentStoreId);
          // 老板显式指定 kbIds 或处于企业全局视角时，不被当前 ctx.storeId 静默过滤
          if (ctx.role === 'tenant_owner' && hasExplicitKbIds) return true;
          return !currentStoreId || kb.storeId === currentStoreId;
        });
        const mounted = includePlatformShared
          ? await kbRepository.listActiveMountedPlatformKbIds(tx, ctx.tenantId)
          : [];
        // P1-4：仅非平台租户查询租户行业与细分赛道，避免管理端平台沙箱无效查询或非预期加权
        const tenantRow = isPlatformCaller ? null : await tenantRepository.findById(tx, ctx.tenantId);
        return {
          tenantKbs: visibleOwn,
          mountedPlatformKbIds: mounted,
          tenantIndustry: tenantRow?.industry ?? null,
          tenantSubIndustry: tenantRow?.subIndustry ?? null,
        };
      },
    );

    // 2) 若有挂载平台库，在 PLATFORM_TENANT_ID 事务内筛选 PUBLISHED 平台库（SCOPED 模式下按 bizScopes ∪ recommendedPlatformKbIds ∪ 同主行业官方库取并集）
    let platformKbs: KnowledgeBaseRow[] = [];
    if (mountedPlatformKbIds.length > 0) {
      const targetMountedIds = input.kbIds?.length
        ? mountedPlatformKbIds.filter((id) => input.kbIds!.includes(id))
        : mountedPlatformKbIds;
      if (targetMountedIds.length > 0) {
        const mountedPublished = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
          kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
            scope: 'PLATFORM_SHARED',
            status: 'PUBLISHED',
            kbIds: targetMountedIds,
          }),
        );
        const hasScopedFilter =
          (input.bizScopes !== undefined && input.bizScopes.length > 0) ||
          (input.recommendedPlatformKbIds !== undefined && input.recommendedPlatformKbIds.length > 0) ||
          (input.bizScopes !== undefined && input.bizScopes.length === 0 && input.recommendedPlatformKbIds !== undefined);
        platformKbs = hasScopedFilter
          ? mountedPublished.filter(
              (kb) =>
                Boolean(input.bizScopes?.includes(kb.bizScope)) ||
                Boolean(input.recommendedPlatformKbIds?.includes(kb.id as KbId)) ||
                Boolean(tenantIndustry && kb.industry === tenantIndustry),
            )
          : mountedPublished;
      }
    }

    const allKbs = [...tenantKbs, ...platformKbs];
    if (allKbs.length === 0) {
      const latencyMs = Date.now() - startMs;
      writeSearchLogSafely({ ctx, input, kbIds: [], hits: [], latencyMs });
      return { output: { hits: [], highConfidenceQaMatch: false, latencyMs }, kbNameMap: new Map() };
    }

    // 3) Query 向量化（正常独立计费，受 CHG-04 全局冻结/余额门禁管控）+ 应用层中文分词
    const [vectorByGroup, orTsQuery] = await Promise.all([
      embedQueryByModelGroup(ctx, input.query, allKbs),
      Promise.resolve(deps.tokenizer.toOrTsQuery(input.query)),
    ]);

    // 4) 双事务并行混合召回（零放宽 FORCE RLS；wecom_cs 受众隔离仅作用于官方库，绝不误杀企业自有文档）
    const oversampleLimit = Math.max(topK * 6, 40);
    const platformMetadataFilter: KbMetadata | undefined =
      input.callerSource === 'wecom_cs'
        ? { ...(input.metadataFilter ?? {}), audience: 'customer_facing' }
        : input.metadataFilter;
    const [tenantRecalled, platformRecalled] = await Promise.all([
      recallForTenantScope(ctx.tenantId, tenantKbs, vectorByGroup, orTsQuery, input.metadataFilter, oversampleLimit),
      recallForTenantScope(PLATFORM_TENANT_ID, platformKbs, vectorByGroup, orTsQuery, platformMetadataFilter, oversampleLimit),
    ]);

    const vectorRanked = [...tenantRecalled.vector, ...platformRecalled.vector].sort((a, b) => b.rawScore - a.rawScore);
    const ftsRanked = [...tenantRecalled.fts, ...platformRecalled.fts].sort((a, b) => b.rawScore - a.rawScore);

    // 5) RRF 融合 + 三层知识源与细分赛道正向加权
    let candidates: FusedCandidate[] = fuseAndWeightCandidates({
      vectorRanked,
      ftsRanked,
      currentStoreId,
      tenantSubIndustry,
    });

    if (candidates.length === 0) {
      const latencyMs = Date.now() - startMs;
      writeSearchLogSafely({ ctx, input, kbIds: allKbs.map((k) => k.id as KbId), hits: [], latencyMs });
      return { output: { hits: [], highConfidenceQaMatch: false, latencyMs }, kbNameMap: new Map() };
    }

    // 6) Rerank 精排（双阶段全正向阶梯加权，防冷启动误杀与高分 clamp 打平）
    if (enableRerank) {
      const topCandidates = candidates.slice(0, Math.max(topK * 4, 20));
      const rerankRes = await deps.modelRuntime.rerank.rerank(ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_RERANK },
        idempotencyKey: `kb_search_rerank:${ctx.traceId}`,
        query: input.query,
        documents: topCandidates.map((c) => c.childContent),
        topN: topCandidates.length,
      });
      const rerankScoreMap = new Map<number, number>();
      for (const item of rerankRes.results) {
        rerankScoreMap.set(item.index, item.relevanceScore);
      }
      candidates = rankRerankedCandidates({
        candidates: topCandidates,
        rerankScoreMap,
        currentStoreId,
        tenantSubIndustry,
        scoreThreshold,
      });
    } else {
      // 未开 Rerank 时将 RRF 分归一化用于阈值过滤与展示
      const maxRrf = candidates[0]?.rrfScore || 1;
      candidates = candidates.map((c) => ({ ...c, finalScore: Math.min(1, c.rrfScore / maxRrf) }));
    }

    // 7) 批量加载父块完整正文与关联图片资产引用
    const tenantParentIds = [...new Set(candidates.filter((c) => c.scope !== 'PLATFORM_SHARED').map((c) => c.parentChunkId))];
    const platformParentIds = [...new Set(candidates.filter((c) => c.scope === 'PLATFORM_SHARED').map((c) => c.parentChunkId))];

    const [tenantParents, platformParents] = await Promise.all([
      tenantParentIds.length > 0
        ? withTenantTransaction(deps.db, ctx.tenantId, async (tx) => ({
            parents: await kbSearchRepository.findParentChunksByIds(tx, ctx.tenantId, tenantParentIds),
            assets: await kbDocumentRepository.listAssetsByParentIds(tx, ctx.tenantId, tenantParentIds),
          }))
        : Promise.resolve({ parents: [] as KbParentChunkRow[], assets: [] as KbChunkAssetRow[] }),
      platformParentIds.length > 0
        ? withTenantTransaction(deps.db, PLATFORM_TENANT_ID, async (tx) => ({
            parents: await kbSearchRepository.findParentChunksByIds(tx, PLATFORM_TENANT_ID, platformParentIds),
            assets: await kbDocumentRepository.listAssetsByParentIds(tx, PLATFORM_TENANT_ID, platformParentIds),
          }))
        : Promise.resolve({ parents: [] as KbParentChunkRow[], assets: [] as KbChunkAssetRow[] }),
    ]);

    const parentMap = new Map<string, KbParentChunkRow>();
    for (const p of [...tenantParents.parents, ...platformParents.parents]) parentMap.set(p.id, p);
    const assetsByParent = new Map<string, KbChunkAssetRow[]>();
    for (const a of [...tenantParents.assets, ...platformParents.assets]) {
      const list = assetsByParent.get(a.parentChunkId) ?? [];
      list.push(a);
      assetsByParent.set(a.parentChunkId, list);
    }

    const rawHits: KbSearchHitDto[] = [];
    for (const c of candidates) {
      const parent = parentMap.get(c.parentChunkId);
      if (!parent || !parent.isEnabled) continue;
      const assets = assetsByParent.get(parent.id) ?? [];
      rawHits.push({
        parentChunkId: parent.id as KbParentChunkId,
        matchedChildChunkId: c.childChunkId,
        kbId: c.kbId,
        scope: c.scope,
        sourceTierLabel: resolveSourceTierLabel(c.scope),
        documentId: c.documentId,
        documentTitle: c.documentTitle,
        chunkType: parent.chunkType,
        sectionPath: parent.sectionPath,
        ...(c.pageNo !== null ? { pageNo: c.pageNo } : {}),
        content: parent.content,
        score: Number(c.finalScore.toFixed(4)),
        attachments: assets.map((a) => ({
          assetId: a.id as KbChunkAssetId,
          mediaType: a.mediaType,
          ...(a.caption ? { caption: a.caption } : {}),
          ...(a.pageNo !== null ? { pageNo: a.pageNo } : {}),
        })),
        ...(input.includeDebugScores
          ? {
              debug: {
                ...(c.vectorScore !== undefined ? { vectorScore: Number(c.vectorScore.toFixed(4)) } : {}),
                ...(c.ftsScore !== undefined ? { ftsScore: Number(c.ftsScore.toFixed(4)) } : {}),
                rrfScore: Number(c.rrfScore.toFixed(6)),
                storeBoosted: c.storeBoosted,
                ...(c.rerankScore !== undefined ? { rerankScore: Number(c.rerankScore.toFixed(4)) } : {}),
                matchedChildSnippet: c.childContent.slice(0, 200),
              },
            }
          : {}),
      });
    }

    // 8) 按 parentChunkId 去重归并 + 字符预算截断 + 异步非阻塞观测日志
    const { hits, highConfidenceQaMatch } = dedupeByParentAndApplyBudget({
      hits: rawHits,
      topK,
      maxContextChars: input.maxContextChars,
    });
    const latencyMs = Date.now() - startMs;

    writeSearchLogSafely({
      ctx,
      input,
      kbIds: allKbs.map((k) => k.id as KbId),
      hits,
      latencyMs,
    });

    const kbNameMap = new Map<string, string>(allKbs.map((k) => [k.id, k.name]));
    return { output: { hits, highConfidenceQaMatch, latencyMs }, kbNameMap };
  }

  async function search(ctx: TenantContext, input: KbSearchInput): Promise<KbSearchOutputDto> {
    return (await executeSearch(ctx, input)).output;
  }

  function toMatchLevel(score: number): KbSandboxCitationDto['matchLevel'] {
    if (score >= 0.8) return 'HIGH';
    if (score >= 0.5) return 'MEDIUM';
    return 'LOW';
  }

  function toMatchReasons(hit: KbSearchHitDto): string[] {
    const reasons: string[] = [
      hit.chunkType === 'QA' ? '标准问答优先' : `${KB_CHUNK_TYPE_LABELS[hit.chunkType]}内容`,
    ];
    if (hit.debug?.storeBoosted) reasons.push('本门店专属优先');
    if (typeof hit.debug?.ftsScore === 'number' && hit.debug.ftsScore > 0) reasons.push('关键词命中');
    if (typeof hit.debug?.vectorScore === 'number' && hit.debug.vectorScore > 0) reasons.push('语义匹配');
    return reasons;
  }

  /** 商家端真实 AI 试问：最前置余额预检 → 混合检索 → 0 命中短路省 LLM → 真实客服回复 + [kb:N] 句内引用 */
  async function askSandbox(ctx: TenantContext, input: KbSandboxAskBody): Promise<KbSandboxAskOutputDto> {
    const chatTarget = { mode: 'profile' as const, profileKey: SYSTEM_ROUTING_PROFILE_KEYS.CHAT_FAST };

    // 1) 最前置只读积分与冻结态预检（先估算生成最小积分，避免余额不足时白扣 embedding/rerank）
    if (deps.checkCreditBalance && ctx.tenantId !== PLATFORM_TENANT_ID) {
      let minCredits = 1;
      if (deps.modelRuntime.chat.estimateHold) {
        try {
          const est = await deps.modelRuntime.chat.estimateHold(ctx, {
            target: chatTarget,
            idempotencyKey: `kb_sandbox_ask_est:${ctx.traceId}`,
            messages: [{ role: 'user', content: input.query }],
            maxOutputTokens: 800,
          });
          if (Number.isFinite(est) && est > 0) minCredits = est;
        } catch {
          // 查价降级仍执行基础 >=1 余额与冻结校验
        }
      }
      await deps.checkCreditBalance(ctx, minCredits);
    }

    // 2) 执行混合检索（服务端强制 callerSource='sandbox'）
    const { output, kbNameMap } = await executeSearch(ctx, {
      query: input.query,
      kbIds: input.kbIds,
      storeId: input.storeId,
      includePlatformShared: input.includePlatformShared,
      topK: input.topK,
      scoreThreshold: input.scoreThreshold,
      enableRerank: input.enableRerank,
      callerSource: 'sandbox',
      includeDebugScores: true,
    });

    // 3) 0 命中短路：直接返回 ZERO_HIT，不调 LLM 不扣生成积分
    if (output.hits.length === 0) {
      return { status: 'ZERO_HIT', answer: null, citations: [] };
    }

    const citations: KbSandboxCitationDto[] = output.hits.map((hit, idx) => ({
      index: idx + 1,
      citationKey: `kb_${idx + 1}_${hit.parentChunkId}`,
      kbId: hit.kbId,
      kbName: kbNameMap.get(hit.kbId) ?? '知识库',
      scope: hit.scope,
      documentId: hit.documentId,
      documentTitle: hit.documentTitle,
      parentChunkId: hit.parentChunkId,
      chunkType: hit.chunkType,
      sectionPath: hit.sectionPath,
      ...(hit.pageNo !== undefined ? { pageNo: hit.pageNo } : {}),
      content: hit.content,
      matchLevel: toMatchLevel(hit.score),
      matchReasons: toMatchReasons(hit),
      attachments: hit.attachments,
    }));

    // 4) 使用 XML 标签隔离参考资料与用户提问，防止资料内文本指令注入
    const escXmlAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const refBlocks = citations
      .map((c) => {
        const loc = [c.pageNo ? `第${c.pageNo}页` : null, c.sectionPath.join(' / ') || null]
          .filter(Boolean)
          .join(' · ');
        return `<reference id="kb:${c.index}" title="${escXmlAttr(c.documentTitle)}"${loc ? ` location="${escXmlAttr(loc)}"` : ''}>\n${c.content}\n</reference>`;
      })
      .join('\n\n');

    const chatRes = await deps.modelRuntime.chat.invoke(ctx, {
      target: chatTarget,
      idempotencyKey: `kb_sandbox_ask:${ctx.traceId}`,
      temperature: 0.2,
      maxOutputTokens: 800,
      messages: [
        {
          role: 'system',
          content:
            '你是商家的智能客服助手，正在模拟真实客户接待回答问题。请严格依据 <references> 中的企业资料，用自然、专业、简洁的中文直接回复客户：\n' +
            '1. 严禁编造参考资料中没有的价格、承诺或规则；若资料仅覆盖部分问题，如实说明。\n' +
            '2. 每当你引用某条参考资料中的事实时，必须在该句末尾直接标注对应编号，例如 [kb:1] 或 [kb:2]。\n' +
            '3. 不要输出“根据参考资料”或列出参考资料清单，直接像真实客服一样自然回复即可。',
        },
        {
          role: 'user',
          content: `<references>\n${refBlocks}\n</references>\n\n<customer_question>\n${input.query}\n</customer_question>`,
        },
      ],
    });

    let answer = chatRes.text.trim();
    const hasValidCite = [...answer.matchAll(/\[kb:(\d{1,2})\]/g)].some((m) => {
      const n = Number(m[1]);
      return n >= 1 && n <= citations.length;
    });
    if (!answer) {
      answer = `${citations[0]!.content} [kb:1]`;
    } else if (!hasValidCite) {
      answer = `${answer} [kb:1]`;
    }

    return { status: 'ANSWERED', answer, citations };
  }

  return {
    search,
    searchSandbox(ctx, input) {
      return search(ctx, { ...input, callerSource: 'sandbox', includeDebugScores: true });
    },
    askSandbox,
  };
}
