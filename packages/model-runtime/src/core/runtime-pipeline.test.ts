import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  AppError,
  DEFAULT_AUTO_TIER_RULES,
  IdFactory,
  PLATFORM_TENANT_ID,
  type ModelProviderId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb, ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import type { ModelBillingPort, ProtocolExecutor } from '../types.js';
import type { ModelConfigCache, ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelRateLimiter } from '../infra/redis-rate-limiter.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import { createChatCapability } from '../capabilities/chat.js';
import { createJevCapability } from '../capabilities/jev.js';

function createFixtureSnapshot(): ModelRuntimeSnapshot {
  const now = new Date();
  const provId = 'mprv_ds' as ModelProviderId;
  const prov2Id = 'mprv_qwen' as ModelProviderId;

  const providersById = new Map([
    [
      provId,
      {
        id: provId,
        providerCode: 'deepseek',
        displayName: 'DeepSeek',
        preset: 'custom' as const,
        customProtocol: 'openai_chat' as const,
        customBaseUrl: 'https://mock.local/v1',
        capabilityOverrides: {},
        apiKey: 'sk-test-1',
        customHeaders: {},
        defaultTimeoutMs: 30_000,
      },
    ],
    [
      prov2Id,
      {
        id: prov2Id,
        providerCode: 'aliyun_bailian',
        displayName: '百炼',
        preset: 'custom' as const,
        customProtocol: 'anthropic_messages' as const,
        customBaseUrl: 'https://mock2.local/v1',
        capabilityOverrides: {},
        apiKey: 'sk-test-2',
        customHeaders: {},
        defaultTimeoutMs: 30_000,
      },
    ],
  ]);

  const asset1: ModelAssetRow = {
    id: 'mmod_1',
    providerId: provId,
    modelKey: 'llm.deepseek.deepseek-chat',
    providerModelId: 'deepseek-chat',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'deepseek-chat',
    displayName: 'DeepSeek Chat',
    modelType: 'llm',
    capabilities: ['chat', 'structured', 'logprobs'],
    configJson: { contextWindowTokens: 128_000, maxOutputTokens: 8_192 },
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
  const asset2: ModelAssetRow = {
    ...asset1,
    id: 'mmod_2',
    providerId: prov2Id,
    modelKey: 'llm.aliyun_bailian.qwen-max',
    providerModelId: 'qwen-max',
    protocolOverride: null,
    thinkingMode: 'none' as const,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: 'qwen-max',
    displayName: 'Qwen Max',
    capabilities: ['chat', 'structured', 'vision'],
  };

  const fixedProfile: ModelRoutingProfileRow = {
    id: 'mprf_1',
    profileKey: 'compliance.rewrite',
    displayName: '合规改写',
    description: '',
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off' as const,
    profileType: 'system',
    ownerModule: 'compliance',
    triggerDescription: '',
    requiredCapabilities: ['chat', 'structured'],
    routingMode: 'fixed',
    fixedChainJson: ['llm.deepseek.deepseek-chat', 'llm.aliyun_bailian.qwen-max'],
    fastChainJson: [],
    proChainJson: [],
    autoTierRulesJson: null,
    stickyTtlSeconds: 900,
    canaryConfigJson: null,
    defaultMaxOutputTokens: 2048,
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
    status: 'ACTIVE',
    createdBy: 'usr_1',
    updatedBy: 'usr_1',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const autoTierProfile: ModelRoutingProfileRow = {
    ...fixedProfile,
    id: 'mprf_2',
    profileKey: 'chat.general',
    displayName: '通用智能分级',
    routingMode: 'auto_tier',
    fixedChainJson: [],
    fastChainJson: ['llm.deepseek.deepseek-chat'],
    proChainJson: ['llm.aliyun_bailian.qwen-max'],
    autoTierRulesJson: DEFAULT_AUTO_TIER_RULES,
  };

  return {
    providersById,
    assetsByKey: new Map([
      [asset1.modelKey, asset1],
      [asset2.modelKey, asset2],
    ]),
    profilesByKey: new Map([
      [fixedProfile.profileKey, fixedProfile],
      [autoTierProfile.profileKey, autoTierProfile],
    ]),
    version: '1',
    loadedAtMs: Date.now(),
  };
}

const tenantCtx: TenantContext = {
  traceId: IdFactory.trace() as TraceId,
  tenantId: 'tn_merchant_01' as TenantId,
  userId: 'usr_owner_01' as UserId,
  role: 'tenant_owner',
};

const platformCtx: TenantContext = {
  traceId: IdFactory.trace() as TraceId,
  tenantId: PLATFORM_TENANT_ID,
  userId: 'usr_admin_01' as UserId,
  role: 'platform_admin',
};

function createStubDeps(overrides?: {
  db?: LingShuDb;
  billingPort?: Partial<ModelBillingPort>;
  openModels?: Set<string>;
}) {
  const snapshot = createFixtureSnapshot();
  const openModels = overrides?.openModels ?? new Set<string>();
  const configCache: ModelConfigCache = {
    getSnapshot: async () => snapshot,
    invalidateAllInstances: async () => {},
  };
  const rateLimiter: ModelRateLimiter = {
    acquireOrThrow: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
  };
  const circuitBreaker: ModelCircuitBreaker = {
    getState: async (mk) => ({
      state: openModels.has(mk) ? 'open' : 'closed',
      failures: openModels.has(mk) ? 5 : 0,
      openedAtMs: openModels.has(mk) ? Date.now() : null,
    }),
    isAllowingTraffic: async (mk) => !openModels.has(mk),
    recordSuccess: vi.fn(async () => {}),
    recordFailure: vi.fn(async () => 'closed' as const),
    resetModels: vi.fn(async () => {}),
  };
  const billingPort: ModelBillingPort = {
    getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'LLM_TOKEN' as const })),
    estimateAndHold: vi.fn(async (_ctx, input) => ({ holdId: `hld_${input.meterKey}` })),
    settleCommit: vi.fn(async () => ({ ledgerId: 'ldg_1', actualPoints: 12, costCnyMicros: 5_000 })),
    releaseHold: vi.fn(async () => {}),
    calculateSubCallMetering: vi.fn(async () => ({ points: 6, costCnyMicros: 2_500 })),
    calculatePlatformCost: vi.fn(async () => ({ costCnyMicros: 3_000 })),
    renewHold: vi.fn(async () => ({ renewed: true, status: 'HELD' })),
    ...overrides?.billingPort,
  };
  // 模拟观测写库抛出异常，验证 BR-08 观测异常绝不阻塞主推理
  const brokenDb = {
    transaction: async () => {
      throw new Error('simulated observation DB blip');
    },
  } as unknown as LingShuDb;

  return { db: overrides?.db ?? brokenDb, configCache, rateLimiter, circuitBreaker, billingPort };
}

describe('packages/model-runtime 6 层可靠性治理管线', () => {
  it('只读预估取主备最高价，不冻结或调用模型', async () => {
    const deps = createStubDeps();
    vi.mocked(deps.billingPort.calculateSubCallMetering)
      .mockResolvedValueOnce({ points: 2, costCnyMicros: 100 })
      .mockResolvedValueOnce({ points: 83, costCnyMicros: 1000 });
    const executor = { generateText: vi.fn(), streamText: vi.fn() };
    const chat = createChatCapability(deps, executor);
    const points = await chat.estimateHold(tenantCtx, {
      target: { mode: 'profile', profileKey: 'compliance.rewrite' },
      idempotencyKey: 'estimate_only', messages: [{ role: 'user', content: '测试' }],
    });
    expect(points).toBe(83);
    expect(deps.billingPort.estimateAndHold).not.toHaveBeenCalled();
    expect(executor.generateText).not.toHaveBeenCalled();
  });

  it('AC-01: 主模型 503 失败切换备模型时必须 forceCancel:true 释放旧 Hold 并派生子幂等键重 Hold', async () => {
    const deps = createStubDeps();
    const executor: ProtocolExecutor = {
      generateText: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('upstream 503'), { statusCode: 503 }))
        .mockResolvedValueOnce({
          text: '备模型回复成功',
          toolCalls: [],
          usage: { inputUncachedTokens: 100, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 0 },
        }),
      streamText: vi.fn(),
    };

    const chat = createChatCapability(deps, executor);
    const res = await chat.invoke(tenantCtx, {
      target: { mode: 'profile', profileKey: 'compliance.rewrite' },
      idempotencyKey: 'idem_switch_1',
      messages: [{ role: 'user', content: '请帮我改写文案' }],
    });

    expect(res.text).toBe('备模型回复成功');
    expect(res.meta.modelKey).toBe('llm.aliyun_bailian.qwen-max');
    expect(res.meta.attempts).toHaveLength(2);
    expect(deps.billingPort.releaseHold).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({ holdId: 'hld_llm.deepseek.deepseek-chat', forceCancel: true }),
    );
    expect(deps.billingPort.estimateAndHold).toHaveBeenCalledTimes(2);
    expect(deps.billingPort.settleCommit).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({ holdId: 'hld_llm.aliyun_bailian.qwen-max' }),
    );
    expect(deps.rateLimiter.release).toHaveBeenCalledTimes(1);
  });

  it('AC-02: auto_tier fast 档全熔断单向升档至 pro；pro 档全熔断严禁静默降档并抛 MODEL_CIRCUIT_OPEN', async () => {
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: 'pro 兜底回复',
        toolCalls: [],
        usage: { inputUncachedTokens: 20, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 10, reasoningTokens: 0 },
      })),
      streamText: vi.fn(),
    };

    // fast 熔断 -> 自动升档 pro
    const deps1 = createStubDeps({ openModels: new Set(['llm.deepseek.deepseek-chat']) });
    const chat1 = createChatCapability(deps1, executor);
    const res = await chat1.invoke(tenantCtx, {
      target: { mode: 'profile', profileKey: 'chat.general' },
      idempotencyKey: 'idem_esc_1',
      messages: [{ role: 'user', content: '简短提问' }],
    });
    expect(res.meta.resolvedTier).toBe('pro');
    expect(res.meta.tierDecisionSource).toBe('tier_escalation');
    expect(res.meta.modelKey).toBe('llm.aliyun_bailian.qwen-max');

    // pro 熔断 -> 严禁降档 fast，直接抛 MODEL_CIRCUIT_OPEN
    const deps2 = createStubDeps({ openModels: new Set(['llm.aliyun_bailian.qwen-max']) });
    const chat2 = createChatCapability(deps2, executor);
    await expect(
      chat2.invoke(tenantCtx, {
        target: { mode: 'profile', profileKey: 'chat.general', complexityHint: 'pro' },
        idempotencyKey: 'idem_no_down_1',
        messages: [{ role: 'user', content: '深度分析' }],
      }),
    ).rejects.toMatchObject({ code: 'MODEL_CIRCUIT_OPEN' });
  });

  it('AC-03 / F-01: JSON L3 二次纠错累加四维 Token 结算，L3 仍失败按 freeOnFailure=false 精确结算真实用量', async () => {
    const schema = z.object({ rewritten: z.string(), count: z.number() });
    const deps = createStubDeps({
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: false })),
      },
    });
    const executor: ProtocolExecutor = {
      generateText: vi
        .fn()
        .mockResolvedValueOnce({
          text: '完全不是 JSON 的内容',
          toolCalls: [],
          usage: { inputUncachedTokens: 100, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 40, reasoningTokens: 0 },
        })
        .mockResolvedValueOnce({
          text: '{"rewritten": "还是缺 count"}',
          toolCalls: [],
          usage: { inputUncachedTokens: 120, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 30, reasoningTokens: 0 },
        }),
      streamText: vi.fn(),
    };

    const chat = createChatCapability(deps, executor);
    await expect(
      chat.invoke(tenantCtx, {
        target: { mode: 'profile', profileKey: 'compliance.rewrite' },
        idempotencyKey: 'idem_l3_fail',
        messages: [{ role: 'user', content: '改写' }],
        outputSchema: schema,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_STRUCTURED_OUTPUT_FAILED' });

    // 累加两次调用：input=220, output=70
    expect(deps.billingPort.settleCommit).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({
        actualUsage: expect.objectContaining({ mode: 'LLM_TOKEN', inputUncachedTokens: 220, outputTokens: 70 }),
      }),
    );
  });

  it('AC-06 / F-01: chat.stream 首字吐出后严禁 Fallback 切换备模型，并按 freeOnFailure=false 保守估算结算', async () => {
    const deps = createStubDeps({
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: false })),
      },
    });
    const executor: ProtocolExecutor = {
      generateText: vi.fn(),
      streamText: vi.fn(async function* () {
        yield { type: 'text-delta' as const, delta: '已经输出了一部分内容' };
        throw Object.assign(new Error('stream dropped'), { statusCode: 503 });
      }),
    };

    const chat = createChatCapability(deps, executor);
    const chunks: string[] = [];
    await expect(async () => {
      for await (const c of chat.stream(tenantCtx, {
        target: { mode: 'profile', profileKey: 'compliance.rewrite' },
        idempotencyKey: 'idem_stream_mid_fail',
        messages: [{ role: 'user', content: '流式测试' }],
      })) {
        if (c.type === 'text-delta') chunks.push(c.delta);
      }
    }).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE' });

    expect(chunks).toEqual(['已经输出了一部分内容']);
    // 绝不尝试第 2 个备模型
    expect(executor.streamText).toHaveBeenCalledTimes(1);
    expect(deps.billingPort.settleCommit).toHaveBeenCalledTimes(1);
    expect(deps.rateLimiter.release).toHaveBeenCalledTimes(1);
  });

  it('AC-04 / AC-06: Jev logprobs 校准与不支持模型降级封顶 8000 bps，tn_platform 走 COST_ONLY 免扣积分', async () => {
    const deps = createStubDeps();
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async (input) => {
        if (input.requestLogprobs) {
          return {
            text: 'B',
            toolCalls: [],
            usage: { inputUncachedTokens: 50, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0 },
            topLogprobs: [
              { token: 'B', logprob: -0.05 },
              { token: 'A', logprob: -3.2 },
            ],
          };
        }
        return {
          text: '{"winnerKey":"candidate","confidenceBps":9900,"reason":"更自然"}',
          toolCalls: [],
          usage: { inputUncachedTokens: 60, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 0 },
        };
      }),
      streamText: vi.fn(),
    };

    const jev = createJevCapability(deps, executor);
    // 1. 支持 logprobs 的模型（deepseek-chat）-> calibrated: true，且 platformCtx 走 COST_ONLY 不触发 estimateAndHold
    const r1 = await jev.choice(platformCtx, {
      target: { mode: 'model', modelKey: 'llm.deepseek.deepseek-chat' },
      idempotencyKey: 'idem_jev_cal',
      prompt: '比较候选词',
      options: [
        { key: 'incumbent', label: '现役词' },
        { key: 'candidate', label: '候选词' },
      ],
    });
    expect(r1.calibrated).toBe(true);
    expect(r1.winnerKey).toBe('candidate');
    expect(deps.billingPort.estimateAndHold).not.toHaveBeenCalled();
    expect(deps.billingPort.calculatePlatformCost).toHaveBeenCalledTimes(1);

    // 2. 不支持 logprobs 的模型（qwen-max）-> calibrated: false 且置信度封顶 8000 bps
    const r2 = await jev.choice(platformCtx, {
      target: { mode: 'model', modelKey: 'llm.aliyun_bailian.qwen-max' },
      idempotencyKey: 'idem_jev_deg',
      prompt: '比较候选词',
      options: [
        { key: 'incumbent', label: '现役词' },
        { key: 'candidate', label: '候选词' },
      ],
    });
    expect(r2.calibrated).toBe(false);
    expect(r2.confidenceBps).toBe(8000);
    expect(r2.degradedReason).toBeDefined();
  });

  it('AC-01: 备模型更贵触发 BILLING_INSUFFICIENT_CREDITS 时立即终止切换', async () => {
    const deps = createStubDeps({
      billingPort: {
        estimateAndHold: vi
          .fn()
          .mockResolvedValueOnce({ holdId: 'hld_1' })
          .mockRejectedValueOnce(AppError.insufficientCredits()),
      },
    });
    const executor: ProtocolExecutor = {
      generateText: vi.fn().mockRejectedValueOnce(Object.assign(new Error('503'), { statusCode: 503 })),
      streamText: vi.fn(),
    };

    const chat = createChatCapability(deps, executor);
    await expect(
      chat.invoke(tenantCtx, {
        target: { mode: 'profile', profileKey: 'compliance.rewrite' },
        idempotencyKey: 'idem_insuff',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toMatchObject({ code: 'BILLING_INSUFFICIENT_CREDITS' });
    expect(deps.billingPort.releaseHold).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({ holdId: 'hld_1', forceCancel: true }),
    );
  });

  it('CR-03 / CR-04 回归: freeOnFailure=true 下主动 Abort 有真实 usage 必须实扣，普通零输出失败标记 ALL_ATTEMPTS_FAILED，且观测日志回填真实结算', async () => {
    const insertedRows: Array<Record<string, unknown>> = [];
    const fakeDb = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const fakeTx = {
          execute: vi.fn().mockResolvedValue(undefined),
          insert: vi.fn(() => ({
            values: vi.fn(async (row: Record<string, unknown>) => {
              insertedRows.push(row);
            }),
          })),
        };
        return fn(fakeTx);
      }),
    } as unknown as LingShuDb;

    // 1. 主动 Abort + 有输出有 usage + freeOnFailure: true → 必须走 settleCommit 并回填观测日志
    const ac = new AbortController();
    const deps1 = createStubDeps({
      db: fakeDb,
      billingPort: {
        getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true })),
        settleCommit: vi.fn(async () => ({ ledgerId: 'ldg_abort_settled', actualPoints: 42, costCnyMicros: 12_000 })),
      },
    });
    const executor1: ProtocolExecutor = {
      generateText: vi.fn(),
      streamText: vi.fn(async function* () {
        yield { type: 'text-delta' as const, delta: '已生成半段有效输出' };
        yield {
          type: 'finish' as const,
          usage: { inputUncachedTokens: 80, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 20, reasoningTokens: 0 },
        };
        ac.abort();
        yield { type: 'text-delta' as const, delta: '后续被中止' };
      }),
    };

    const chat1 = createChatCapability(deps1, executor1);
    await expect(async () => {
      for await (const _chunk of chat1.stream(tenantCtx, {
        target: { mode: 'model', modelKey: 'llm.deepseek.deepseek-chat' },
        idempotencyKey: 'idem_abort_usage',
        messages: [{ role: 'user', content: '测试中止结算' }],
        signal: ac.signal,
      })) {
        // consume
      }
    }).rejects.toMatchObject({ code: 'MODEL_ABORTED' });

    expect(deps1.billingPort.settleCommit).toHaveBeenCalledTimes(1);
    expect(deps1.billingPort.releaseHold).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 10));
    expect(insertedRows[0]).toMatchObject({
      status: 'ABORTED',
      ledgerId: 'ldg_abort_settled',
      chargedPoints: 42,
      costCnyMicros: 12_000,
    });

    // 2. 普通上游异常零输出失败（未触发 Abort）→ failureReason 必须是 ALL_ATTEMPTS_FAILED
    const deps2 = createStubDeps({ db: fakeDb });
    const executor2: ProtocolExecutor = {
      generateText: vi.fn(),
      streamText: vi.fn(async function* () {
        throw Object.assign(new Error('upstream 500'), { statusCode: 500 });
        yield { type: 'text-delta' as const, delta: '' };
      }),
    };
    const chat2 = createChatCapability(deps2, executor2);
    await expect(async () => {
      for await (const _chunk of chat2.stream(tenantCtx, {
        target: { mode: 'model', modelKey: 'llm.deepseek.deepseek-chat' },
        idempotencyKey: 'idem_stream_err_zero',
        messages: [{ role: 'user', content: '测试零输出失败' }],
      })) {
        // consume
      }
    }).rejects.toThrow();

    expect(deps2.billingPort.releaseHold).toHaveBeenCalledWith(
      tenantCtx,
      expect.objectContaining({ failureReason: 'ALL_ATTEMPTS_FAILED', forceCancel: true }),
    );
  });

  it('CR-05 回归: Jev 支持 logprobs 但上游未返 topLogprobs 触发降级时，累加两次调用 Token 用量', async () => {
    const deps = createStubDeps();
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async (input) => {
        if (input.requestLogprobs) {
          return {
            text: 'A',
            toolCalls: [],
            usage: { inputUncachedTokens: 40, inputCachedTokens: 10, cacheWriteTokens: 0, outputTokens: 2, reasoningTokens: 0 },
            topLogprobs: [],
          };
        }
        return {
          text: '{"winnerKey":"candidate","confidenceBps":9200,"reason":"二次结构化自评"}',
          toolCalls: [],
          usage: { inputUncachedTokens: 60, inputCachedTokens: 5, cacheWriteTokens: 0, outputTokens: 18, reasoningTokens: 0 },
        };
      }),
      streamText: vi.fn(),
    };

    const jev = createJevCapability(deps, executor);
    const res = await jev.choice(tenantCtx, {
      target: { mode: 'model', modelKey: 'llm.deepseek.deepseek-chat' },
      idempotencyKey: 'idem_jev_double_usage',
      prompt: '比较候选词',
      options: [
        { key: 'incumbent', label: '现役词' },
        { key: 'candidate', label: '候选词' },
      ],
    });

    expect(res.calibrated).toBe(false);
    expect(res.confidenceBps).toBe(8000);
    expect(res.meta.usage).toEqual({
      inputUncachedTokens: 100,
      inputCachedTokens: 15,
      cacheWriteTokens: 0,
      outputTokens: 20,
      reasoningTokens: 0,
    });
  });

  it('933 T1 / TC-03: SubCallBillingContext PLATFORM_WAIVED 跳过用户 Hold 扣费并仅记 COST_ONLY', async () => {
    const deps = createStubDeps();
    const executor: ProtocolExecutor = {
      generateText: vi.fn(async () => ({
        text: '体验版免费试写结果',
        toolCalls: [],
        usage: { inputUncachedTokens: 80, inputCachedTokens: 0, cacheWriteTokens: 0, outputTokens: 40, reasoningTokens: 0 },
      })),
      streamText: vi.fn(),
    };

    const chat = createChatCapability(deps, executor);
    const res = await chat.invoke(tenantCtx, {
      target: { mode: 'profile', profileKey: 'compliance.rewrite' },
      idempotencyKey: 'idem_trial_platform_waived_1',
      billingContext: { mode: 'PLATFORM_WAIVED', reason: 'geo_trial_free_draft' },
      messages: [{ role: 'user', content: '体验版试写' }],
    });

    expect(res.text).toBe('体验版免费试写结果');
    expect(res.meta.chargedPoints).toBe(0);
    expect(res.meta.costCnyMicros).toBeGreaterThanOrEqual(0);
    expect(deps.billingPort.estimateAndHold).not.toHaveBeenCalled();
    expect(deps.billingPort.settleCommit).not.toHaveBeenCalled();
    expect(deps.billingPort.calculatePlatformCost).toHaveBeenCalledTimes(1);
  });

  it('纯工具调用流也必须记录首 token TTFT', async () => {
    const insertedRows: Array<Record<string, unknown>> = [];
    const fakeDb = {
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const fakeTx = {
          execute: vi.fn().mockResolvedValue(undefined),
          insert: vi.fn(() => ({
            values: vi.fn(async (row: Record<string, unknown>) => {
              insertedRows.push(row);
            }),
          })),
        };
        return fn(fakeTx);
      }),
    } as unknown as LingShuDb;
    const deps = createStubDeps({ db: fakeDb });
    const executor: ProtocolExecutor = {
      generateText: vi.fn(),
      streamText: vi.fn(async function* () {
        await new Promise((r) => setTimeout(r, 5));
        yield {
          type: 'tool-call' as const,
          toolCall: { toolCallId: 'tc_geo_1', toolName: 'geo_overview_query', args: {} },
        };
        yield {
          type: 'finish' as const,
          usage: {
            inputUncachedTokens: 40,
            inputCachedTokens: 0,
            cacheWriteTokens: 0,
            outputTokens: 12,
            reasoningTokens: 0,
          },
        };
      }),
    };
    const chat = createChatCapability(deps, executor);
    for await (const _chunk of chat.stream(tenantCtx, {
      target: { mode: 'model', modelKey: 'llm.deepseek.deepseek-chat' },
      idempotencyKey: 'idem_stream_tool_ttft',
      messages: [{ role: 'user', content: '查 GEO 战报' }],
      tools: [
        {
          name: 'geo_overview_query',
          description: '查询 GEO 战报',
          parameters: z.object({}),
        },
      ],
    })) {
      // consume
    }
    await new Promise((r) => setTimeout(r, 10));
    expect(insertedRows[0]?.status).toBe('SUCCEEDED');
    expect(Number(insertedRows[0]?.ttftMs)).toBeGreaterThan(0);
  });
});
