import type { Redis } from 'ioredis';
import {
  DEFAULT_CACHE_POLICIES,
  RedisKeys,
  createLogger,
  type CacheLifecycleStats,
  type ModelProviderId,
  type ModelType,
} from '@lingshu/shared';
import {
  DEGRADED_REFRESH_VERSION,
  createManagedVersionedCache,
  withRedisTimeout,
} from '@lingshu/redis';
import {
  modelAssetRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAssetRow,
  type ModelRoutingProfileRow,
} from '@lingshu/db';
import { decryptApiKey } from '../security/credential-cipher.js';
import type { DecryptedProviderAccount, DecryptedProviderDomainOverride } from '../types.js';

const logger = createLogger('model-runtime:config-cache');

export interface ModelRuntimeSnapshot {
  readonly providersById: ReadonlyMap<string, DecryptedProviderAccount>;
  readonly assetsByKey: ReadonlyMap<string, ModelAssetRow>;
  readonly profilesByKey: ReadonlyMap<string, ModelRoutingProfileRow>;
  readonly version: string;
  readonly loadedAtMs: number;
}

export interface ModelConfigCache {
  getSnapshot(): Promise<ModelRuntimeSnapshot>;
  invalidateAllInstances(): Promise<void>;
  getStats?(): CacheLifecycleStats;
}

function compareNumericVersion(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a === b ? 0 : 1;
}

/**
 * PG + Redis config_ver 驱动的进程内短 TTL 只读热缓存（936 P08 收口）
 * - 统一托管至 @lingshu/redis 的 createManagedVersionedCache（PLATFORM_CONFIG 策略：maxEntries=1, maxStaleMs=0）；
 * - Redis 读/写均受 500ms 超时保护，异常时单飞直查 PG 刷新且产出唯一 degraded 版本号供下游区分；
 * - invalidateAllInstances() 先同步清空本机并将任何在途加载标为 stale，彻底消除旧结果晚到覆写竞态。
 */
export function createModelConfigCache(deps: {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialSecret: string;
  readonly l1TtlMs?: number;
  readonly redisTimeoutMs?: number;
  readonly now?: () => number;
}): ModelConfigCache {
  const now = deps.now ?? (() => Date.now());
  const policy = {
    ...DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG,
    idleTtlMs: deps.l1TtlMs ?? DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG.idleTtlMs,
    redisTimeoutMs: deps.redisTimeoutMs ?? DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG.redisTimeoutMs,
  };
  let degradedSeq = 0;

  async function loadFromDb(version: string): Promise<ModelRuntimeSnapshot> {
    const [providers, assets, profiles] = await withPlatformAdminTransaction(deps.db, async (tx) => {
      return Promise.all([
        modelProviderRepository.listPlatform(tx),
        modelAssetRepository.listPlatform(tx),
        modelRoutingProfileRepository.listPlatform(tx),
      ]);
    });

    const providersById = new Map<string, DecryptedProviderAccount>();
    for (const p of providers) {
      if (p.status !== 'ACTIVE') continue;
      try {
        const apiKey = p.encryptedApiKey ? decryptApiKey(p.encryptedApiKey, deps.credentialSecret) : '';
        const capabilityOverrides: Partial<Record<ModelType, DecryptedProviderDomainOverride>> = {};
        const rawOverrides = p.capabilityOverridesJson ?? {};
        for (const [domainKey, ov] of Object.entries(rawOverrides)) {
          if (!ov) continue;
          const domainApiKey = ov.encryptedApiKey
            ? decryptApiKey(ov.encryptedApiKey, deps.credentialSecret)
            : undefined;
          capabilityOverrides[domainKey as ModelType] = {
            ...(ov.protocol ? { protocol: ov.protocol } : {}),
            ...(ov.baseUrl ? { baseUrl: ov.baseUrl } : {}),
            ...(domainApiKey !== undefined ? { apiKey: domainApiKey } : {}),
            ...(ov.customHeaders ? { customHeaders: ov.customHeaders } : {}),
          };
        }
        providersById.set(p.id, {
          id: p.id as ModelProviderId,
          providerCode: p.providerCode,
          displayName: p.displayName,
          preset: p.preset,
          customProtocol: p.customProtocol ?? null,
          customBaseUrl: p.customBaseUrl ?? null,
          apiKey,
          customHeaders: p.customHeadersJson ?? {},
          capabilityOverrides,
          defaultTimeoutMs: p.defaultTimeoutMs,
        });
      } catch (err) {
        logger.error({ providerId: p.id, providerCode: p.providerCode, err }, '解密渠道 API Key 失败，已跳过该渠道');
      }
    }

    const assetsByKey = new Map<string, ModelAssetRow>();
    for (const a of assets) {
      if (a.status === 'ACTIVE') assetsByKey.set(a.modelKey, a);
    }

    const profilesByKey = new Map<string, ModelRoutingProfileRow>();
    for (const pr of profiles) {
      if (pr.status === 'ACTIVE') profilesByKey.set(pr.profileKey, pr);
    }

    // Redis 异常降级期使用单调唯一版本标识，保证下游能力自省微缓存与 policyFingerprint 具备区分度
    const effectiveVersion =
      version === DEGRADED_REFRESH_VERSION ? `degraded:${now()}:${++degradedSeq}` : version;

    return {
      providersById,
      assetsByKey,
      profilesByKey,
      version: effectiveVersion,
      loadedAtMs: now(),
    };
  }

  const cache = createManagedVersionedCache<string, ModelRuntimeSnapshot>({
    policy,
    logger,
    now,
    keyOf: () => 'global',
    compareVersion: compareNumericVersion,
    readVersion: async () => (await deps.redis.get(RedisKeys.modelRuntimeConfigVersion())) ?? '0',
    load: async (_key, version) => loadFromDb(version),
  });

  return {
    getSnapshot: () => cache.get('global'),

    async invalidateAllInstances(): Promise<void> {
      // 先同步清本机并标废在途加载，防止旧结果晚到覆写
      cache.clear();
      try {
        await withRedisTimeout(
          deps.redis.incr(RedisKeys.modelRuntimeConfigVersion()),
          policy.redisTimeoutMs,
          'model-runtime:invalidateConfig',
        );
      } catch (err) {
        cache.recordInvalidationFailure();
        logger.error(
          { err, cacheName: policy.name, sensitivity: policy.sensitivity },
          '递增模型运行时全局配置版本号失败（本机缓存已清空）',
        );
      }
    },

    getStats: () => cache.getStats(),
  };
}
