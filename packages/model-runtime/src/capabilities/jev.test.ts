import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AppError,
  PLATFORM_TENANT_ID,
  type MeteringUsageInput,
  type ModelAssetId,
  type ModelProviderId,
  type ModelRoutingProfileId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb } from '@lingshu/db';
import type {
  DecryptedProviderAccount,
  ModelBillingPort,
  ProtocolExecutor,
} from '../types.js';
import type { ModelConfigCache } from '../infra/config-cache.js';

type ModelConfigSnapshot = Awaited<ReturnType<ModelConfigCache['getSnapshot']>>;
import type { ModelRateLimiter } from '../infra/redis-rate-limiter.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import { createJevCapability } from './jev.js';
import type { JevProtocolDriver } from '../protocols/jev-driver.js';
import { discoverUnifiedProviderModels } from '../protocols/unified-discovery.js';

const MERCHANT_CTX: TenantContext = {
  tenantId: 'tnt_test_jev' as TenantId,
  userId: 'usr_test_jev' as UserId,
  role: 'tenant_owner',
  traceId: 'trc_test_jev' as TraceId,
};

const PLATFORM_CTX: TenantContext = {
  tenantId: PLATFORM_TENANT_ID,
  userId: 'usr_admin_jev' as UserId,
  role: 'platform_admin',
  traceId: 'trc_plat_jev' as TraceId,
};

function makeSnapshot(input: {
  readonly chain: string[];
  readonly maxLabelsPerCall?: number;
  readonly llmThinkingMode?: 'none' | 'toggleable' | 'always_on';
  readonly llmHasLogprobs?: boolean;
}): ModelConfigSnapshot {
  const provVllm: DecryptedProviderAccount = {
    id: 'mprv_vllm' as ModelProviderId,
    providerCode: 'vllm',
    displayName: '内网 vLLM',
    preset: 'custom',
    customProtocol: 'jev_vllm_score',
    customBaseUrl: 'http://127.0.0.1:8000/v1',
    apiKey: '',
    customHeaders: {},
    capabilityOverrides: {},
    defaultTimeoutMs: 10_000,
  };
  const provLlm: DecryptedProviderAccount = {
    id: 'mprv_ds' as ModelProviderId,
    providerCode: 'ds',
    displayName: 'DeepSeek',
    preset: 'deepseek',
    customProtocol: null,
    customBaseUrl: null,
    apiKey: 'sk-test',
    customHeaders: {},
    capabilityOverrides: {},
    defaultTimeoutMs: 30_000,
  };

  const assets = [
    {
      id: 'mast_jev' as ModelAssetId,
      modelKey: 'jev.vllm.bge',
      displayName: 'BGE 裁决小模型',
      providerId: provVllm.id,
      modelType: 'jev' as const,
      providerModelId: 'bge-reranker-v2-m3',
      protocolOverride: null,
      capabilities: ['jev' as const],
      thinkingMode: 'none' as const,
      capabilitySource: 'manual' as const,
      lockedFields: [],
      probeEvidenceJson: {},
      configJson: {
        maxInputTokens: 8_192,
        maxLabelsPerCall: input.maxLabelsPerCall ?? 26,
        calibrationTemperatureBps: 10_000,
        scoreNormalization: 'auto' as const,
      },
      maxOutputTokens: 0,
      status: 'ACTIVE' as const,
    },
    {
      id: 'mast_llm' as ModelAssetId,
      modelKey: 'llm.ds.chat',
      displayName: 'DeepSeek 兜底',
      providerId: provLlm.id,
      modelType: 'llm' as const,
      providerModelId: 'deepseek-chat',
      protocolOverride: null,
      capabilities: input.llmHasLogprobs === false
        ? (['chat', 'structured', 'jev'] as const)
        : (['chat', 'structured', 'logprobs', 'jev'] as const),
      thinkingMode: input.llmThinkingMode ?? 'toggleable',
      capabilitySource: 'manual' as const,
      lockedFields: [],
      probeEvidenceJson: {},
      configJson: { contextWindowTokens: 128_000, maxOutputTokens: 4_096 },
      maxOutputTokens: 4_096,
      status: 'ACTIVE' as const,
    },
  ];

  const profile = {
    id: 'mprf_jev' as ModelRoutingProfileId,
    profileKey: 'jev.default',
    displayName: '通用轻量裁决',
    profileType: 'system' as const,
    ownerModule: 'general',
    requiredCapabilities: ['jev' as const],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off' as const,
    routingMode: 'fixed' as const,
    fixedChainJson: input.chain,
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    defaultMaxOutputTokens: 256,
    attemptTimeoutMs: 10_000,
    totalTimeoutMs: 25_000,
    circuitFailureThreshold: 3,
    circuitCooldownSeconds: 60,
    poolOverride: null,
    tenantMaxConcurrency: 5,
    tenantRpmLimit: 60,
    tenantTpmLimit: 200_000,
    embeddingDimensions: null,
    allowCrossFamilyFallback: false,
    enableOutputModeration: false,
    allowVoiceFallback: false,
    planConcurrencyJson: null,
    status: 'ACTIVE' as const,
  };

  return {
    version: '1',
    loadedAtMs: Date.now(),
    providersById: new Map([
      [provVllm.id, provVllm],
      [provLlm.id, provLlm],
    ]),
    assetsByKey: new Map(assets.map((a) => [a.modelKey, a])) as unknown as ModelConfigSnapshot['assetsByKey'],
    profilesByKey: new Map([[profile.profileKey, profile]]) as unknown as ModelConfigSnapshot['profilesByKey'],
  };
}

function makeDeps(input: {
  readonly snapshot: ModelConfigSnapshot;
  readonly billingPort?: Partial<ModelBillingPort>;
  readonly inputGuardCheck?: (ctx: TenantContext, text: string) => Promise<void>;
}) {
  const recordFailure = vi.fn(async () => {});
  const recordSuccess = vi.fn(async () => {});
  const releaseHold = vi.fn(async () => {});
  const estimateAndHold = vi.fn(async (_ctx: TenantContext, req: { meterKey: string; estimatedUsage: MeteringUsageInput }) => ({
    holdId: `hld_${req.meterKey}`,
    estimatedPoints: 10,
  }));
  const settleCommit = vi.fn(async (_ctx: TenantContext, req: { holdId: string; actualUsage: MeteringUsageInput }) => ({
    ledgerId: 'ldg_1',
    actualPoints: req.actualUsage.mode === 'FLAT_UNIT' ? 5 : 25,
    costCnyMicros: req.actualUsage.mode === 'FLAT_UNIT' ? 1_200 : 8_500,
  }));
  const calculatePlatformCost = vi.fn(async (req: { meterKey: string; actualUsage: MeteringUsageInput }) => ({
    costCnyMicros: req.actualUsage.mode === 'FLAT_UNIT' ? 1_200 : 8_500,
  }));

  const billingPort: ModelBillingPort = {
    getActiveMeterPolicy: vi.fn(async (meterKey: string) => ({
      active: true,
      freeOnFailure: true,
      mode: meterKey.startsWith('jev.') ? ('FLAT_UNIT' as const) : ('LLM_TOKEN' as const),
      chargeStrategy: 'FIXED_POINTS' as const,
    })),
    estimateAndHold,
    settleCommit,
    releaseHold,
    calculateSubCallMetering: vi.fn(async () => ({ points: 5, costCnyMicros: 1_000 })),
    calculatePlatformCost,
    renewHold: vi.fn(async () => ({ renewed: true, status: 'HELD' })),
    ...input.billingPort,
  };

  const deps: PipelineDeps = {
    db: {
      transaction: vi.fn(async () => {}),
    } as unknown as LingShuDb,
    configCache: {
      getSnapshot: async () => input.snapshot,
      invalidateAllInstances: async () => {},
    } as unknown as ModelConfigCache,
    rateLimiter: {
      acquireOrThrow: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
    } as unknown as ModelRateLimiter,
    circuitBreaker: {
      isAllowingTraffic: vi.fn(async () => true),
      recordFailure,
      recordSuccess,
    } as unknown as ModelCircuitBreaker,
    billingPort,
    ...(input.inputGuardCheck ? { inputGuard: { checkInput: input.inputGuardCheck } } : {}),
  };

  return { deps, spies: { recordFailure, recordSuccess, releaseHold, estimateAndHold, settleCommit, calculatePlatformCost } };
}

describe('959 JEV 双层裁决引擎与治理管线 (AC-02 ~ AC-05)', () => {
  it('专用小模型命中 choice / noul / score（含自定义 4 档 criteria），平台试跑正确以 FLAT_UNIT 核算成本', async () => {
    const { deps, spies } = makeDeps({ snapshot: makeSnapshot({ chain: ['jev.vllm.bge', 'llm.ds.chat'] }) });
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async () => {
        throw new Error('should not call LLM');
      }),
      streamText: vi.fn(),
    };
    const jevDriver: JevProtocolDriver = {
      scoreCandidates: vi.fn(async ({ candidateLabels }) => ({
        scores: candidateLabels.map((_lbl: string, i: number) => (i === candidateLabels.length - 1 ? 0.85 : 0.05)),
        inputTokens: 32,
      })),
    };

    const jev = createJevCapability(deps, executor, jevDriver);

    // 1. 平台试跑 choice -> FLAT_UNIT 成本核算
    const choiceRes = await jev.choice(PLATFORM_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_1',
      prompt: '我要投诉你们的服务',
      options: [
        { key: 'pre', label: '售前咨询' },
        { key: 'refund', label: '售后退款' },
        { key: 'escalate', label: '投诉升级' },
      ],
    });
    expect(choiceRes.engineTier).toBe('dedicated_model');
    expect(choiceRes.calibrated).toBe(true);
    expect(choiceRes.winnerKey).toBe('escalate');
    expect(choiceRes.meta.costCnyMicros).toBe(1_200);
    expect(spies.calculatePlatformCost).toHaveBeenCalledWith({
      meterKey: 'jev.vllm.bge',
      actualUsage: { mode: 'FLAT_UNIT', quantity: 1 },
    });

    // 2. score 支持自定义 4 档 criteria
    const scoreRes = await jev.score(PLATFORM_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_2',
      prompt: '线索意愿评估',
      criteria: [
        { key: 'L1', label: '无意愿' },
        { key: 'L2', label: '弱意愿' },
        { key: 'L3', label: '中等意愿' },
        { key: 'L4', label: '强意愿' },
      ],
    });
    expect(scoreRes.engineTier).toBe('dedicated_model');
    expect(scoreRes.calibrated).toBe(true);
    expect(scoreRes.scoreBps).toBeGreaterThan(7_500);
    expect(scoreRes.scoreBps).toBeLessThanOrEqual(10_000);
  });

  it('AC-04(A) & AC-05(B)：专用小模型 503 自动切兜底 LLM logprobs，强制关思考并跨模式释放 FLAT_UNIT 重建 LLM_TOKEN Hold', async () => {
    const { deps, spies } = makeDeps({
      snapshot: makeSnapshot({ chain: ['jev.vllm.bge', 'llm.ds.chat'], llmThinkingMode: 'toggleable' }),
    });
    const generateText = vi.fn(async () => ({
      text: 'B',
      toolCalls: [],
      usage: { inputUncachedTokens: 100, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 },
      topLogprobs: [
        { token: 'B', logprob: -0.05 },
        { token: 'A', logprob: -3.2 },
      ],
    }));
    const jevDriver: JevProtocolDriver = {
      scoreCandidates: vi.fn(async () => {
        throw AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 503, message: 'vLLM 503', retryable: true });
      }),
    };

    const jev = createJevCapability(deps, { generateText, streamText: vi.fn() }, jevDriver);
    const res = await jev.noul(MERCHANT_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_fallback_1',
      prompt: '是否包含违禁词？',
    });

    expect(res.engineTier).toBe('llm_logprobs');
    expect(res.calibrated).toBe(true);
    expect(res.passed).toBe(false);
    expect(res.meta.attempts).toHaveLength(2);
    expect(res.meta.attempts[0]?.status).toBe('FAILED');
    expect(res.meta.attempts[1]?.status).toBe('SUCCEEDED');
    // 确认对 toggleable 兜底模型强制关闭思考（effectiveThinking: 'off'）
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ effectiveThinking: 'off' }),
      }),
    );
    // 确认先建 FLAT_UNIT Hold -> 切链 forceCancel -> 重建 LLM_TOKEN Hold -> 结算 LLM_TOKEN
    expect(spies.estimateAndHold).toHaveBeenNthCalledWith(
      1,
      MERCHANT_CTX,
      expect.objectContaining({ meterKey: 'jev.vllm.bge', estimatedUsage: { mode: 'FLAT_UNIT', quantity: 1 } }),
    );
    expect(spies.releaseHold).toHaveBeenCalledWith(
      MERCHANT_CTX,
      expect.objectContaining({ holdId: 'hld_jev.vllm.bge', forceCancel: true }),
    );
    expect(spies.estimateAndHold).toHaveBeenNthCalledWith(
      2,
      MERCHANT_CTX,
      expect.objectContaining({
        meterKey: 'llm.ds.chat',
        estimatedUsage: expect.objectContaining({ mode: 'LLM_TOKEN' }),
      }),
    );
    expect(spies.settleCommit).toHaveBeenCalledWith(
      MERCHANT_CTX,
      expect.objectContaining({
        holdId: 'hld_llm.ds.chat',
        actualUsage: expect.objectContaining({ mode: 'LLM_TOKEN' }),
      }),
    );
  });

  it('AC-04(B)：兜底 LLM 不支持 logprobs 时节点内降级为 llm_structured_fallback，置信度封顶 <= 8000', async () => {
    const { deps } = makeDeps({
      snapshot: makeSnapshot({ chain: ['llm.ds.chat'], llmHasLogprobs: false }),
    });
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: JSON.stringify({ winnerKey: 'YES', confidenceBps: 9800, reason: '模型自评' }),
        toolCalls: [],
        usage: { inputUncachedTokens: 80, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 0 },
      })),
      streamText: vi.fn(),
    };

    const jev = createJevCapability(deps, executor);
    const res = await jev.noul(MERCHANT_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_struct',
      prompt: '是否合规？',
    });

    expect(res.engineTier).toBe('llm_structured_fallback');
    expect(res.calibrated).toBe(false);
    expect(res.confidenceBps).toBe(8_000);
    expect(res.degradedReason).toBeTruthy();
  });

  it('AC-04(C) & BR-05：超 maxLabelsPerCall 不计熔断并顺延 LLM；全链超限稳定返回 422', async () => {
    // 场景 1：专用模型 maxLabelsPerCall=4，入参 6 选项 -> 跳过不计熔断，顺延 LLM 成功
    const { deps, spies } = makeDeps({
      snapshot: makeSnapshot({ chain: ['jev.vllm.bge', 'llm.ds.chat'], maxLabelsPerCall: 4 }),
    });
    const jevDriver: JevProtocolDriver = {
      scoreCandidates: vi.fn(async () => {
        throw new Error('should not call jevDriver');
      }),
    };
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: 'C',
        toolCalls: [],
        usage: { inputUncachedTokens: 90, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 },
        topLogprobs: [{ token: 'C', logprob: -0.1 }],
      })),
      streamText: vi.fn(),
    };
    const jev = createJevCapability(deps, executor, jevDriver);
    const sixOptions = Array.from({ length: 6 }, (_, i) => ({ key: `K${i}`, label: `类别${i}` }));
    const okRes = await jev.choice(MERCHANT_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_skip_ok',
      prompt: '多分类',
      options: sixOptions,
    });
    expect(okRes.engineTier).toBe('llm_logprobs');
    expect(okRes.meta.attempts[0]?.status).toBe('SKIPPED_CAPABILITY_LIMIT');
    expect(spies.recordFailure).not.toHaveBeenCalled();

    // 场景 2：全链仅含 maxLabelsPerCall=4 的专用模型 -> 返回 422 VALIDATION_FAILED
    const { deps: onlyJevDeps, spies: onlySpies } = makeDeps({
      snapshot: makeSnapshot({ chain: ['jev.vllm.bge'], maxLabelsPerCall: 4 }),
    });
    const onlyJev = createJevCapability(onlyJevDeps, executor, jevDriver);
    await expect(
      onlyJev.choice(MERCHANT_CTX, {
        target: { mode: 'profile', profileKey: 'jev.default' },
        idempotencyKey: 'idem_skip_all',
        prompt: '多分类',
        options: sixOptions,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });
    expect(onlySpies.recordFailure).not.toHaveBeenCalled();
  });

  it('BR-03 / AC-05(A) / BR-09：always_on 拦截、余额不足 0 外调、PLATFORM_ABSORBED 仍触发 inputGuard', async () => {
    // 1. always_on 思考模型运行时拦截 422
    const { deps: alwaysDeps } = makeDeps({
      snapshot: makeSnapshot({ chain: ['llm.ds.chat'], llmThinkingMode: 'always_on' }),
    });
    const jevAlways = createJevCapability(alwaysDeps, { generateText: vi.fn(), streamText: vi.fn() });
    await expect(
      jevAlways.noul(MERCHANT_CTX, {
        target: { mode: 'profile', profileKey: 'jev.default' },
        idempotencyKey: 'idem_always',
        prompt: 'test',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', httpStatus: 422 });

    // 2. 余额不足最前置拦截（0 次外调且不触发 inputGuard）
    const inputGuardCheck = vi.fn(async () => {});
    const scoreCandidates = vi.fn(async () => ({ scores: [0.9, 0.1], inputTokens: 10 }));
    const { deps: poorDeps } = makeDeps({
      snapshot: makeSnapshot({ chain: ['jev.vllm.bge'] }),
      inputGuardCheck,
      billingPort: {
        estimateAndHold: vi.fn(async () => {
          throw AppError.insufficientCredits('积分不足');
        }),
      },
    });
    const jevPoor = createJevCapability(poorDeps, { generateText: vi.fn(), streamText: vi.fn() }, { scoreCandidates });
    await expect(
      jevPoor.noul(MERCHANT_CTX, {
        target: { mode: 'profile', profileKey: 'jev.default' },
        idempotencyKey: 'idem_poor',
        prompt: 'test',
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS' });
    expect(scoreCandidates).not.toHaveBeenCalled();
    expect(inputGuardCheck).not.toHaveBeenCalled();

    // 3. PLATFORM_ABSORBED 免 Hold 路径仍触发 inputGuard（BR-09）
    const absorbedGuard = vi.fn(async () => {});
    const { deps: absorbedDeps } = makeDeps({
      snapshot: makeSnapshot({ chain: ['jev.vllm.bge'] }),
      inputGuardCheck: absorbedGuard,
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({
          active: true,
          freeOnFailure: true,
          mode: 'FLAT_UNIT' as const,
          chargeStrategy: 'PLATFORM_ABSORBED' as const,
        })),
      },
    });
    const jevAbsorbed = createJevCapability(
      absorbedDeps,
      { generateText: vi.fn(), streamText: vi.fn() },
      { scoreCandidates: vi.fn(async () => ({ scores: [0.9, 0.1], inputTokens: 12 })) },
    );
    await jevAbsorbed.noul(MERCHANT_CTX, {
      target: { mode: 'profile', profileKey: 'jev.default' },
      idempotencyKey: 'idem_absorbed',
      prompt: '正常内容',
    });
    expect(absorbedGuard).toHaveBeenCalledTimes(1);
  });
});

describe('959 内置厂商覆写 jev 域自动发现与主类型锁定 (BR-03)', () => {
  let srv: http.Server;
  let mockUrl = '';

  beforeAll(async () => {
    srv = http.createServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'BAAI/bge-reranker-v2-m3' }] }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        if (addr && typeof addr === 'object') mockUrl = `http://127.0.0.1:${addr.port}/v1`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });

  it('内置厂商 capabilityOverrides 覆写 jev_vllm_score 时发现模型并强制锁定 modelType = jev', async () => {
    const account: DecryptedProviderAccount = {
      id: 'mprv_ds_override' as ModelProviderId,
      providerCode: 'ds_override',
      displayName: 'DeepSeek + 覆写 JEV',
      preset: 'deepseek',
      customProtocol: null,
      customBaseUrl: null,
      apiKey: 'sk-test',
      customHeaders: {},
      capabilityOverrides: {
        jev: {
          protocol: 'jev_vllm_score',
          baseUrl: mockUrl,
          apiKey: '',
        },
      },
      defaultTimeoutMs: 10_000,
    };

    const result = await discoverUnifiedProviderModels(account, {
      domain: 'jev',
      catalog: {
        state: 'SYNCED',
        snapshot: { syncedAt: new Date().toISOString(), entries: {} },
        modelCount: 0,
      },
    });

    expect(result.domains).toEqual([{ domain: 'jev', ok: true, checkStatus: 'OK', modelCount: 1 }]);
    expect(result.models).toHaveLength(1);
    // 即使模型名为 bge-reranker-v2-m3，也必须锁定为 jev 而非 embedding/rerank
    expect(result.models[0]?.modelType).toBe('jev');
    expect(result.models[0]?.effectiveProtocol).toBe('jev_vllm_score');
    expect(result.models[0]?.capabilities).toEqual(['jev']);
  });
});
