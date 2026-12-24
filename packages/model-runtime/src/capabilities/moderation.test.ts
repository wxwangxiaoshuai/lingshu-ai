import { describe, expect, it, vi } from 'vitest';
import {
  AppError,
  type ModelProviderId,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { LingShuDb, ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import {
  candidateSupportsNeed,
  createModerationCapability,
  resolveCandidateModalities,
  resolveModerationNeed,
} from './moderation.js';
import type { PipelineDeps } from '../core/runtime-pipeline.js';
import type { ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ResolvedModelCandidate } from '../types.js';
import type { ModerationProtocolDriver } from '../protocols/moderation-driver.js';

function makeCandidate(overrides: {
  protocol: string;
  providerModelId: string;
  configJson?: Record<string, unknown>;
}): ResolvedModelCandidate {
  return {
    provider: {
      protocol: overrides.protocol,
    },
    providerModelId: overrides.providerModelId,
    configJson: overrides.configJson ?? {},
  } as unknown as ResolvedModelCandidate;
}

describe('moderation 按模态分流与 Fail-Close 纯函数', () => {
  it('resolveModerationNeed 正确识别纯文字、纯图片、图文联合与文件', () => {
    expect(resolveModerationNeed([{ type: 'text' }])).toBe('text');
    expect(resolveModerationNeed([{ type: 'image' }])).toBe('image');
    expect(resolveModerationNeed([{ type: 'text' }, { type: 'image' }])).toBe('text_image');
    expect(resolveModerationNeed([{ type: 'file' }])).toBe('file');
  });

  it('candidateSupportsNeed 严格禁止跨模态降级', () => {
    expect(candidateSupportsNeed(['text'], 'text')).toBe(true);
    expect(candidateSupportsNeed(['image'], 'text')).toBe(false);
    expect(candidateSupportsNeed(['text', 'image'], 'text')).toBe(false);

    expect(candidateSupportsNeed(['image'], 'image')).toBe(true);
    expect(candidateSupportsNeed(['text'], 'image')).toBe(false);
    expect(candidateSupportsNeed(['text', 'image'], 'image')).toBe(false);

    expect(candidateSupportsNeed(['text', 'image'], 'text_image')).toBe(true);
    expect(candidateSupportsNeed(['text'], 'text_image')).toBe(false);
    expect(candidateSupportsNeed(['image'], 'text_image')).toBe(false);
  });

  it('非内置审核资产缺失 supportedModalities 时抛出 MODERATION_MODALITY_UNKNOWN（Fail-Close）', () => {
    const custom = makeCandidate({
      protocol: 'openai_compatible',
      providerModelId: 'custom-mod-v1',
      configJson: {},
    });
    expect(() => resolveCandidateModalities(custom)).toThrow(/审核模型模态未配置/);

    const configured = makeCandidate({
      protocol: 'openai_compatible',
      providerModelId: 'custom-mod-v2',
      configJson: { supportedModalities: ['text'] },
    });
    expect(resolveCandidateModalities(configured)).toEqual(['text']);
  });
});

function makeAsset(overrides: Partial<ModelAssetRow> & Pick<ModelAssetRow, 'id' | 'providerId' | 'modelKey' | 'providerModelId'>): ModelAssetRow {
  const now = new Date();
  return {
    protocolOverride: null,
    thinkingMode: 'none',
    capabilitySource: 'manual',
    lockedFieldsJson: [],
    lastProbedAt: null,
    probeEvidenceJson: null,
    modelSlug: overrides.providerModelId,
    displayName: overrides.modelKey,
    modelType: 'moderation',
    capabilities: ['moderation'],
    configJson: {},
    driftStatus: 'NORMAL',
    driftFingerprint: null,
    driftDetailsJson: null,
    driftDetectedAt: null,
    ignoredDriftFingerprint: null,
    ignoredDriftAt: null,
    ignoredDriftBy: null,
    status: 'ACTIVE',
    priority: 100,
    timeoutMs: 15_000,
    maxRetries: 0,
    rpmLimit: 60,
    tpmLimit: 100_000,
    concurrencyLimit: 10,
    inputPriceMicrosPer1k: 0,
    outputPriceMicrosPer1k: 0,
    billingMode: 'FLAT_UNIT',
    unitPriceMicros: 100,
    currency: 'CNY',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  } as unknown as ModelAssetRow;
}

function makePipelineTestHarness(assets: ModelAssetRow[], fixedChainKeys: string[]) {
  const provAliyun = 'mprv_aliyun_mod' as ModelProviderId;
  const provCustom = 'mprv_custom_mod' as ModelProviderId;
  const providersById = new Map([
    [
      provAliyun,
      {
        id: provAliyun,
        providerCode: 'aliyun_green',
        displayName: '阿里云内容安全',
        preset: 'custom' as const,
        customProtocol: 'moderation_aliyun' as const,
        customBaseUrl: 'https://green-cip.cn-shanghai.aliyuncs.com',
        capabilityOverrides: {},
        apiKey: 'ak:sk',
        customHeaders: {},
        defaultTimeoutMs: 15_000,
      },
    ],
    [
      provCustom,
      {
        id: provCustom,
        providerCode: 'custom_guard',
        displayName: '自定义审核',
        preset: 'custom' as const,
        customProtocol: 'moderation_standard' as const,
        customBaseUrl: 'https://custom-mod.example.invalid/v1',
        capabilityOverrides: {},
        apiKey: 'sk-custom',
        customHeaders: {},
        defaultTimeoutMs: 15_000,
      },
    ],
  ]);

  const assetsByKey = new Map(assets.map((a) => [a.modelKey, a]));
  const assetsById = new Map(assets.map((a) => [a.id, a]));
  const profile: ModelRoutingProfileRow = {
    id: 'mprof_safety',
    profileKey: 'safety.moderation',
    displayName: '内容安全审核',
    description: '',
    requiredCapability: 'moderation',
    routingMode: 'fixed',
    fixedChainJson: fixedChainKeys,
    autoRulesJson: null,
    attemptTimeoutMs: 10_000,
    totalTimeoutMs: 30_000,
    circuitFailureThreshold: 3,
    circuitCooldownSeconds: 60,
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as ModelRoutingProfileRow;

  const snapshot: ModelRuntimeSnapshot = {
    providersById,
    assetsByKey,
    profilesByKey: new Map([['safety.moderation', profile]]),
    version: '1',
    loadedAtMs: Date.now(),
  };

  const acquireOrThrow = vi.fn(async () => undefined);
  const deps: PipelineDeps = {
    db: { transaction: async () => undefined } as unknown as LingShuDb,
    configCache: { getSnapshot: async () => snapshot } as never,
    rateLimiter: { acquireOrThrow, release: vi.fn(async () => undefined) } as never,
    circuitBreaker: { isAllowingTraffic: async () => true, recordSuccess: async () => undefined, recordFailure: async () => 'closed' } as never,
    billingPort: {
      getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'FLAT_UNIT' as const })),
      estimateAndHold: vi.fn(async () => ({ holdId: 'hld_mod_1' })),
      settleCommit: vi.fn(async () => ({ ledgerId: 'ldg_mod_1', actualPoints: 1, costCnyMicros: 100 })),
      releaseHold: vi.fn(async () => undefined),
      calculateSubCallMetering: vi.fn(async () => ({ points: 1, costCnyMicros: 100 })),
      calculatePlatformCost: vi.fn(async () => ({ costCnyMicros: 100 })),
      renewHold: vi.fn(async () => ({ renewed: true, status: 'HELD' })),
    } as never,
  };

  const driverInvoke = vi.fn(async (candidate: ResolvedModelCandidate) => ({
    categories: [],
    providerRequestId: `req_${candidate.modelKey}`,
    rawResponseSummary: { modelKey: candidate.modelKey },
  }));
  const driver: ModerationProtocolDriver = {
    check: driverInvoke as never,
  };

  const ctx: TenantContext = {
    tenantId: 'ten_mod_test' as TenantId,
    userId: 'usr_mod_1' as UserId,
    role: 'tenant_owner',
    traceId: 'trc_mod_1' as TraceId,
  };

  return { provAliyun, provCustom, deps, driver, driverInvoke, acquireOrThrow, ctx };
}

describe('moderation.check candidateFilter 端到端路由与 Fail-Close（P1-03）', () => {
  it('inputModerationOnly=true 时排除 output 护栏模型，仅路由到 input 文本模型', async () => {
    const provAliyun = 'mprv_aliyun_mod' as ModelProviderId;
    const outputAsset = makeAsset({
      id: 'mmod_out',
      providerId: provAliyun,
      modelKey: 'mod.qianwen.response_security_check_pro',
      providerModelId: 'response_security_check_pro',
    });
    const inputAsset = makeAsset({
      id: 'mmod_in',
      providerId: provAliyun,
      modelKey: 'mod.qianwen.query_security_check_pro',
      providerModelId: 'query_security_check_pro',
    });
    const { deps, driver, driverInvoke, ctx } = makePipelineTestHarness(
      [outputAsset, inputAsset],
      [outputAsset.modelKey, inputAsset.modelKey],
    );
    const mod = createModerationCapability(deps, driver);
    const res = await mod.check(ctx, {
      target: { mode: 'profile', profileKey: 'safety.moderation' },
      idempotencyKey: 'idem_mod_input_only_1',
      items: [{ type: 'text', text: '正常门店介绍文本' }],
      inputModerationOnly: true,
    });
    expect(res.decision).toBe('pass');
    expect(driverInvoke).toHaveBeenCalledTimes(1);
    expect(res.meta.modelKey).toBe('mod.qianwen.query_security_check_pro');
  });

  it('链尾存在未配置 supportedModalities 的坏自定义模型时跳过并打 warn，不阻断合法首候选（P1-03）', async () => {
    const provAliyun = 'mprv_aliyun_mod' as ModelProviderId;
    const provCustom = 'mprv_custom_mod' as ModelProviderId;
    const goodAsset = makeAsset({
      id: 'mmod_good',
      providerId: provAliyun,
      modelKey: 'mod.qianwen.query_security_check_pro',
      providerModelId: 'query_security_check_pro',
    });
    const badCustomAsset = makeAsset({
      id: 'mmod_bad',
      providerId: provCustom,
      modelKey: 'mod.custom.broken',
      providerModelId: 'broken-mod',
      configJson: {} as never,
    });
    const { deps, driver, driverInvoke, ctx } = makePipelineTestHarness(
      [goodAsset, badCustomAsset],
      [goodAsset.modelKey, badCustomAsset.modelKey],
    );
    const mod = createModerationCapability(deps, driver);
    const res = await mod.check(ctx, {
      target: { mode: 'profile', profileKey: 'safety.moderation' },
      idempotencyKey: 'idem_mod_skip_bad_1',
      items: [{ type: 'text', text: '合规文案' }],
      inputModerationOnly: true,
    });
    expect(res.decision).toBe('pass');
    expect(driverInvoke).toHaveBeenCalledTimes(1);
    expect(res.meta.modelKey).toBe('mod.qianwen.query_security_check_pro');
  });

  it('全部候选被模态过滤为空时在 rateLimiter.acquireOrThrow 之前 Fail-Close 抛 MODERATION_NO_CANDIDATE', async () => {
    const provAliyun = 'mprv_aliyun_mod' as ModelProviderId;
    const textOnlyAsset = makeAsset({
      id: 'mmod_text',
      providerId: provAliyun,
      modelKey: 'mod.qianwen.query_security_check_pro',
      providerModelId: 'query_security_check_pro',
    });
    const { deps, driver, acquireOrThrow, ctx } = makePipelineTestHarness(
      [textOnlyAsset],
      [textOnlyAsset.modelKey],
    );
    const mod = createModerationCapability(deps, driver);
    await expect(
      mod.check(ctx, {
        target: { mode: 'profile', profileKey: 'safety.moderation' },
        idempotencyKey: 'idem_mod_no_cand_1',
        items: [{ type: 'image', imageUrl: 'https://example.invalid/a.png' }],
        inputModerationOnly: true,
      }),
    ).rejects.toMatchObject({ code: 'MODERATION_NO_CANDIDATE' });
    expect(acquireOrThrow).not.toHaveBeenCalled();
  });
});
