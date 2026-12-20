import {
  AppError,
  DEFAULT_CACHE_POLICIES,
  RedisKeys,
  type CacheLifecycleStats,
  type ComplianceChannel,
  type Logger,
  type TenantId,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  DEGRADED_REFRESH_VERSION,
  createManagedVersionedCache,
  withRedisTimeout,
} from '@lingshu/redis';
import { compileDfa, type CompiledDfa } from '../domain/dfa-engine.js';
import type { ComplianceSnapshotLoaderPort } from '../ports/index.js';

/**
 * 基于 Redis 版本号的多实例热刷新 DFA 快照缓存（936 P08 · D20 收口）
 * - 统一托管至 @lingshu/redis 的 createManagedVersionedCache（COMPLIANCE 敏感度策略）；
 * - 有界 LRU（默认 500 条）+ 15 分钟空闲淘汰 + 30 秒最大陈旧宽限；
 * - 超出宽限期强制回源 PG，无法确认合规时严格 fail-closed 抛 COMPLIANCE_UNAVAILABLE (503)；
 * - 版本递增先同步清理本机缓存，再带超时执行 Redis INCR，防写失败导致本实例继续命中旧词库。
 */

const DEFAULT_INDUSTRY_SENTINEL = '__default__';

export interface RedisVersionClient {
  mget(...keys: string[]): Promise<Array<string | null>>;
  incr(key: string): Promise<number>;
}

export interface CompiledComplianceSnapshot {
  readonly version: string;
  readonly dfa: CompiledDfa;
  readonly activeWhitelist: ReadonlySet<string>;
  readonly evolvedReplacements: ReadonlyMap<string, string>;
  readonly reachStartMinute: number;
  readonly reachEndMinute: number;
  readonly compiledAtMs: number;
}

export interface VersionedSnapshotCacheOptions {
  readonly redis: RedisVersionClient;
  readonly loader: ComplianceSnapshotLoaderPort;
  readonly logger: Logger;
  readonly redisTimeoutMs?: number;
  readonly maxEntries?: number;
  readonly idleTtlMs?: number;
  readonly maxStaleMs?: number;
  readonly now?: () => number;
}

export interface VersionedSnapshotCache {
  getSnapshot(input: {
    readonly tenantId: TenantId;
    readonly industry?: TenantIndustry;
    readonly channel: ComplianceChannel;
  }): Promise<CompiledComplianceSnapshot>;
  bumpPlatformVersion(): Promise<number>;
  bumpTenantVersion(tenantId: TenantId): Promise<number>;
  clearLocalCache(): void;
  invalidateTenant?(tenantId: TenantId): void;
  getStats?(): CacheLifecycleStats;
}

type SnapshotKeyInput = {
  readonly tenantId: TenantId;
  readonly industry?: TenantIndustry;
  readonly channel: ComplianceChannel;
};

/** 比较复合版本号 p{P}:t{T}；偏序不可比时返回正数触发安全回源，宁可多查库也不误命中旧词库 */
function compareComplianceVersion(a: string, b: string): number {
  const ma = /^p(\d+):t(\d+)$/.exec(a);
  const mb = /^p(\d+):t(\d+)$/.exec(b);
  if (!ma || !mb) return a === b ? 0 : 1;
  const aP = Number(ma[1]);
  const aT = Number(ma[2]);
  const bP = Number(mb[1]);
  const bT = Number(mb[2]);
  if (aP === bP && aT === bT) return 0;
  if (aP <= bP && aT <= bT) return -1;
  return 1;
}

export function createVersionedSnapshotCache(
  opts: VersionedSnapshotCacheOptions,
): VersionedSnapshotCache {
  const now = opts.now ?? (() => Date.now());
  const policy = {
    ...DEFAULT_CACHE_POLICIES.COMPLIANCE,
    ...(opts.maxEntries !== undefined ? { maxEntries: opts.maxEntries } : {}),
    ...(opts.idleTtlMs !== undefined ? { idleTtlMs: opts.idleTtlMs } : {}),
    ...(opts.maxStaleMs !== undefined ? { maxStaleMs: opts.maxStaleMs } : {}),
    ...(opts.redisTimeoutMs !== undefined ? { redisTimeoutMs: opts.redisTimeoutMs } : {}),
  };

  const cache = createManagedVersionedCache<SnapshotKeyInput, CompiledComplianceSnapshot>({
    policy,
    logger: opts.logger,
    now,
    keyOf: (input) =>
      `${input.tenantId}:${input.industry ?? DEFAULT_INDUSTRY_SENTINEL}:${input.channel}`,
    compareVersion: compareComplianceVersion,
    readVersion: async (input) => {
      const keys = [
        RedisKeys.compliancePlatformDictVersion(),
        RedisKeys.complianceTenantDictVersion(input.tenantId),
      ];
      const [platformVer, tenantVer] = await opts.redis.mget(...keys);
      return `p${platformVer ?? '0'}:t${tenantVer ?? '0'}`;
    },
    load: async (input, versionTag) => {
      const data = await opts.loader.load(input);
      return {
        version: versionTag === DEGRADED_REFRESH_VERSION ? 'degraded:local' : versionTag,
        dfa: compileDfa(data.rules),
        activeWhitelist: data.activeWhitelist,
        evolvedReplacements: data.evolvedReplacements,
        reachStartMinute: data.reachStartMinute,
        reachEndMinute: data.reachEndMinute,
        compiledAtMs: now(),
      };
    },
    onFailClosed: (err, context) =>
      AppError.complianceUnavailable('合规词库校验服务暂不可用，已拒绝放行，请稍后重试', {
        cacheKey: context.key,
        reason: context.reason,
        cause: err instanceof Error ? err.message : String(err),
      }),
  });

  function invalidateTenantLocal(tenantId: TenantId): void {
    const prefix = `${tenantId}:`;
    cache.invalidateMatching((key) => key.startsWith(prefix));
  }

  return {
    getSnapshot: (input) => cache.get(input),

    async bumpPlatformVersion(): Promise<number> {
      // 先同步清本机缓存再递增远端版本，防 Redis 挂起或失败期间本实例继续命中旧词库
      cache.clear();
      try {
        return await withRedisTimeout(
          opts.redis.incr(RedisKeys.compliancePlatformDictVersion()),
          policy.redisTimeoutMs,
          'compliance:bumpPlatformVersion',
        );
      } catch (err) {
        cache.recordInvalidationFailure();
        opts.logger.error(
          { err, cacheName: policy.name, sensitivity: policy.sensitivity },
          '递增平台合规词库版本号失败（本机缓存已清空）',
        );
        throw err;
      }
    },

    async bumpTenantVersion(tenantId: TenantId): Promise<number> {
      invalidateTenantLocal(tenantId);
      try {
        return await withRedisTimeout(
          opts.redis.incr(RedisKeys.complianceTenantDictVersion(tenantId)),
          policy.redisTimeoutMs,
          'compliance:bumpTenantVersion',
        );
      } catch (err) {
        cache.recordInvalidationFailure();
        opts.logger.error(
          { err, tenantId, cacheName: policy.name, sensitivity: policy.sensitivity },
          '递增租户合规词库版本号失败（本机该租户缓存已清空）',
        );
        throw err;
      }
    },

    clearLocalCache(): void {
      cache.clear();
    },

    invalidateTenant: invalidateTenantLocal,
    getStats: () => cache.getStats(),
  };
}
