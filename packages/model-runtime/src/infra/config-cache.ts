import type { Redis } from 'ioredis';
import {
  RedisKeys,
  createLogger,
  type ModelProviderId,
  type ModelType,
} from '@lingshu/shared';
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
}

/**
 * PG + Redis config_ver 驱动的进程内短 TTL 只读热缓存（默认 5 秒），
 * Redis 异常时自动降级直查 PG，保障配置 ≤ 5s 全实例热生效且零业务状态驻留。
 */
export function createModelConfigCache(deps: {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly credentialSecret: string;
  readonly l1TtlMs?: number;
}): ModelConfigCache {
  const ttlMs = deps.l1TtlMs ?? 5_000;
  let cached: ModelRuntimeSnapshot | null = null;
  let inFlight: Promise<ModelRuntimeSnapshot> | null = null;

  async function readRemoteVersion(): Promise<string> {
    try {
      return (await deps.redis.get(RedisKeys.modelRuntimeConfigVersion())) ?? '0';
    } catch (err) {
      logger.warn({ err }, '读取配置版本号失败，将直查 PG 刷新快照');
      return `fallback_${Date.now()}`;
    }
  }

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

    return {
      providersById,
      assetsByKey,
      profilesByKey,
      version,
      loadedAtMs: Date.now(),
    };
  }

  return {
    async getSnapshot(): Promise<ModelRuntimeSnapshot> {
      const now = Date.now();
      const remoteVer = await readRemoteVersion();
      if (cached && cached.version === remoteVer && now - cached.loadedAtMs < ttlMs) {
        return cached;
      }
      if (!inFlight) {
        inFlight = loadFromDb(remoteVer)
          .then((snap) => {
            cached = snap;
            return snap;
          })
          .finally(() => {
            inFlight = null;
          });
      }
      return inFlight;
    },

    async invalidateAllInstances(): Promise<void> {
      cached = null;
      try {
        await deps.redis.incr(RedisKeys.modelRuntimeConfigVersion());
      } catch (err) {
        logger.warn({ err }, '递增全局配置版本号失败');
      }
    },
  };
}
