import { RedisKeys, type ComplianceChannel, type Logger, type TenantId, type TenantIndustry } from '@lingshu/shared';
import { compileDfa, type CompiledDfa } from '../domain/dfa-engine.js';
import type { ComplianceSnapshotLoaderPort } from '../ports/index.js';

/**
 * 基于 Redis 版本号的多实例热刷新 DFA 快照缓存
 * - 通过 MGET 同时读取平台全局版本（ls:sys:compliance:dict_ver）与租户版本（ls:{tenantId}:compliance:dict_ver）；
 * - 进程内按快照键单飞去重（in-flight Promise），防止高并发击穿 PG；
 * - Redis 500ms 超时或断连故障时记录结构化 warn 日志，自动降级返回本地上一份有效快照（冷启动直查 PG）。
 */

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
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Redis version read timeout (${timeoutMs}ms)`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createVersionedSnapshotCache(
  opts: VersionedSnapshotCacheOptions,
): VersionedSnapshotCache {
  const timeoutMs = opts.redisTimeoutMs ?? 500;
  const snapshots = new Map<string, CompiledComplianceSnapshot>();
  const inflight = new Map<string, Promise<CompiledComplianceSnapshot>>();

  async function readVersionTag(tenantId: TenantId): Promise<string | null> {
    const keys = [
      RedisKeys.compliancePlatformDictVersion(),
      RedisKeys.complianceTenantDictVersion(tenantId),
    ];
    try {
      const [platformVer, tenantVer] = await withTimeout(opts.redis.mget(...keys), timeoutMs);
      return `p${platformVer ?? '0'}:t${tenantVer ?? '0'}`;
    } catch (err) {
      opts.logger.warn(
        { err, tenantId },
        '读取合规词库 Redis 版本失败，降级沿用本地有效快照',
      );
      return null;
    }
  }

  async function loadAndCompile(
    cacheKey: string,
    versionTag: string,
    input: { tenantId: TenantId; industry?: TenantIndustry; channel: ComplianceChannel },
  ): Promise<CompiledComplianceSnapshot> {
    const existing = inflight.get(cacheKey);
    if (existing) return existing;

    const task = (async () => {
      const data = await opts.loader.load(input);
      const compiled: CompiledComplianceSnapshot = {
        version: versionTag,
        dfa: compileDfa(data.rules),
        activeWhitelist: data.activeWhitelist,
        evolvedReplacements: data.evolvedReplacements,
        reachStartMinute: data.reachStartMinute,
        reachEndMinute: data.reachEndMinute,
        compiledAtMs: Date.now(),
      };
      snapshots.set(cacheKey, compiled);
      return compiled;
    })();

    inflight.set(cacheKey, task);
    try {
      return await task;
    } finally {
      inflight.delete(cacheKey);
    }
  }

  return {
    async getSnapshot(input) {
      const cacheKey = `${input.tenantId}:${input.industry ?? 'none'}:${input.channel}`;
      const local = snapshots.get(cacheKey);
      const remoteVersion = await readVersionTag(input.tenantId);

      // Redis 异常时：若本地已有有效快照直接降级复用；冷启动时直查 PG 编译一次
      if (remoteVersion === null) {
        if (local) return local;
        return loadAndCompile(cacheKey, 'degraded:local', input);
      }

      if (local && local.version === remoteVersion) {
        return local;
      }
      return loadAndCompile(cacheKey, remoteVersion, input);
    },

    async bumpPlatformVersion(): Promise<number> {
      return opts.redis.incr(RedisKeys.compliancePlatformDictVersion());
    },

    async bumpTenantVersion(tenantId: TenantId): Promise<number> {
      return opts.redis.incr(RedisKeys.complianceTenantDictVersion(tenantId));
    },

    clearLocalCache(): void {
      snapshots.clear();
    },
  };
}
