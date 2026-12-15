import type { CanaryConfig, ModelTrafficLane } from '@lingshu/shared';

/** FNV-1a 32-bit 哈希，保证同一 (profileKey, affinityKey) 跨进程稳定落在同一分桶 */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export interface CanaryDecision {
  readonly lane: ModelTrafficLane;
  readonly canaryModelKey: string | null;
  readonly matchedBy: 'whitelist' | 'hash_bucket' | 'random_bucket' | 'none';
}

/**
 * 955 策略级轻量灰度分流纯函数（FR-02 / BR-04）：
 * 1. 未启用或对应档位未配灰度模型 → primary；
 * 2. 测试租户白名单 100% 优先命中 canary；
 * 3. percent > 0 时，有 affinityKey 按 fnv1a32(profileKey:affinityKey) % 100 确定性分桶，无则随机分桶。
 */
export function decideCanaryLane(input: {
  readonly tenantId: string;
  readonly profileKey: string;
  readonly tier: 'fixed' | 'fast' | 'pro';
  readonly affinityKey?: string;
  readonly canaryConfig: CanaryConfig | null | undefined;
  readonly randomInt100?: () => number;
}): CanaryDecision {
  const cfg = input.canaryConfig;
  if (!cfg || !cfg.enabled) {
    return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
  }

  const canaryModelKey =
    input.tier === 'fixed'
      ? (cfg.fixedModelKey ?? null)
      : input.tier === 'fast'
        ? (cfg.fastModelKey ?? null)
        : (cfg.proModelKey ?? null);

  if (!canaryModelKey) {
    return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
  }

  if (cfg.whitelistTenantIds.includes(input.tenantId)) {
    return { lane: 'canary', canaryModelKey, matchedBy: 'whitelist' };
  }

  if (cfg.percent > 0) {
    const bucket = input.affinityKey
      ? fnv1a32(`${input.profileKey}:${input.affinityKey}`) % 100
      : (input.randomInt100 ? input.randomInt100() : Math.floor(Math.random() * 100));
    if (bucket < cfg.percent) {
      return {
        lane: 'canary',
        canaryModelKey,
        matchedBy: input.affinityKey ? 'hash_bucket' : 'random_bucket',
      };
    }
  }

  return { lane: 'primary', canaryModelKey: null, matchedBy: 'none' };
}
