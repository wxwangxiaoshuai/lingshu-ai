import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_AUTO_TIER_RULES,
  DEFAULT_MODALITY_POLICY_JSON,
  type ModelProviderId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import type { ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import { extractInputSignals, resolveCandidatePlan } from './candidate-planner.js';

const tenantCtx: TenantContext = {
  tenantId: 'tnt_test_926' as TenantId,
  userId: 'usr_test_926' as UserId,
  role: 'tenant_owner',
  traceId: 'trace_926' as TraceId,
};

const alwaysAllowBreaker: ModelCircuitBreaker = {
  async getState() {
    return { state: 'closed', failures: 0, openedAtMs: null };
  },
  async isAllowingTraffic() {
    return true;
  },
  async recordSuccess() {},
  async recordFailure() {
    return 'closed';
  },
  async resetModels() {},
};

function makeSnapshot(profileOverrides?: Partial<ModelRoutingProfileRow>, fastThinkingMode: 'none' | 'toggleable' = 'none'): ModelRuntimeSnapshot {
  const now = new Date();
  const providerId = 'mprv_1' as ModelProviderId;
  const providersById = new Map([
    [
      providerId,
      {
        id: providerId,
        providerCode: 'qianwen',
        displayName: '千问',
        preset: 'aliyun_bailian' as const,
        customProtocol: null,
        customBaseUrl: null,
        apiKey: 'sk-test',
        customHeaders: {},
        capabilityOverrides: {},
        defaultTimeoutMs: 60_000,
      },
    ],
  ]);

  const fastAsset = {
    id: 'mmod_fast',
    providerId,
    modelKey: 'llm.qianwen.qwen-turbo',
    providerModelId: 'qwen-turbo',
    modelSlug: 'qwen-turbo',
    displayName: '千问极速',
    modelType: 'llm' as const,
    protocolOverride: null,
    capabilities: ['chat', 'tool_use', ...(fastThinkingMode === 'toggleable' ? ['reasoning'] : [])],
    thinkingMode: fastThinkingMode,
    capabilitySource: 'manual' as const,
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    configJson: { contextWindowTokens: 128_000, maxOutputTokens: 4096 },
    driftStatus: 'NORMAL' as const,
    driftFingerprint: null,
    driftDetailsJson: null,
    driftDetectedAt: null,
    ignoredDriftFingerprint: null,
    ignoredDriftAt: null,
    ignoredDriftBy: null,
    status: 'ACTIVE' as const,
    createdBy: 'usr_1',
    updatedBy: 'usr_1',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  } as unknown as ModelAssetRow;

  const fastVisionAsset = {
    ...fastAsset,
    id: 'mmod_fast_vl',
    modelKey: 'llm.qianwen.qwen-vl-fast',
    providerModelId: 'qwen-vl-fast',
    capabilities: ['chat', 'tool_use', 'vision'],
  } as unknown as ModelAssetRow;

  const proAsset = {
    ...fastAsset,
    id: 'mmod_pro',
    modelKey: 'llm.qianwen.qwen-vl-max',
    providerModelId: 'qwen-vl-max',
    displayName: '千问视觉旗舰',
    capabilities: ['chat', 'tool_use', 'vision', 'reasoning'],
    thinkingMode: 'always_on' as const,
  } as unknown as ModelAssetRow;

  const profile: ModelRoutingProfileRow = {
    id: 'mprf_std',
    profileKey: 'chat.standard',
    displayName: '标准经营对话',
    description: '',
    ownerModule: 'agent',
    triggerDescription: '',
    requiredCapabilities: ['chat', 'tool_use'],
    modalityPolicyJson: {
      ...DEFAULT_MODALITY_POLICY_JSON,
      image: { mode: 'PRO_NATIVE' },
    },
    thinkingPolicy: 'user_controlled',
    routingMode: 'auto_tier',
    fixedChainJson: [],
    fastChainJson: [fastAsset.modelKey],
    proChainJson: [proAsset.modelKey],
    autoTierRulesJson: { ...DEFAULT_AUTO_TIER_RULES },
    stickyTtlSeconds: 0,
    canaryConfigJson: null,
    defaultMaxOutputTokens: 4096,
    attemptTimeoutMs: 45_000,
    totalTimeoutMs: 90_000,
    circuitFailureThreshold: 5,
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
    ...profileOverrides,
  };

  return {
    providersById,
    assetsByKey: new Map([
      [fastAsset.modelKey, fastAsset],
      [fastVisionAsset.modelKey, fastVisionAsset],
      [proAsset.modelKey, proAsset],
    ]),
    profilesByKey: new Map([[profile.profileKey, profile]]),
    version: 'v1',
    loadedAtMs: Date.now(),
  };
}

describe('926 candidate-planner: PRO_NATIVE 升档与方案 A 双档智能分级', () => {
  it('AC-04：超长 System Prompt + 10 个工具 + 短用户文本，命中 fast 不被误杀', async () => {
    const snapshot = makeSnapshot();
    const tools = Array.from({ length: 10 }, (_, i) => ({
      name: `tool_${i}`,
      description: '工具',
      parameters: z.object({}),
    }));
    const plan = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [
        { role: 'system', content: '系统提示词'.repeat(1200) },
        { role: 'user', content: '你好，帮我查一下今天营业额' },
      ],
      tools,
      snapshot,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(plan.resolvedTier).toBe('fast');
    expect(plan.candidates[0]?.modelKey).toBe('llm.qianwen.qwen-turbo');
  });

  it('AC-04：本轮用户正文 >= 1500 字升档 pro；历史长消息不影响本轮短追问', async () => {
    const snapshot = makeSnapshot();
    const sig = extractInputSignals([
      { role: 'system', content: 'S'.repeat(5000) },
      { role: 'user', content: '旧'.repeat(2000) },
      { role: 'assistant', content: '好的' },
      { role: 'user', content: '再总结下' },
    ]);
    expect(sig.latestUserMessageChars).toBe(4);

    const shortFollowup = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [
        { role: 'user', content: '旧'.repeat(2000) },
        { role: 'assistant', content: '好的' },
        { role: 'user', content: '再总结下' },
      ],
      snapshot,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(shortFollowup.resolvedTier).toBe('fast');

    const longTurn = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [{ role: 'user', content: '长'.repeat(1600) }],
      snapshot,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(longTurn.resolvedTier).toBe('pro');
  });

  it('AC-03：PRO_NATIVE 第 1 轮发图与携带历史原图的第 2 轮纯文本追问均强制升档 pro（优先于思考关闭态）', async () => {
    const snapshot = makeSnapshot();
    const turn2WithHistoryImage = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '看看这张海报' },
            { type: 'image', imageUrl: 'https://example.com/a.png' },
          ],
        },
        { role: 'assistant', content: '这是一张门店海报' },
        { role: 'user', content: '把标题改得更有吸引力' },
      ],
      callerOverrides: { enableThinking: false },
      snapshot,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(turn2WithHistoryImage.resolvedTier).toBe('pro');
    expect(turn2WithHistoryImage.tierDecisionSource).toBe('rule_engine');
    expect(turn2WithHistoryImage.candidates[0]?.modelKey).toBe('llm.qianwen.qwen-vl-max');
  });

  it('AC-04：NATIVE 全链原生视觉允许短文本+单图命中视觉快链 fast（不再被旧视觉硬规则强切 pro）', async () => {
    const snapshot = makeSnapshot({
      fastChainJson: ['llm.qianwen.qwen-vl-fast'],
      modalityPolicyJson: {
        ...DEFAULT_MODALITY_POLICY_JSON,
        image: { mode: 'NATIVE' },
      },
    });
    const plan = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '这是什么商品？' },
            { type: 'image', imageUrl: 'https://example.com/item.png' },
          ],
        },
      ],
      snapshot,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(plan.resolvedTier).toBe('fast');
    expect(plan.candidates[0]?.modelKey).toBe('llm.qianwen.qwen-vl-fast');
  });

  it('auto_tier 深度思考：快链含 none 模型时开启思考硬升档 pro；快链支持思考时留在 fast', async () => {
    const snapFastNone = makeSnapshot(undefined, 'none');
    const rUpgrade = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [{ role: 'user', content: '分析一下' }],
      callerOverrides: { enableThinking: true },
      snapshot: snapFastNone,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(rUpgrade.resolvedTier).toBe('pro');

    const snapFastToggle = makeSnapshot(undefined, 'toggleable');
    const rStayFast = await resolveCandidatePlan({
      ctx: tenantCtx,
      target: { mode: 'profile', profileKey: 'chat.standard' },
      messages: [{ role: 'user', content: '分析一下' }],
      callerOverrides: { enableThinking: true },
      snapshot: snapFastToggle,
      circuitBreaker: alwaysAllowBreaker,
    });
    expect(rStayFast.resolvedTier).toBe('fast');
  });
});
