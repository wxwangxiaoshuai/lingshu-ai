import { describe, expect, it, vi } from 'vitest';
import {
  AppError,
  IdFactory,
  type FileId,
  type ModelProviderId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb, ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import type { ModelConfigCache, ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelRateLimiter } from '../infra/redis-rate-limiter.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import type { ModelBillingPort, ModelFileResolverPort, ProtocolExecutor } from '../types.js';
import { resolveEffectiveRateLimits } from './candidate-planner.js';
import { createEmbeddingCapability, cosineSimilarity } from '../capabilities/embedding.js';
import { createRerankCapability } from '../capabilities/rerank.js';
import { createOcrCapability } from '../capabilities/ocr.js';
import { createModerationCapability } from '../capabilities/moderation.js';
import { createHttpModerationDriver } from '../protocols/moderation-driver.js';
import { createHttpOcrDriver } from '../protocols/ocr-driver.js';
import { redactPayload } from '../domain/redactor.js';
import { inferModelCapabilities, inferModelType } from '../protocols/heuristics.js';

function createModalitySnapshot(): ModelRuntimeSnapshot {
  const now = new Date();
  const provEmb = 'mprv_emb' as ModelProviderId;
  const provRerank = 'mprv_rerank' as ModelProviderId;
  const provOcr = 'mprv_ocr' as ModelProviderId;
  const provMod = 'mprv_mod' as ModelProviderId;

  const providersById = new Map([
    [
      provEmb,
      {
        id: provEmb,
        providerCode: 'aliyun',
        displayName: '百炼',
        preset: 'custom' as const,
        customProtocol: 'embedding_openai' as const,
        customBaseUrl: 'https://example.invalid/v1',
        capabilityOverrides: {},
        apiKey: 'sk-test',
        customHeaders: {},
        defaultTimeoutMs: 30_000,
      },
    ],
    [
      provRerank,
      {
        id: provRerank,
        providerCode: 'jina',
        displayName: 'Jina',
        preset: 'custom' as const,
        customProtocol: 'rerank_standard' as const,
        customBaseUrl: 'https://example.invalid/v1',
        capabilityOverrides: {},
        apiKey: 'sk-test',
        customHeaders: {},
        defaultTimeoutMs: 15_000,
      },
    ],
    [
      provOcr,
      {
        id: provOcr,
        providerCode: 'local_paddle',
        displayName: '私有化 PaddleOCR',
        preset: 'custom' as const,
        customProtocol: 'ocr_paddle' as const,
        customBaseUrl: 'http://127.0.0.1:8080',
        capabilityOverrides: {},
        apiKey: '',
        customHeaders: {},
        defaultTimeoutMs: 60_000,
      },
    ],
    [
      provMod,
      {
        id: provMod,
        providerCode: 'safety',
        displayName: '安全审核',
        preset: 'custom' as const,
        customProtocol: 'moderation_standard' as const,
        customBaseUrl: 'https://example.invalid/v1',
        capabilityOverrides: {},
        apiKey: 'sk-test',
        customHeaders: {},
        defaultTimeoutMs: 15_000,
      },
    ],
  ]);

  const embAsset: ModelAssetRow = {
    id: 'mmod_emb',
    providerId: provEmb,
    modelKey: 'emb.aliyun.text-embedding-v3',
    providerModelId: 'text-embedding-v3',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'text-embedding-v3',
    displayName: '向量 v3',
    modelType: 'embedding',
    capabilities: ['embedding'],
    configJson: { maxInputTokens: 8_192, defaultDimensions: 4, supportedDimensions: [4, 8], maxBatchSize: 2, embeddingFamily: 'text-emb-v3' },
    driftStatus: 'NORMAL',
    driftFingerprint: null,
    driftDetailsJson: null,
    driftDetectedAt: null,
    ignoredDriftFingerprint: null,
    ignoredDriftAt: null,
    ignoredDriftBy: null,
    status: 'ACTIVE',
    createdBy: 'usr_1',
    updatedBy: 'usr_1',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  const rerankAsset: ModelAssetRow = {
    ...embAsset,
    id: 'mmod_rerank',
    providerId: provRerank,
    modelKey: 'rerank.jina.jina-reranker-v2',
    providerModelId: 'jina-reranker-v2',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'jina-reranker-v2',
    displayName: 'Jina Reranker',
    modelType: 'rerank',
    capabilities: ['rerank'],
    configJson: { maxInputTokens: 32_768, maxDocumentsPerCall: 3 },
  };
  const ocrAsset: ModelAssetRow = {
    ...embAsset,
    id: 'mmod_ocr',
    providerId: provOcr,
    modelKey: 'ocr.local_mineru.mineru-v2',
    providerModelId: 'mineru-v2',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'mineru-v2',
    displayName: 'MinerU v2',
    modelType: 'ocr',
    capabilities: ['ocr'],
    configJson: {
      supportedMimeTypes: ['image/png', 'application/pdf'],
      maxPagesPerCall: 20,
      maxFileSizeBytes: 10 * 1024 * 1024,
    },
  };
  const modAsset: ModelAssetRow = {
    ...embAsset,
    id: 'mmod_mod',
    providerId: provMod,
    modelKey: 'mod.safety.omni-moderation',
    providerModelId: 'omni-moderation',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'omni-moderation',
    displayName: '内容安全审核',
    modelType: 'moderation',
    capabilities: ['moderation'],
    configJson: { supportedModalities: ['text', 'image'] },
  };

  const baseProfile: ModelRoutingProfileRow = {
    id: 'mprf_emb',
    profileKey: 'kb.embedding',
    displayName: '知识库向量化',
    description: '',
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off' as const,
    profileType: 'system',
    ownerModule: 'brand_kb',
    triggerDescription: '',
    requiredCapabilities: ['embedding'],
    routingMode: 'fixed',
    fixedChainJson: [embAsset.modelKey],
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    stickyTtlSeconds: 900,
    canaryConfigJson: null,
    defaultMaxOutputTokens: 0,
    attemptTimeoutMs: 10_000,
    totalTimeoutMs: 30_000,
    circuitFailureThreshold: 3,
    circuitCooldownSeconds: 60,
    poolOverride: 'kb_ingest',
    tenantMaxConcurrency: 2,
    tenantRpmLimit: 120,
    tenantTpmLimit: 500_000,
    embeddingDimensions: 4,
    allowCrossFamilyFallback: false,
    enableOutputModeration: false,
    allowVoiceFallback: false,
    planConcurrencyJson: { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 },
    status: 'ACTIVE',
    createdBy: 'usr_1',
    updatedBy: 'usr_1',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  return {
    providersById,
    assetsByKey: new Map([
      [embAsset.modelKey, embAsset],
      [rerankAsset.modelKey, rerankAsset],
      [ocrAsset.modelKey, ocrAsset],
      [modAsset.modelKey, modAsset],
    ]),
    profilesByKey: new Map([
      [baseProfile.profileKey, baseProfile],
      [
        'kb.rerank',
        {
          ...baseProfile,
          id: 'mprf_rerank',
          profileKey: 'kb.rerank',
          requiredCapabilities: ['rerank'],
          fixedChainJson: [rerankAsset.modelKey],
          poolOverride: null,
          embeddingDimensions: null,
        },
      ],
      [
        'doc.ocr',
        {
          ...baseProfile,
          id: 'mprf_ocr',
          profileKey: 'doc.ocr',
          requiredCapabilities: ['ocr'],
          fixedChainJson: [ocrAsset.modelKey],
          embeddingDimensions: null,
        },
      ],
      [
        'safety.moderation',
        {
          ...baseProfile,
          id: 'mprf_mod',
          profileKey: 'safety.moderation',
          requiredCapabilities: ['moderation'],
          fixedChainJson: [modAsset.modelKey],
          poolOverride: null,
          embeddingDimensions: null,
        },
      ],
    ]),
    version: '1',
    loadedAtMs: Date.now(),
  };
}

const tenantCtx: TenantContext = {
  traceId: IdFactory.trace() as TraceId,
  tenantId: 'tn_merchant_978' as TenantId,
  userId: 'usr_owner_978' as UserId,
  role: 'tenant_owner',
  entitlements: { planCode: 'PRO' },
};

function createDeps(overrides?: { billingPort?: Partial<ModelBillingPort>; fileResolver?: ModelFileResolverPort }) {
  const snapshot = createModalitySnapshot();
  const configCache: ModelConfigCache = {
    getSnapshot: async () => snapshot,
    invalidateAllInstances: async () => {},
  };
  const rateLimiter: ModelRateLimiter = {
    acquireOrThrow: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
  };
  const circuitBreaker: ModelCircuitBreaker = {
    getState: async () => ({ state: 'closed', failures: 0, openedAtMs: null }),
    isAllowingTraffic: async () => true,
    recordSuccess: vi.fn(async () => {}),
    recordFailure: vi.fn(async () => 'closed' as const),
    resetModels: vi.fn(async () => {}),
  };
  const billingPort: ModelBillingPort = {
    getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'LLM_TOKEN' as const })),
    estimateAndHold: vi.fn(async (_ctx, input) => ({ holdId: `hld_${input.meterKey}` })),
    settleCommit: vi.fn(async () => ({ ledgerId: 'ldg_978', actualPoints: 5, costCnyMicros: 2_000 })),
    releaseHold: vi.fn(async () => {}),
    calculateSubCallMetering: vi.fn(async () => ({ points: 4, costCnyMicros: 1_500 })),
    calculatePlatformCost: vi.fn(async () => ({ costCnyMicros: 1_000 })),
    renewHold: vi.fn(async () => ({ renewed: true, status: 'HELD' })),
    ...overrides?.billingPort,
  };
  const db = { transaction: async () => undefined } as unknown as LingShuDb;
  return { db, configCache, rateLimiter, circuitBreaker, billingPort, fileResolver: overrides?.fileResolver, snapshot };
}

describe('Feature 978: 四大多模态原语、聚合结算与 kb_ingest 分档限流', () => {
  it('AC-01 / §5负例1: embedBatch 自动分批 L2 归一化；AGGREGATE_TO_PARENT 中途失败早停并回传 partialBillingSummary', async () => {
    const deps = createDeps();
    const embedMany = vi
      .fn()
      .mockResolvedValueOnce({ vectors: [[3, 4, 0, 0], [0, 0, 5, 0]], inputTokens: 20 })
      .mockResolvedValueOnce({ vectors: [[1, 2, 3]], inputTokens: 10 }); // 维度错误（3 != 4）

    const emb = createEmbeddingCapability(deps, { embedMany });

    // 1. 正常 2 条 L2 归一化 + 余弦相似度
    const okDriver = {
      embedMany: vi.fn(async () => ({ vectors: [[3, 4, 0, 0], [3, 4, 0, 0]], inputTokens: 16 })),
    };
    const embOk = createEmbeddingCapability(deps, okDriver);
    const res = await embOk.embedBatch(tenantCtx, {
      target: { mode: 'profile', profileKey: 'kb.embedding' },
      idempotencyKey: 'idem_emb_ok',
      texts: ['品牌介绍', '品牌介绍'],
      billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId: 'hld_parent_1' },
    });
    expect(res.dimensions).toBe(4);
    expect(cosineSimilarity(res.vectors[0]!, res.vectors[1]!)).toBeCloseTo(1, 5);
    expect(res.billingSummary.billingMode).toBe('AGGREGATED_SUB_CALL');
    expect(deps.billingPort.estimateAndHold).not.toHaveBeenCalled();

    // 2. 聚合模式下第 1 批成功后第 2 批维度不匹配 → 抛 MODEL_EMBEDDING_DIMENSION_MISMATCH 且 detail 携带 partialBillingSummary
    await expect(
      emb.embedBatch(tenantCtx, {
        target: { mode: 'profile', profileKey: 'kb.embedding' },
        idempotencyKey: 'idem_emb_fail',
        texts: ['a', 'b', 'c'],
        billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId: 'hld_parent_2' },
      }),
    ).rejects.toMatchObject({
      code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH',
      detail: {
        partialBillingSummary: expect.objectContaining({
          modelKey: 'emb.aliyun.text-embedding-v3',
          points: 4,
          costCnyMicros: 1_500,
        }),
      },
    });
  });

  it('AC-02: rerank.rerank 归一化降序截取 topN，超 maxDocumentsPerCall 抛 MODEL_BATCH_LIMIT_EXCEEDED', async () => {
    const deps = createDeps({
      billingPort: { getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'FLAT_UNIT' as const })) },
    });
    const rerank = createRerankCapability(deps, {
      rerank: vi.fn(async () => ({
        results: [
          { index: 0, relevanceScore: 0.25 },
          { index: 1, relevanceScore: 0.92 },
        ],
        inputTokens: 30,
      })),
    });

    const out = await rerank.rerank(tenantCtx, {
      target: { mode: 'profile', profileKey: 'kb.rerank' },
      idempotencyKey: 'idem_rr_1',
      query: '退款政策',
      documents: ['发货说明', '七天无理由退款'],
      topN: 1,
      returnDocuments: true,
    });
    expect(out.results).toEqual([
      { index: 1, relevanceScore: 0.92, relevanceBps: 9200, document: '七天无理由退款' },
    ]);

    await expect(
      rerank.rerank(tenantCtx, {
        target: { mode: 'profile', profileKey: 'kb.rerank' },
        idempotencyKey: 'idem_rr_limit',
        query: 'q',
        documents: ['1', '2', '3', '4'],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_BATCH_LIMIT_EXCEEDED' });
  });

  it('AC-03 / §5负例2: ocr.parse 校验 MIME 白名单、强制走租户隔离 FileResolver 防 IDOR、脱敏 PDF Base64', async () => {
    const fileResolver: ModelFileResolverPort = {
      resolveFileForInference: vi.fn(async (ctx, fileId) => {
        if (fileId === 'fil_other_tenant') {
          throw AppError.of({ code: 'FILE_NOT_FOUND', httpStatus: 404, message: '引用的文件不存在' });
        }
        expect(ctx.tenantId).toBe(tenantCtx.tenantId);
        return { signedUrl: 'https://cos.example/doc.pdf', mimeType: 'application/pdf', sizeBytes: 1024 };
      }),
    };
    const deps = createDeps({ fileResolver });
    const ocr = createOcrCapability(deps, {
      parse: vi.fn(async () => ({
        markdown: '# 标题',
        pages: [{ pageNumber: 1, content: '# 标题' }],
        pageCount: 1,
        engineType: 'paddleocr' as const,
        tokenUsage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      })),
    });

    // 跨租户 IDOR 拒绝
    await expect(
      ocr.parse(tenantCtx, {
        target: { mode: 'profile', profileKey: 'doc.ocr' },
        idempotencyKey: 'idem_ocr_idor',
        source: { cosFileId: 'fil_other_tenant' as FileId, mimeType: 'application/pdf' },
      }),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });

    // 非白名单 MIME 拦截
    await expect(
      ocr.parse(tenantCtx, {
        target: { mode: 'profile', profileKey: 'doc.ocr' },
        idempotencyKey: 'idem_ocr_mime',
        source: { signedUrl: 'https://cos.example/a.exe', mimeType: 'application/octet-stream' },
      }),
    ).rejects.toMatchObject({ code: 'MODEL_UNSUPPORTED_MEDIA_TYPE' });

    // NFR-03 脱敏验证
    const redacted = redactPayload({
      pdf_base64: 'JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwo+PgplbmRvYmoK',
      uri: 'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwo+PgplbmRvYmoK',
    });
    expect(redacted).not.toContain('JVBERi0xLjQK');
    expect(redacted).toContain('[MEDIA_BASE64_REDACTED]');
  });

  it('AC-04: moderation.check 三态裁决与全通道不可用时 Fail-Close', async () => {
    const deps = createDeps();
    const modBlock = createModerationCapability(deps, {
      check: vi.fn(async () => ({
        categories: [{ category: 'illegal' as const, label: '违法违规', scoreBps: 8500, flagged: true }],
        reasonSummary: '命中违禁内容',
        tokenUsage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      })),
    });
    const res = await modBlock.check(tenantCtx, {
      target: { mode: 'profile', profileKey: 'safety.moderation' },
      idempotencyKey: 'idem_mod_1',
      items: [{ type: 'text', text: '测试文本' }],
    });
    expect(res.decision).toBe('block');

    const modFail = createModerationCapability(deps, {
      check: vi.fn(async () => {
        throw AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 503, message: '审核服务不可用', retryable: true });
      }),
    });
    await expect(
      modFail.check(tenantCtx, {
        target: { mode: 'profile', profileKey: 'safety.moderation' },
        idempotencyKey: 'idem_mod_fail',
        items: [{ type: 'text', text: '测试文本' }],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE' });
  });

  it('AC-06 & V4-01: kb_ingest 按套餐与企业版覆写分档限流；厂商发现按协议/关键字精准推断 modelType', () => {
    const snapshot = createModalitySnapshot();
    const embProfile = snapshot.profilesByKey.get('kb.embedding')!;
    expect(resolveEffectiveRateLimits({ ...tenantCtx, entitlements: { planCode: 'TRIAL' } }, embProfile, 'kb_ingest').maxConcurrency).toBe(1);
    expect(resolveEffectiveRateLimits({ ...tenantCtx, entitlements: { planCode: 'LITE' } }, embProfile, 'kb_ingest').maxConcurrency).toBe(2);
    expect(resolveEffectiveRateLimits({ ...tenantCtx, entitlements: { planCode: 'PRO' } }, embProfile, 'kb_ingest').maxConcurrency).toBe(5);
    expect(resolveEffectiveRateLimits({ ...tenantCtx, entitlements: { planCode: 'ENTERPRISE' } }, embProfile, 'kb_ingest').maxConcurrency).toBe(10);
    expect(
      resolveEffectiveRateLimits(
        { ...tenantCtx, entitlements: { planCode: 'ENTERPRISE', kbIngestConcurrency: 25 } },
        embProfile,
        'kb_ingest',
      ).maxConcurrency,
    ).toBe(25);

    expect(inferModelType('text-embedding-v3', 'embedding_openai')).toBe('embedding');
    expect(inferModelCapabilities('text-embedding-v3', 'embedding_openai')).toEqual(['embedding']);
    expect(inferModelType('BAAI/bge-reranker-v2-m3', 'rerank_standard')).toBe('rerank');
    expect(inferModelCapabilities('BAAI/bge-reranker-v2-m3', 'rerank_standard')).toEqual(['rerank']);
    expect(inferModelType('glm-ocr', 'ocr_zhipu_layout')).toBe('ocr');
    expect(inferModelType('paddle-ocr', 'ocr_paddle')).toBe('ocr');
    expect(inferModelType('aliyun-green', 'moderation_aliyun')).toBe('moderation');
  });

  it('CR-01: VLM 兜底审核拒答/非 JSON 必须 Fail-Close，且 scoreBps=1 不可被误放大为 10000', async () => {
    const mockVlmRefusal: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: '抱歉，我无法处理该高危违规请求。',
        toolCalls: [],
        usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 12, reasoningTokens: 0 },
      })),
      async *streamText() {
        yield { type: 'text-delta', delta: '' };
      },
    };
    const driverRefusal = createHttpModerationDriver(mockVlmRefusal);
    await expect(
      driverRefusal.check({
        provider: {
          id: 'mprv_vlm' as ModelProviderId,
          providerCode: 'vlm',
          displayName: 'VLM',
          preset: 'custom' as const,
          protocol: 'openai_chat' as const,
          baseUrl: 'https://example.invalid/v1',
          apiKey: 'sk-test',
          customHeaders: {},
          defaultTimeoutMs: 15_000,
        },
        providerModelId: 'qwen-vl-max',
        items: [{ type: 'text', text: '高危内容' }],
        reviewBps: 4000,
        blockBps: 8000,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE' });

    const mockVlmLowScore: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: '{"categories":[{"category":"porn","scoreBps":1}],"reasonSummary":"极低风险"}',
        toolCalls: [],
        usage: { inputUncachedTokens: 10, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 0 },
      })),
      async *streamText() {
        yield { type: 'text-delta', delta: '' };
      },
    };
    const driverLow = createHttpModerationDriver(mockVlmLowScore);
    const out = await driverLow.check({
      provider: {
        id: 'mprv_vlm' as ModelProviderId,
        providerCode: 'vlm',
        displayName: 'VLM',
        preset: 'custom' as const,
        protocol: 'openai_chat' as const,
        baseUrl: 'https://example.invalid/v1',
        apiKey: 'sk-test',
        customHeaders: {},
        defaultTimeoutMs: 15_000,
      },
      providerModelId: 'qwen-vl-max',
      items: [{ type: 'text', text: '正常文案' }],
      reviewBps: 4000,
      blockBps: 8000,
      signal: new AbortController().signal,
    });
    expect(out.categories[0]?.scoreBps).toBe(1);
    expect(out.categories[0]?.flagged).toBe(false);
  });

  it('CR-02: 上游调用已成功后 settleCommit 抛异常，严禁记熔断失败、切备重跑或 releaseHold 免单释放', async () => {
    const settleErr = new Error('transient DB timeout during commit');
    const deps = createDeps({
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'FLAT_UNIT' as const })),
        settleCommit: vi.fn(async () => {
          throw settleErr;
        }),
      },
    });
    const parseSpy = vi.fn(async () => ({
      markdown: '# 已完成解析',
      pages: [{ pageNumber: 1, content: '# 已完成解析' }],
      pageCount: 1,
      engineType: 'paddleocr' as const,
      tokenUsage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    }));
    const ocr = createOcrCapability(deps, { parse: parseSpy });

    await expect(
      ocr.parse(tenantCtx, {
        target: { mode: 'profile', profileKey: 'doc.ocr' },
        idempotencyKey: 'idem_ocr_commit_err',
        source: { signedUrl: 'https://cos.example/a.png', mimeType: 'image/png' },
      }),
    ).rejects.toThrow('transient DB timeout during commit');

    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(deps.circuitBreaker.recordFailure).not.toHaveBeenCalled();
    expect(deps.billingPort.releaseHold).not.toHaveBeenCalled();
  });

  it('CR-04: embedBatch 在 FLAT_UNIT 模式下中途 Abort/失败，按已完成批次实际条数结算而非全量条数', async () => {
    const settleCommitSpy = vi.fn(async () => ({ ledgerId: 'ldg_partial', actualPoints: 2, costCnyMicros: 500 }));
    const deps = createDeps({
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: false, mode: 'FLAT_UNIT' as const })),
        settleCommit: settleCommitSpy,
      },
    });
    const embedMany = vi
      .fn()
      .mockResolvedValueOnce({ vectors: [[3, 4, 0, 0], [0, 0, 5, 0]], inputTokens: 20 }) // 批次 1：2 条成功
      .mockResolvedValueOnce({ vectors: [[1, 2, 3]], inputTokens: 10 }); // 批次 2：维度异常

    const emb = createEmbeddingCapability(deps, { embedMany });
    await expect(
      emb.embedBatch(tenantCtx, {
        target: { mode: 'profile', profileKey: 'kb.embedding' },
        idempotencyKey: 'idem_emb_flat_partial',
        texts: ['t1', 't2', 't3'],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_EMBEDDING_DIMENSION_MISMATCH' });

    expect(settleCommitSpy).toHaveBeenCalledTimes(1);
    expect(settleCommitSpy).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({
        actualUsage: { mode: 'FLAT_UNIT', quantity: 2 },
      }),
    );
  });

  it('AC-03: 普通租户调用 PLATFORM_ABSORBED 审核模型时跳过 Hold，走 COST_ONLY 并保留真实租户 COGS', async () => {
    const estimateAndHoldSpy = vi.fn();
    const settleCommitSpy = vi.fn();
    const calculatePlatformCostSpy = vi.fn(async () => ({ costCnyMicros: 67 }));
    const deps = createDeps({
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({
          active: true,
          freeOnFailure: true,
          mode: 'FLAT_UNIT' as const,
          chargeStrategy: 'PLATFORM_ABSORBED' as const,
        })),
        estimateAndHold: estimateAndHoldSpy,
        settleCommit: settleCommitSpy,
        calculatePlatformCost: calculatePlatformCostSpy,
      },
    });
    const mod = createModerationCapability(deps, {
      check: vi.fn(async () => ({
        decision: 'pass' as const,
        categories: [],
        reasonSummary: '合规放行',
        flatUnits: 1,
        tokenUsage: { inputUncachedTokens: 0, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0 },
      })),
    });

    const res = await mod.check(tenantCtx, {
      target: { mode: 'profile', profileKey: 'safety.moderation' },
      idempotencyKey: 'idem_mod_platform_absorbed',
      items: [{ type: 'text', text: '正常营销文案' }],
    });

    expect(res.decision).toBe('pass');
    expect(res.billingSummary).toEqual({
      billingMode: 'COST_ONLY',
      points: 0,
      costCnyMicros: 67,
    });
    expect(estimateAndHoldSpy).not.toHaveBeenCalled();
    expect(settleCommitSpy).not.toHaveBeenCalled();
    expect(calculatePlatformCostSpy).toHaveBeenCalledWith({
      meterKey: 'mod.safety.omni-moderation',
      actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
    });
  });

  it('ocr_zhipu_layout: 调用 /layout_parsing 端点并正确解析 md_results 与 usage', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: 'glm-ocr',
          md_results: '# 营业执照\n名称：灵枢科技有限公司',
          data_info: { num_pages: 1 },
          usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const dummyExecutor: ProtocolExecutor = {
      generateText: vi.fn(),
      async *streamText() {
        yield { type: 'text-delta', delta: '' };
      },
    };
    try {
      const driver = createHttpOcrDriver(dummyExecutor);
      const out = await driver.parse({
        provider: {
          id: 'mprv_zhipu_ocr' as ModelProviderId,
          providerCode: 'zhipu_ocr',
          displayName: '智谱版面解析',
          preset: 'custom' as const,
          protocol: 'ocr_zhipu_layout' as const,
          baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
          apiKey: 'test-key',
          customHeaders: {},
          defaultTimeoutMs: 60_000,
        },
        providerModelId: 'glm-ocr',
        source: { buffer: Buffer.from('fake-png'), mimeType: 'image/png', fileName: 'sample.png' },
        outputFormat: 'markdown',
        signal: new AbortController().signal,
      });

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = fetchSpy.mock.calls[0]!;
      expect(calledUrl).toBe('https://open.bigmodel.cn/api/paas/v4/layout_parsing');
      const sentBody = JSON.parse(String(init?.body)) as { model: string; file: string };
      expect(sentBody.model).toBe('glm-ocr');
      expect(sentBody.file.startsWith('data:image/png;base64,')).toBe(true);
      expect(out.engineType).toBe('zhipu_layout');
      expect(out.pageCount).toBe(1);
      expect(out.markdown).toContain('灵枢科技有限公司');
      expect(out.tokenUsage.inputUncachedTokens).toBe(120);
      expect(out.tokenUsage.outputTokens).toBe(45);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

it('素材查询使用平台豁免时即使模型按量收费，也不能创建或结算商家冻结单',async()=>{
  const deps=createDeps();
  const embedding=createEmbeddingCapability(deps,{
    embedMany:vi.fn(async()=>({vectors:[[3,4,0,0]],inputTokens:8})),
  });
  const result=await embedding.embed(tenantCtx,{
    target:{mode:'profile',profileKey:'kb.embedding'},text:'门头照片',idempotencyKey:'asset_query_test',
    billingContext:{mode:'PLATFORM_WAIVED',reason:'素材搜索'},
  });
  expect(result.billingSummary).toMatchObject({billingMode:'COST_ONLY',points:0});
  expect(deps.billingPort.estimateAndHold).not.toHaveBeenCalled();
  expect(deps.billingPort.settleCommit).not.toHaveBeenCalled();
});
