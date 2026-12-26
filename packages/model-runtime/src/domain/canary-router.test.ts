import { describe, expect, it } from 'vitest';
import { decideCanaryLane, fnv1a32 } from './canary-router.js';
import type { CanaryConfig } from '@lingshu/shared';

describe('canary-router', () => {
  const baseCfg: CanaryConfig = {
    enabled: true,
    percent: 10,
    whitelistTenantIds: ['tnt_vip'],
    fixedModelKey: 'llm.canary.v1',
    fastModelKey: 'llm.canary.fast',
    proModelKey: 'llm.canary.pro',
  };

  it('未启用或该档未配置灰度模型时返回 primary', () => {
    expect(
      decideCanaryLane({
        tenantId: 'tnt_vip',
        profileKey: 'chat.standard',
        tier: 'fixed',
        canaryConfig: { ...baseCfg, enabled: false },
      }).lane,
    ).toBe('primary');

    expect(
      decideCanaryLane({
        tenantId: 'tnt_vip',
        profileKey: 'chat.standard',
        tier: 'pro',
        canaryConfig: { ...baseCfg, proModelKey: null },
      }).lane,
    ).toBe('primary');
  });

  it('测试租户白名单 100% 优先命中 canary（即使 percent=0）', () => {
    const res = decideCanaryLane({
      tenantId: 'tnt_vip',
      profileKey: 'chat.standard',
      tier: 'fast',
      affinityKey: 'sess-1',
      canaryConfig: { ...baseCfg, percent: 0 },
    });
    expect(res).toEqual({
      lane: 'canary',
      canaryModelKey: 'llm.canary.fast',
      matchedBy: 'whitelist',
    });
  });

  it('同一 (profileKey, affinityKey) 多次调用确定性落在同一泳道（AC-02）', () => {
    const first = decideCanaryLane({
      tenantId: 'tnt_regular',
      profileKey: 'agent.chat',
      tier: 'fixed',
      affinityKey: 'sess_stable_42',
      canaryConfig: { ...baseCfg, percent: 50 },
    });
    for (let i = 0; i < 10; i += 1) {
      const next = decideCanaryLane({
        tenantId: 'tnt_regular',
        profileKey: 'agent.chat',
        tier: 'fixed',
        affinityKey: 'sess_stable_42',
        canaryConfig: { ...baseCfg, percent: 50 },
      });
      expect(next.lane).toBe(first.lane);
      expect(next.canaryModelKey).toBe(first.canaryModelKey);
    }
    expect(fnv1a32('agent.chat:sess_stable_42')).toBe(fnv1a32('agent.chat:sess_stable_42'));
  });

  it('无 affinityKey 时使用 randomInt100 分桶', () => {
    const hit = decideCanaryLane({
      tenantId: 'tnt_regular',
      profileKey: 'agent.chat',
      tier: 'fixed',
      canaryConfig: { ...baseCfg, percent: 10 },
      randomInt100: () => 5,
    });
    expect(hit).toEqual({
      lane: 'canary',
      canaryModelKey: 'llm.canary.v1',
      matchedBy: 'random_bucket',
    });

    const miss = decideCanaryLane({
      tenantId: 'tnt_regular',
      profileKey: 'agent.chat',
      tier: 'fixed',
      canaryConfig: { ...baseCfg, percent: 10 },
      randomInt100: () => 10,
    });
    expect(miss.lane).toBe('primary');
  });
});
