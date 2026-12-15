import { describe, expect, it } from 'vitest';
import {
  AutoTierRulesSchema,
  StickyTtlSecondsSchema,
  validateCanaryBusinessRules,
  type CanaryConfig,
} from './model-runtime.js';
import {
  evaluateAssetChangeImpact,
  evaluateRoutingProfileContract,
  type PolicyContractAssetRef,
  type PolicyContractProfileRef,
} from './model-policy-contract.js';

function makeAsset(
  modelKey: string,
  overrides?: Partial<PolicyContractAssetRef>,
): PolicyContractAssetRef {
  return {
    modelKey,
    displayName: modelKey,
    providerId: 'prov-1',
    modelType: 'llm',
    capabilities: ['chat', 'structured', 'tool_use'],
    thinkingMode: 'none',
    status: 'ACTIVE',
    ...overrides,
  };
}

function makeProfile(
  profileKey: string,
  overrides?: Partial<PolicyContractProfileRef>,
): PolicyContractProfileRef {
  return {
    profileKey,
    displayName: '测试对话策略',
    profileType: 'custom',
    requiredCapabilities: ['chat'],
    proRequiredCapabilities: [],
    modalityPolicyJson: null,
    thinkingPolicy: 'off',
    routingMode: 'fixed',
    fixedChainJson: ['llm.ds.chat'],
    fastChainJson: [],
    proChainJson: [],
    canaryConfigJson: null,
    status: 'ACTIVE',
    ...overrides,
  };
}

describe('955 模型运行时治理契约与灰度反向依赖保护', () => {
  it('StickyTtlSecondsSchema 允许 0 或 60..7200，拒绝 1..59 与 > 7200', () => {
    expect(StickyTtlSecondsSchema.safeParse(0).success).toBe(true);
    expect(StickyTtlSecondsSchema.safeParse(60).success).toBe(true);
    expect(StickyTtlSecondsSchema.safeParse(900).success).toBe(true);
    expect(StickyTtlSecondsSchema.safeParse(7200).success).toBe(true);
    expect(StickyTtlSecondsSchema.safeParse(30).success).toBe(false);
    expect(StickyTtlSecondsSchema.safeParse(7201).success).toBe(false);
  });

  it('AutoTierRulesSchema 支持 upgradeOnToolsMinCount=0 与 JEV 超时配置', () => {
    const parsed = AutoTierRulesSchema.parse({
      upgradeOnToolsMinCount: 0,
      enableJevRouter: true,
      jevTimeoutMs: 1200,
    });
    expect(parsed.upgradeOnToolsMinCount).toBe(0);
    expect(parsed.enableJevRouter).toBe(true);
    expect(parsed.jevTimeoutMs).toBe(1200);
    expect(AutoTierRulesSchema.safeParse({ jevTimeoutMs: 200 }).success).toBe(false);
    expect(AutoTierRulesSchema.safeParse({ jevTimeoutMs: 2500 }).success).toBe(false);
  });

  it('validateCanaryBusinessRules 校验无目标流量、重复主模型与未配价（含纯白名单 P0-3 方案 A）', () => {
    const priced = new Set(['llm.ds.chat', 'llm.qwen.plus']);
    const base = {
      routingMode: 'fixed' as const,
      fixedChain: ['llm.ds.chat'],
      fastChain: [],
      proChain: [],
      pricedModelKeys: priced,
    };

    // 未启用直接通过
    expect(validateCanaryBusinessRules({ ...base, canaryConfig: null })).toBeNull();

    // 占比 0 且白名单为空拦截
    expect(
      validateCanaryBusinessRules({
        ...base,
        canaryConfig: { enabled: true, percent: 0, whitelistTenantIds: [], fixedModelKey: 'llm.qwen.plus' },
      }),
    ).toBe('请至少设置灰度流量占比或选择 1 家测试商家');

    // 未选目标模型拦截
    expect(
      validateCanaryBusinessRules({
        ...base,
        canaryConfig: { enabled: true, percent: 10, whitelistTenantIds: [] },
      }),
    ).toBe('请至少选择 1 个灰度目标模型');

    // 与主模型重复拦截
    expect(
      validateCanaryBusinessRules({
        ...base,
        canaryConfig: { enabled: true, percent: 10, whitelistTenantIds: [], fixedModelKey: 'llm.ds.chat' },
      }),
    ).toBe('灰度模型不能与当前主模型相同');

    // 纯白名单但目标模型未配价也必须拦截（P0-3 方案 A）
    expect(
      validateCanaryBusinessRules({
        ...base,
        canaryConfig: {
          enabled: true,
          percent: 0,
          whitelistTenantIds: ['tnt_test_1'],
          fixedModelKey: 'llm.unpriced.v1',
        },
      }),
    ).toBe('启用灰度前请先完成灰度模型配价');

    // 合法配置通过
    expect(
      validateCanaryBusinessRules({
        ...base,
        canaryConfig: {
          enabled: true,
          percent: 10,
          whitelistTenantIds: ['tnt_test_1'],
          fixedModelKey: 'llm.qwen.plus',
        },
      }),
    ).toBeNull();
  });

  it('evaluateRoutingProfileContract 校验启用态灰度模型的能力与思考策略契约', () => {
    const assets = new Map<string, PolicyContractAssetRef>([
      ['llm.ds.chat', makeAsset('llm.ds.chat', { capabilities: ['chat', 'vision'] })],
      ['llm.no.vision', makeAsset('llm.no.vision', { capabilities: ['chat'] })],
    ]);
    const profile = makeProfile('chat.vision', {
      requiredCapabilities: ['chat', 'vision'],
      fixedChainJson: ['llm.ds.chat'],
      canaryConfigJson: {
        enabled: true,
        percent: 10,
        whitelistTenantIds: [],
        fixedModelKey: 'llm.no.vision',
      },
    });
    const res = evaluateRoutingProfileContract(profile, assets, new Map([[profile.profileKey, profile]]));
    expect(res.valid).toBe(false);
    expect(res.violations.some((v) => v.chain === 'canary_fixed' && v.code === 'MISSING_CAPABILITY')).toBe(true);
  });

  it('evaluateAssetChangeImpact 仅作为活跃灰度模型被引用时返回 CONFIRM_REMOVE_BACKUP', () => {
    const assets = new Map<string, PolicyContractAssetRef>([
      ['llm.ds.chat', makeAsset('llm.ds.chat')],
      ['llm.canary.v1', makeAsset('llm.canary.v1')],
    ]);
    const canary: CanaryConfig = {
      enabled: true,
      percent: 10,
      whitelistTenantIds: [],
      fixedModelKey: 'llm.canary.v1',
    };
    const profile = makeProfile('chat.default', {
      fixedChainJson: ['llm.ds.chat'],
      canaryConfigJson: canary,
    });
    const allProfiles = new Map([[profile.profileKey, profile]]);

    const res = evaluateAssetChangeImpact({
      kind: 'disable_or_delete_models',
      removedModelKeys: ['llm.canary.v1'],
      allAssetsByKey: assets,
      allProfilesByKey: allProfiles,
    });
    expect(res.verdict).toBe('CONFIRM_REMOVE_BACKUP');
    expect(res.impacts).toHaveLength(1);
    expect(res.impacts[0]?.affectedChains).toEqual(['canary_fixed']);
    expect(res.impacts[0]?.removableAsBackup).toBe(true);
  });
});
