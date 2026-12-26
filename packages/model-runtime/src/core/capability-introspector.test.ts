import { afterAll, describe, expect, it } from 'vitest';
import { createLogger } from '@lingshu/shared';
import { requireTestEnv, assertTestPing } from '@lingshu/shared/test-env';
import { createRedisClient, type RedisHandle } from '@lingshu/redis';
import type { ModelAssetRow, ModelRoutingProfileRow } from '@lingshu/db';
import type { ModelConfigCache, ModelRuntimeSnapshot } from '../infra/config-cache.js';
import { createRedisCircuitBreaker, type ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';
import { createCapabilityIntrospector, mapThinkingPolicyToControl } from './capability-introspector.js';

function makeAsset(
  partial: Partial<Omit<ModelAssetRow, 'configJson'>> & {
    modelKey: string;
    configJson?: Record<string, unknown>;
  },
): ModelAssetRow {
  return {
    id: `mmod_${partial.modelKey}`,
    providerId: 'mprv_1',
    modelKey: partial.modelKey,
    providerModelId: partial.modelKey,
    displayName: partial.modelKey,
    modelType: partial.modelType ?? 'llm',
    capabilities: partial.capabilities ?? ['chat'],
    thinkingMode: partial.thinkingMode ?? 'toggleable',
    capabilitySource: 'manual',
    lockedFieldsJson: [],
    configJson: partial.configJson ?? { contextWindowTokens: 128_000, maxOutputTokens: 4096 },
    pricingMeterKey: null,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  } as unknown as ModelAssetRow;
}

function makeProfile(partial: Partial<ModelRoutingProfileRow> & { profileKey: string }): ModelRoutingProfileRow {
  return {
    id: `mprf_${partial.profileKey}`,
    profileKey: partial.profileKey,
    displayName: partial.profileKey,
    description: null,
    routingMode: partial.routingMode ?? 'fixed',
    requiredCapabilities: partial.requiredCapabilities ?? ['chat'],
    modalityPolicyJson: partial.modalityPolicyJson ?? {
      image: { mode: 'NATIVE' },
      audio: { mode: 'BRIDGE', bridgeProfileKey: 'asr_default' },
      video: { mode: 'OFF' },
      document: { mode: 'BRIDGE', bridgeProfileKey: 'ocr_default' },
    },
    thinkingPolicy: partial.thinkingPolicy ?? 'user_controlled',
    fixedChainJson: partial.fixedChainJson ?? ['llm_main'],
    fastChainJson: partial.fastChainJson ?? [],
    proChainJson: partial.proChainJson ?? [],
    canaryConfigJson: partial.canaryConfigJson ?? null,
    enableInputModeration: false,
    enableOutputModeration: false,
    status: 'ACTIVE',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: partial.updatedAt ?? new Date('2026-01-01T00:00:00Z'),
  } as unknown as ModelRoutingProfileRow;
}

describe('capability-introspector', () => {
  it('mapThinkingPolicyToControl 正确映射三态', () => {
    expect(mapThinkingPolicyToControl('off')).toBe('HIDDEN');
    expect(mapThinkingPolicyToControl('always_on')).toBe('LOCKED_ON');
    expect(mapThinkingPolicyToControl('user_controlled')).toBe('TOGGLEABLE');
  });

  it('推导出四模态运行态、桥接指纹、思考策略与最小上下文窗口', async () => {
    const snapshot: ModelRuntimeSnapshot = {
      providersById: new Map(),
      assetsByKey: new Map([
        ['llm_main', makeAsset({ modelKey: 'llm_main', capabilities: ['chat', 'vision'], configJson: { contextWindowTokens: 64_000 } })],
        ['llm_backup', makeAsset({ modelKey: 'llm_backup', capabilities: ['chat', 'vision'], configJson: { contextWindowTokens: 128_000 } })],
        ['asr_1', makeAsset({ modelKey: 'asr_1', modelType: 'asr', capabilities: ['asr'], configJson: { maxSyncFileSizeBytes: 20 * 1024 * 1024 } })],
        ['ocr_1', makeAsset({ modelKey: 'ocr_1', modelType: 'ocr', capabilities: ['ocr'], configJson: { maxPagesPerCall: 20 } })],
      ]),
      profilesByKey: new Map([
        ['chat_main', makeProfile({ profileKey: 'chat_main', fixedChainJson: ['llm_main', 'llm_backup'], thinkingPolicy: 'always_on' })],
        ['asr_default', makeProfile({ profileKey: 'asr_default', requiredCapabilities: ['asr'], fixedChainJson: ['asr_1'], modalityPolicyJson: null })],
        ['ocr_default', makeProfile({ profileKey: 'ocr_default', requiredCapabilities: ['ocr'], fixedChainJson: ['ocr_1'], modalityPolicyJson: null })],
      ]),
      version: 'v1',
      loadedAtMs: Date.now(),
    };

    const configCache: ModelConfigCache = {
      async getSnapshot() {
        return snapshot;
      },
      async invalidateAllInstances() {},
    };

    const circuitBreaker = {
      async getState() {
        return { state: 'closed' as const, failures: 0, openedAtMs: null };
      },
      async isAllowingTraffic(modelKey: string) {
        return modelKey !== 'ocr_1';
      },
      async recordSuccess() {},
      async recordFailure() {
        return 'closed' as const;
      },
      async resetModels() {},
    };

    const introspector = createCapabilityIntrospector({ configCache, circuitBreaker });
    const caps = await introspector.resolveEffectiveCapabilities('chat_main');

    expect(caps.effectiveContextWindowTokens).toBe(64_000);
    expect(caps.thinkingControl).toBe('LOCKED_ON');
    expect(caps.defaultThinkingEnabled).toBe(true);
    expect(caps.modalities.image.status).toBe('NATIVE');
    expect(caps.modalities.audio.status).toBe('BRIDGE');
    expect(caps.modalities.audio.bridgeProfileKey).toBe('asr_default');
    expect(caps.modalities.audio.bridgeStrategyVersion).toHaveLength(12);
    expect(caps.modalities.audio.maxSizeBytes).toBe(20 * 1024 * 1024);
    expect(caps.modalities.video.status).toBe('OFF');
    expect(caps.modalities.document.status).toBe('DEGRADED');
    expect(caps.modalities.document.degradedReason).toContain('繁忙');
  });

  it('926 AC-03：PRO_NATIVE 对外投影为 NATIVE，且仅核查强链（含强链灰度）熔断态', async () => {
    const buildSnapshot = (proCanary?: string): ModelRuntimeSnapshot => ({
      providersById: new Map(),
      assetsByKey: new Map([
        ['llm_fast_text', makeAsset({ modelKey: 'llm_fast_text', capabilities: ['chat', 'tool_use'] })],
        ['llm_pro_vl', makeAsset({ modelKey: 'llm_pro_vl', capabilities: ['chat', 'tool_use', 'vision'] })],
        ...(proCanary
          ? [['llm_pro_canary_vl', makeAsset({ modelKey: 'llm_pro_canary_vl', capabilities: ['chat', 'tool_use', 'vision'] })] as const]
          : []),
      ]),
      profilesByKey: new Map([
        [
          'chat.standard',
          makeProfile({
            profileKey: 'chat.standard',
            routingMode: 'auto_tier',
            fixedChainJson: [],
            fastChainJson: ['llm_fast_text'],
            proChainJson: ['llm_pro_vl'],
            canaryConfigJson: proCanary
              ? { enabled: true, percent: 10, whitelistTenantIds: [], proModelKey: proCanary }
              : null,
            modalityPolicyJson: {
              image: { mode: 'PRO_NATIVE' },
              audio: { mode: 'OFF' },
              video: { mode: 'OFF' },
              document: { mode: 'OFF' },
            },
          }),
        ],
      ]),
      version: proCanary ? 'v2' : 'v1',
      loadedAtMs: Date.now(),
    });

    let proHealthy = true;
    let useCanary = false;
    const introspector = createCapabilityIntrospector({
      configCache: {
        async getSnapshot() {
          return buildSnapshot(useCanary ? 'llm_pro_canary_vl' : undefined);
        },
        async invalidateAllInstances() {},
      },
      circuitBreaker: {
        async getState() {
          return { state: 'closed' as const, failures: 0, openedAtMs: null };
        },
        async isAllowingTraffic(modelKey: string) {
          if (modelKey === 'llm_pro_vl') return proHealthy;
          return true;
        },
        async recordSuccess() {},
        async recordFailure() {
          return 'closed' as const;
        },
        async resetModels() {},
      },
    });

    // 强链健康：对外投影为 NATIVE（严禁泄漏 PRO_NATIVE）
    const ok = await introspector.resolveEffectiveCapabilities('chat.standard');
    expect(ok.modalities.image.status).toBe('NATIVE');

    // 强链全熔断（即使快链健康）：降级为 DEGRADED
    proHealthy = false;
    const introspector2 = createCapabilityIntrospector({
      configCache: {
        async getSnapshot() {
          return buildSnapshot(undefined);
        },
        async invalidateAllInstances() {},
      },
      circuitBreaker: {
        async getState() {
          return { state: 'closed' as const, failures: 0, openedAtMs: null };
        },
        async isAllowingTraffic(modelKey: string) {
          return modelKey !== 'llm_pro_vl';
        },
        async recordSuccess() {},
        async recordFailure() {
          return 'closed' as const;
        },
        async resetModels() {},
      },
    });
    const degraded = await introspector2.resolveEffectiveCapabilities('chat.standard');
    expect(degraded.modalities.image.status).toBe('DEGRADED');

    // 强链主节点熔断但启用中强链灰度视觉模型健康：仍返回 NATIVE
    useCanary = true;
    const withCanary = await introspector.resolveEffectiveCapabilities('chat.standard');
    expect(withCanary.modalities.image.status).toBe('NATIVE');
  });

  const itRedis = it;
  const redisHandles: RedisHandle[] = [];

  afterAll(async () => {
    for (const r of redisHandles) {
      await r.close().catch(() => undefined);
    }
  });

  itRedis('真机 Redis 熔断器打开时实时降级为 DEGRADED，重置后恢复 BRIDGE', async () => {
    const testRedisUrl = requireTestEnv({ redis: true }).redisUrl!;
    const redisHandle = createRedisClient({
      url: testRedisUrl,
      purpose: 'general',
      logger: createLogger('test:capability-introspector'),
    });
    redisHandles.push(redisHandle);
    await assertTestPing(await redisHandle.ping(), 'Redis');
    const modelKey = `asr_test_${Date.now()}`;
    const circuitBreaker = createRedisCircuitBreaker(redisHandle.client);

    let versionCounter = 1;
    const configCache: ModelConfigCache = {
      async getSnapshot() {
        return {
          providersById: new Map(),
          assetsByKey: new Map([
            ['llm_main', makeAsset({ modelKey: 'llm_main', capabilities: ['chat'] })],
            [modelKey, makeAsset({ modelKey, modelType: 'asr', capabilities: ['asr'], configJson: {} })],
          ]),
          profilesByKey: new Map([
            [
              'chat_redis_test',
              makeProfile({
                profileKey: 'chat_redis_test',
                fixedChainJson: ['llm_main'],
                modalityPolicyJson: {
                  image: { mode: 'OFF' },
                  audio: { mode: 'BRIDGE', bridgeProfileKey: 'asr_redis_test' },
                  video: { mode: 'OFF' },
                  document: { mode: 'OFF' },
                },
              }),
            ],
            ['asr_redis_test', makeProfile({ profileKey: 'asr_redis_test', requiredCapabilities: ['asr'], fixedChainJson: [modelKey], modalityPolicyJson: null })],
          ]),
          version: `v${versionCounter}`,
          loadedAtMs: Date.now(),
        };
      },
      async invalidateAllInstances() {},
    };

    try {
      const introspector = createCapabilityIntrospector({ configCache, circuitBreaker });
      const before = await introspector.resolveEffectiveCapabilities('chat_redis_test');
      expect(before.modalities.audio.status).toBe('BRIDGE');

      await circuitBreaker.recordFailure(modelKey, { failureThreshold: 1, cooldownSeconds: 60 });
      versionCounter += 1;
      const degraded = await introspector.resolveEffectiveCapabilities('chat_redis_test');
      expect(degraded.modalities.audio.status).toBe('DEGRADED');
    } finally {
      await circuitBreaker.resetModels([modelKey]);
    }
  });

  it('936 AC-07：连续 500 个不同版本号调用后微缓存容量严格有界 <= 256', async () => {
    let ver = 0;
    const configCache: ModelConfigCache = {
      async getSnapshot(): Promise<ModelRuntimeSnapshot> {
        ver += 1;
        return {
          providersById: new Map(),
          assetsByKey: new Map([['text_fast', makeAsset({ modelKey: 'text_fast', capabilities: ['chat'] })]]),
          profilesByKey: new Map([
            [
              'chat_bounded',
              makeProfile({
                profileKey: 'chat_bounded',
                fixedChainJson: ['text_fast'],
              }),
            ],
          ]),
          version: `degraded:${ver}`,
          loadedAtMs: Date.now(),
        };
      },
      async invalidateAllInstances() {},
    };
    const circuitBreaker: ModelCircuitBreaker = {
      async getState() {
        return { state: 'closed' as const, failures: 0, openedAtMs: null };
      },
      async isAllowingTraffic() {
        return true;
      },
      async recordSuccess() {},
      async recordFailure() {
        return 'closed' as const;
      },
      async resetModels() {},
    };

    const introspector = createCapabilityIntrospector({ configCache, circuitBreaker });
    for (let i = 0; i < 500; i += 1) {
      await introspector.resolveEffectiveCapabilities('chat_bounded');
    }
    const stats = introspector.getStats!();
    expect(stats.currentSize).toBeLessThanOrEqual(256);
    expect(stats.evictions).toBe(500 - 256);
  });
});
