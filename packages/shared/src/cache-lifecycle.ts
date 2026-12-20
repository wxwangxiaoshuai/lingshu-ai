import { AppError } from './errors.js';

/**
 * 灵枢 AI 全仓缓存生命周期公共契约（SSOT）
 * 按数据敏感度区分容量、TTL、最大陈旧期、超时与失败降级策略：
 * - BILLING / AUTH 为硬红线，严禁进程内缓存（maxEntries=0）与陈旧降级（maxStaleMs=0）；
 * - COMPLIANCE 允许极短宽限期，超期强制回源，无法确认合规时必须 fail-closed 拒绝放行。
 */

export type CacheSensitivity =
  | 'BILLING'
  | 'AUTH'
  | 'COMPLIANCE'
  | 'PLATFORM_CONFIG'
  | 'DERIVED_MICRO_CACHE';

export type CacheScope =
  | 'PLATFORM'
  | 'TENANT'
  | 'TENANT_INDUSTRY_CHANNEL'
  | 'PROFILE_VERSION';

export type CacheTtlMode = 'idle' | 'absolute';

export type CacheFailureMode = 'FAIL_CLOSED' | 'PROPAGATE' | 'BYPASS_TO_SOURCE';

export interface CacheLifecyclePolicy {
  readonly name: string;
  readonly sensitivity: CacheSensitivity;
  readonly scope: CacheScope;
  /** 进程内最大缓存条目数；BILLING / AUTH 必须为 0 */
  readonly maxEntries: number;
  /** 过期时间（毫秒）；0 表示不启用时间淘汰 */
  readonly idleTtlMs: number;
  /** idle：按最后访问时间计算；absolute：按加载发起时间计算 */
  readonly ttlMode: CacheTtlMode;
  /** 版本源异常时的最大陈旧宽限期（毫秒）；BILLING / AUTH 必须为 0 */
  readonly maxStaleMs: number;
  /** Redis 版本读/写操作超时上限（毫秒） */
  readonly redisTimeoutMs: number;
  /** 回源或确认失败时的处理策略 */
  readonly failureMode: CacheFailureMode;
}

export interface CacheLifecycleStats {
  readonly name: string;
  readonly sensitivity: CacheSensitivity;
  readonly currentSize: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly staleHits: number;
  readonly forcedRefreshes: number;
  readonly failClosedCount: number;
  readonly invalidationFailures: number;
}

/** 校验缓存生命周期策略不变量，防止将合规宽限策略误复制到计费或鉴权缓存 */
export function assertValidCacheLifecyclePolicy(policy: CacheLifecyclePolicy): void {
  if (!policy.name.trim()) {
    throw AppError.validation({ name: ['缓存策略名称不能为空'] });
  }
  if (!Number.isInteger(policy.maxEntries) || policy.maxEntries < 0) {
    throw AppError.validation({ maxEntries: ['maxEntries 必须为非负整数'] });
  }
  if (!Number.isFinite(policy.idleTtlMs) || policy.idleTtlMs < 0) {
    throw AppError.validation({ idleTtlMs: ['idleTtlMs 必须为非负有限数'] });
  }
  if (!Number.isFinite(policy.maxStaleMs) || policy.maxStaleMs < 0) {
    throw AppError.validation({ maxStaleMs: ['maxStaleMs 必须为非负有限数'] });
  }
  if (!Number.isFinite(policy.redisTimeoutMs) || policy.redisTimeoutMs <= 0) {
    throw AppError.validation({ redisTimeoutMs: ['redisTimeoutMs 必须为正有限数'] });
  }
  if (policy.sensitivity === 'BILLING' || policy.sensitivity === 'AUTH') {
    if (policy.maxStaleMs !== 0 || policy.maxEntries !== 0) {
      throw AppError.validation(
        { sensitivity: [`${policy.sensitivity} 敏感度缓存严禁配置陈旧宽限期或进程内缓存`] },
        `${policy.sensitivity} 敏感度缓存必须满足 maxStaleMs=0 且 maxEntries=0`,
      );
    }
  }
  if (policy.idleTtlMs > 0 && policy.maxStaleMs > policy.idleTtlMs) {
    throw AppError.validation(
      { maxStaleMs: ['maxStaleMs 不得大于 idleTtlMs'] },
      '缓存最大陈旧期不得超过过期时间',
    );
  }
}

/** 按数据敏感度预置的标准缓存生命周期策略（SSOT） */
export const DEFAULT_CACHE_POLICIES = {
  COMPLIANCE: {
    name: 'compliance-snapshot',
    sensitivity: 'COMPLIANCE',
    scope: 'TENANT_INDUSTRY_CHANNEL',
    maxEntries: 500,
    idleTtlMs: 15 * 60_000,
    ttlMode: 'idle',
    maxStaleMs: 30_000,
    redisTimeoutMs: 500,
    failureMode: 'FAIL_CLOSED',
  },
  PLATFORM_CONFIG: {
    name: 'model-runtime-config',
    sensitivity: 'PLATFORM_CONFIG',
    scope: 'PLATFORM',
    maxEntries: 1,
    idleTtlMs: 5_000,
    ttlMode: 'absolute',
    maxStaleMs: 0,
    redisTimeoutMs: 500,
    failureMode: 'PROPAGATE',
  },
  DERIVED_MICRO_CACHE: {
    name: 'capability-introspector',
    sensitivity: 'DERIVED_MICRO_CACHE',
    scope: 'PROFILE_VERSION',
    maxEntries: 256,
    idleTtlMs: 2_000,
    ttlMode: 'absolute',
    maxStaleMs: 0,
    redisTimeoutMs: 500,
    failureMode: 'PROPAGATE',
  },
  BILLING: {
    name: 'catalog-pricing',
    sensitivity: 'BILLING',
    scope: 'PLATFORM',
    maxEntries: 0,
    idleTtlMs: 300_000,
    ttlMode: 'absolute',
    maxStaleMs: 0,
    redisTimeoutMs: 500,
    failureMode: 'BYPASS_TO_SOURCE',
  },
  AUTH: {
    name: 'auth-context',
    sensitivity: 'AUTH',
    scope: 'TENANT',
    maxEntries: 0,
    idleTtlMs: 0,
    ttlMode: 'absolute',
    maxStaleMs: 0,
    redisTimeoutMs: 500,
    failureMode: 'FAIL_CLOSED',
  },
} as const satisfies Record<CacheSensitivity, CacheLifecyclePolicy>;
