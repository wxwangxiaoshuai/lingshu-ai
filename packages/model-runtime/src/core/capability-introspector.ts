import { createHash } from 'node:crypto';
import {
  AppError,
  CHAT_ATTACHMENT_MODALITY_DEFAULTS,
  DEFAULT_CACHE_POLICIES,
  DEFAULT_MODALITY_POLICY_JSON,
  MODALITY_TO_NATIVE_CAPABILITY,
  createLogger,
  type CacheLifecycleStats,
  type EffectiveCapabilities,
  type EffectiveModalityDetail,
  type Logger,
  type ModalityKey,
  type ThinkingPolicy,
  type WorkbenchThinkingControl,
} from '@lingshu/shared';
import { createManagedVersionedCache } from '@lingshu/redis';
import type { ModelRoutingProfileRow } from '@lingshu/db';
import type { ModelConfigCache, ModelRuntimeSnapshot } from '../infra/config-cache.js';
import type { ModelCircuitBreaker } from '../infra/redis-circuit-breaker.js';

const FALLBACK_CONTEXT_WINDOW = 32_000;
const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_CIRCUIT_COOLDOWN_SECONDS = 60;

/** 对 ModelConfigJson 联合类型做安全收窄，提取 contextWindowTokens */
function readContextWindowTokens(configJson: unknown): number {
  if (
    configJson &&
    typeof configJson === 'object' &&
    'contextWindowTokens' in configJson &&
    typeof (configJson as { contextWindowTokens?: unknown }).contextWindowTokens === 'number' &&
    (configJson as { contextWindowTokens: number }).contextWindowTokens > 0
  ) {
    return (configJson as { contextWindowTokens: number }).contextWindowTokens;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

/** 读取 ASR 模型的 maxSyncFileSizeBytes（用于与默认上限取较小值，防下游拒收） */
function readAsrMaxSyncBytes(configJson: unknown): number | null {
  if (
    configJson &&
    typeof configJson === 'object' &&
    'maxSyncFileSizeBytes' in configJson &&
    typeof (configJson as { maxSyncFileSizeBytes?: unknown }).maxSyncFileSizeBytes === 'number' &&
    (configJson as { maxSyncFileSizeBytes: number }).maxSyncFileSizeBytes > 0
  ) {
    return (configJson as { maxSyncFileSizeBytes: number }).maxSyncFileSizeBytes;
  }
  return null;
}

/** 映射后端思考策略枚举为商家端工作台三态控件枚举 */
export function mapThinkingPolicyToControl(policy: ThinkingPolicy): WorkbenchThinkingControl {
  if (policy === 'always_on') return 'LOCKED_ON';
  if (policy === 'user_controlled') return 'TOGGLEABLE';
  return 'HIDDEN';
}

/** 根据桥接目标策略链与模型配置计算稳定版本指纹（策略升级/换模型自动触发缓存重算） */
function computeBridgeStrategyVersion(
  bridgeProfile: ModelRoutingProfileRow,
  snapshot: ModelRuntimeSnapshot,
): string {
  const chainKeys = [
    ...bridgeProfile.fixedChainJson,
    ...bridgeProfile.fastChainJson,
    ...bridgeProfile.proChainJson,
  ];
  const digestInput = JSON.stringify({
    profileKey: bridgeProfile.profileKey,
    updatedAt: bridgeProfile.updatedAt.toISOString(),
    chains: chainKeys.map((k) => {
      const a = snapshot.assetsByKey.get(k);
      return a ? { k, cfg: a.configJson } : { k, missing: true };
    }),
  });
  return createHash('sha256').update(digestInput, 'utf8').digest('hex').slice(0, 12);
}

export interface CapabilityIntrospector {
  resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities>;
  getStats?(): CacheLifecycleStats;
}

/** 创建模型有效能力自省引擎（复用 configCache 5s L1+Ver 与 Redis 熔断器，2s 有界 LRU 微缓存） */
export function createCapabilityIntrospector(deps: {
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly logger?: Logger;
  readonly maxEntries?: number;
  readonly now?: () => number;
}): CapabilityIntrospector {
  const logger = deps.logger ?? createLogger('model-runtime:capability-introspector');
  const policy = {
    ...DEFAULT_CACHE_POLICIES.DERIVED_MICRO_CACHE,
    ...(deps.maxEntries !== undefined ? { maxEntries: deps.maxEntries } : {}),
  };

  async function hasHealthyNode(modelKeys: readonly string[], snapshot: ModelRuntimeSnapshot): Promise<boolean> {
    const activeKeys = modelKeys.filter((k) => snapshot.assetsByKey.has(k));
    if (activeKeys.length === 0) return false;
    const states = await Promise.all(
      activeKeys.map((k) => deps.circuitBreaker.isAllowingTraffic(k, DEFAULT_CIRCUIT_COOLDOWN_SECONDS)),
    );
    return states.some(Boolean);
  }

  async function computeCapabilities(
    snapshot: ModelRuntimeSnapshot,
    profileKey: string,
  ): Promise<EffectiveCapabilities> {
    const profile = snapshot.profilesByKey.get(profileKey);
    if (!profile) {
      throw AppError.of({
        code: 'MODEL_PROFILE_NOT_FOUND',
        httpStatus: 404,
        message: '未找到有效的模型路由策略',
        detail: { profileKey },
      });
    }

    const mainChainKeys = [
      ...new Set([...profile.fixedChainJson, ...profile.fastChainJson, ...profile.proChainJson]),
    ];
    const activeMainAssets = mainChainKeys
      .map((k) => snapshot.assetsByKey.get(k))
      .filter((a): a is NonNullable<typeof a> => Boolean(a));

    const effectiveContextWindowTokens =
      activeMainAssets.length > 0
        ? Math.min(...activeMainAssets.map((a) => readContextWindowTokens(a.configJson)))
        : FALLBACK_CONTEXT_WINDOW;

    const mp = profile.modalityPolicyJson ?? DEFAULT_MODALITY_POLICY_JSON;
    const resolveOneModality = async (mod: ModalityKey): Promise<EffectiveModalityDetail> => {
      const entry = mp[mod];
      const defaults = CHAT_ATTACHMENT_MODALITY_DEFAULTS[mod];
      const durationProp =
        'maxDurationSeconds' in defaults && defaults.maxDurationSeconds !== undefined
          ? { maxDurationSeconds: defaults.maxDurationSeconds }
          : {};

      if (entry.mode === 'OFF') {
        return { status: 'OFF', allowedMimeTypes: [], maxSizeBytes: 0 };
      }

      if (entry.mode === 'NATIVE') {
        const reqCap = MODALITY_TO_NATIVE_CAPABILITY[mod];
        const capableKeys = activeMainAssets
          .filter((a) => a.capabilities.includes(reqCap))
          .map((a) => a.modelKey);
        const healthy = await hasHealthyNode(capableKeys, snapshot);
        return healthy
          ? {
              status: 'NATIVE',
              allowedMimeTypes: defaults.allowedMimeTypes,
              maxSizeBytes: defaults.maxSizeBytes,
              ...durationProp,
            }
          : {
              status: 'DEGRADED',
              allowedMimeTypes: defaults.allowedMimeTypes,
              maxSizeBytes: defaults.maxSizeBytes,
              ...durationProp,
              degradedReason: `${defaults.label}识别暂时繁忙，请稍后再试`,
            };
      }

      // BRIDGE 模式：检查所绑辅助策略的启用态与熔断器健康态
      const bridgeProfile = entry.bridgeProfileKey
        ? snapshot.profilesByKey.get(entry.bridgeProfileKey)
        : undefined;
      if (!bridgeProfile) {
        return {
          status: 'DEGRADED',
          allowedMimeTypes: defaults.allowedMimeTypes,
          maxSizeBytes: defaults.maxSizeBytes,
          ...durationProp,
          degradedReason: `${defaults.label}识别服务暂不可用，请稍后再试`,
        };
      }

      const bridgeChain = [
        ...new Set([
          ...bridgeProfile.fixedChainJson,
          ...bridgeProfile.fastChainJson,
          ...bridgeProfile.proChainJson,
        ]),
      ];
      const healthy = await hasHealthyNode(bridgeChain, snapshot);
      if (!healthy) {
        return {
          status: 'DEGRADED',
          allowedMimeTypes: defaults.allowedMimeTypes,
          maxSizeBytes: defaults.maxSizeBytes,
          ...durationProp,
          degradedReason: `${defaults.label}识别暂时繁忙，请稍后再试`,
        };
      }

      let maxSizeBytes: number = defaults.maxSizeBytes;
      if (mod === 'audio') {
        const asrCaps = bridgeChain
          .map((k) => snapshot.assetsByKey.get(k))
          .map((a) => (a ? readAsrMaxSyncBytes(a.configJson) : null))
          .filter((v): v is number => v !== null);
        if (asrCaps.length > 0) {
          maxSizeBytes = Math.min(maxSizeBytes, Math.max(...asrCaps));
        }
      }

      return {
        status: 'BRIDGE',
        bridgeProfileKey: bridgeProfile.profileKey,
        bridgeStrategyVersion: computeBridgeStrategyVersion(bridgeProfile, snapshot),
        allowedMimeTypes: defaults.allowedMimeTypes,
        maxSizeBytes,
        ...durationProp,
      };
    };

    const [image, audio, video, document] = await Promise.all([
      resolveOneModality('image'),
      resolveOneModality('audio'),
      resolveOneModality('video'),
      resolveOneModality('document'),
    ]);

    return {
      profileKey,
      policyFingerprint: createHash('sha256')
        .update(JSON.stringify({ v: snapshot.version, image, audio, video, document, tp: profile.thinkingPolicy }))
        .digest('hex')
        .slice(0, 12),
      thinkingPolicy: profile.thinkingPolicy,
      thinkingControl: mapThinkingPolicyToControl(profile.thinkingPolicy),
      defaultThinkingEnabled: profile.thinkingPolicy === 'always_on',
      effectiveContextWindowTokens,
      maxAttachmentsPerMessage: CHAT_ATTACHMENT_MODALITY_DEFAULTS.maxAttachmentsPerMessage,
      modalities: { image, audio, video, document },
    };
  }

  const microCache = createManagedVersionedCache<
    { readonly snapshot: ModelRuntimeSnapshot; readonly profileKey: string },
    EffectiveCapabilities
  >({
    policy,
    logger,
    now: deps.now,
    keyOf: ({ snapshot, profileKey }) => `${snapshot.version}:${profileKey}`,
    load: ({ snapshot, profileKey }) => computeCapabilities(snapshot, profileKey),
  });

  async function resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities> {
    const snapshot = await deps.configCache.getSnapshot();
    return microCache.get({ snapshot, profileKey });
  }

  return {
    resolveEffectiveCapabilities,
    getStats: () => microCache.getStats(),
  };
}
