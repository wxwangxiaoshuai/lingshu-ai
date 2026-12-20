import {
  AppError,
  assertValidCacheLifecyclePolicy,
  type CacheLifecyclePolicy,
  type CacheLifecycleStats,
  type Logger,
} from '@lingshu/shared';
import { withRedisTimeout } from './redis-timeout.js';

/** 降级强制回源的内部单飞版本键 */
export const DEGRADED_REFRESH_VERSION = 'degraded:refresh';
const TTL_ONLY_VERSION = 'ttl:local';

interface CacheEntry<TValue> {
  readonly value: TValue;
  readonly version: string;
  readonly isDegraded: boolean;
  readonly loadedAtMs: number;
  verifiedAtMs: number;
  lastAccessedAtMs: number;
  readonly writeSeq: number;
}

interface InflightRecord<TValue> {
  readonly versionKey: string;
  readonly isDegraded: boolean;
  readonly startSeq: number;
  stale: boolean;
  promise: Promise<TValue>;
}

export interface ManagedVersionedCacheOptions<TKeyInput, TValue> {
  readonly policy: CacheLifecyclePolicy;
  readonly logger: Logger;
  readonly keyOf: (input: TKeyInput) => string;
  /** 可选远端版本读取器；引擎内部统一包裹 withRedisTimeout 并降级捕获 */
  readonly readVersion?: (input: TKeyInput) => Promise<string>;
  /** 可选版本单调比较器：>0 表示 a 新于 b，<0 表示 a 旧于 b，0 表示相等 */
  readonly compareVersion?: (a: string, b: string) => number;
  readonly load: (input: TKeyInput, version: string) => Promise<TValue>;
  readonly onFailClosed?: (err: unknown, context: { readonly key: string; readonly reason: string }) => Error;
  readonly now?: () => number;
}

export interface ManagedVersionedCache<TKeyInput, TValue> {
  get(input: TKeyInput): Promise<TValue>;
  invalidateKey(key: string): void;
  invalidateMatching(predicate: (key: string) => boolean): void;
  clear(): void;
  recordInvalidationFailure(): void;
  getStats(): CacheLifecycleStats;
}

/**
 * 灵枢统一有界版本缓存引擎（支持有界 LRU、TTL、单飞去重、单调版本与世代号防晚到覆写、陈旧宽限与 fail-closed）
 */
export function createManagedVersionedCache<TKeyInput, TValue>(
  opts: ManagedVersionedCacheOptions<TKeyInput, TValue>,
): ManagedVersionedCache<TKeyInput, TValue> {
  const { policy, logger } = opts;
  assertValidCacheLifecyclePolicy(policy);
  if (policy.maxEntries < 1) {
    throw AppError.validation(
      { maxEntries: [`${policy.sensitivity} 策略不允许创建进程内缓存（maxEntries=${policy.maxEntries}）`] },
      '禁止为非进程内缓存策略初始化有界缓存引擎',
    );
  }

  const now = opts.now ?? (() => Date.now());
  const entries = new Map<string, CacheEntry<TValue>>();
  const inflight = new Map<string, InflightRecord<TValue>>();
  const keyEpochs = new Map<string, number>();
  const readingKeys = new Map<string, number>();
  let writeSeq = 0;
  let globalClearEpoch = 0;

  function currentEpoch(cacheKey: string): string {
    return `${globalClearEpoch}:${keyEpochs.get(cacheKey) ?? 0}`;
  }

  function bumpKeyEpoch(cacheKey: string): void {
    keyEpochs.set(cacheKey, (keyEpochs.get(cacheKey) ?? 0) + 1);
    // 防止已淘汰键的 epoch 记录无限增长（仅在无活跃条目、无在途加载且无在途读版本时裁剪）
    if (keyEpochs.size > policy.maxEntries * 2) {
      for (const k of [...keyEpochs.keys()]) {
        if (!entries.has(k) && !inflight.has(k) && !readingKeys.has(k)) keyEpochs.delete(k);
      }
    }
  }

  const counters = {
    hits: 0,
    misses: 0,
    evictions: 0,
    staleHits: 0,
    forcedRefreshes: 0,
    failClosedCount: 0,
    invalidationFailures: 0,
  };

  function readValidLocal(cacheKey: string, nowMs: number): CacheEntry<TValue> | undefined {
    const entry = entries.get(cacheKey);
    if (!entry) return undefined;
    if (policy.idleTtlMs > 0) {
      const expired =
        policy.ttlMode === 'idle'
          ? nowMs - entry.lastAccessedAtMs > policy.idleTtlMs
          : nowMs - entry.loadedAtMs >= policy.idleTtlMs;
      if (expired) {
        entries.delete(cacheKey);
        return undefined;
      }
    }
    return entry;
  }

  function touchLru(cacheKey: string, entry: CacheEntry<TValue>, nowMs: number, refreshVerified: boolean): void {
    entry.lastAccessedAtMs = nowMs;
    if (refreshVerified) entry.verifiedAtMs = nowMs;
    entries.delete(cacheKey);
    entries.set(cacheKey, entry);
  }

  function commitEntry(cacheKey: string, next: CacheEntry<TValue>): void {
    if (entries.has(cacheKey)) {
      entries.delete(cacheKey);
    } else {
      while (entries.size >= policy.maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey === undefined) break;
        entries.delete(oldestKey);
        counters.evictions++;
      }
    }
    entries.set(cacheKey, next);
  }

  function canCommit(cacheKey: string, record: InflightRecord<TValue>): boolean {
    if (record.stale) return false;
    const current = entries.get(cacheKey);
    if (!current) return true;
    if (current.writeSeq > record.startSeq) return false;
    if (
      opts.compareVersion &&
      !record.isDegraded &&
      !current.isDegraded &&
      opts.compareVersion(record.versionKey, current.version) < 0
    ) {
      return false;
    }
    return true;
  }

  async function readVersionSafe(input: TKeyInput, cacheKey: string): Promise<string | null> {
    if (!opts.readVersion) return null;
    try {
      return await withRedisTimeout(
        opts.readVersion(input),
        policy.redisTimeoutMs,
        `${policy.name}:readVersion`,
      );
    } catch (err) {
      logger.warn(
        { err, cacheName: policy.name, sensitivity: policy.sensitivity, cacheKey },
        '读取远端缓存版本号失败或超时，进入陈旧宽限/强制回源判定',
      );
      return null;
    }
  }

  function singleFlightLoad(
    cacheKey: string,
    versionKey: string,
    isDegraded: boolean,
    input: TKeyInput,
  ): Promise<TValue> {
    const existing = inflight.get(cacheKey);
    if (existing && !existing.stale) {
      // 降级刷新不反杀在途单飞；乱序旧版本不反杀更新版本的健康单飞；同版本直接复用
      const keepExisting =
        isDegraded ||
        existing.versionKey === versionKey ||
        (!existing.isDegraded &&
          opts.compareVersion !== undefined &&
          opts.compareVersion(versionKey, existing.versionKey) < 0);
      if (keepExisting) return existing.promise;
      existing.stale = true;
    }

    const startSeq = ++writeSeq;
    const loadStartedAtMs = now();
    const record: InflightRecord<TValue> = {
      versionKey,
      isDegraded,
      startSeq,
      stale: false,
      promise: Promise.resolve() as unknown as Promise<TValue>,
    };

    // 先登记 inflight 再异步启动 opts.load，防止 opts.load 同步抛错时在 finally 中删不掉导致永久滞留
    inflight.set(cacheKey, record);
    record.promise = Promise.resolve()
      .then(() => opts.load(input, versionKey))
      .then((value) => {
        if (canCommit(cacheKey, record)) {
          commitEntry(cacheKey, {
            value,
            version: versionKey,
            isDegraded,
            loadedAtMs: loadStartedAtMs,
            verifiedAtMs: loadStartedAtMs,
            lastAccessedAtMs: now(),
            writeSeq: startSeq,
          });
        }
        return value;
      })
      .finally(() => {
        if (inflight.get(cacheKey) === record) {
          inflight.delete(cacheKey);
        }
      });

    return record.promise;
  }

  function handleLoadFailure(err: unknown, cacheKey: string, reason: string): never {
    if (policy.failureMode === 'FAIL_CLOSED') {
      counters.failClosedCount++;
      logger.error(
        { err, cacheName: policy.name, sensitivity: policy.sensitivity, cacheKey, reason },
        '缓存回源确认失败，触发 fail-closed 拒绝放行',
      );
      throw opts.onFailClosed
        ? opts.onFailClosed(err, { key: cacheKey, reason })
        : AppError.internal(err);
    }
    throw err;
  }

  async function resolveVersionWithEpochGuard(
    input: TKeyInput,
    cacheKey: string,
  ): Promise<{ readonly remoteVersion: string | null; readonly epochChanged: boolean }> {
    readingKeys.set(cacheKey, (readingKeys.get(cacheKey) ?? 0) + 1);
    try {
      const epoch1 = currentEpoch(cacheKey);
      const v1 = await readVersionSafe(input, cacheKey);
      if (currentEpoch(cacheKey) === epoch1) return { remoteVersion: v1, epochChanged: false };

      const epoch2 = currentEpoch(cacheKey);
      const v2 = await readVersionSafe(input, cacheKey);
      if (currentEpoch(cacheKey) === epoch2) return { remoteVersion: v2, epochChanged: false };
      return { remoteVersion: null, epochChanged: true };
    } finally {
      const left = (readingKeys.get(cacheKey) ?? 1) - 1;
      if (left <= 0) readingKeys.delete(cacheKey);
      else readingKeys.set(cacheKey, left);
    }
  }

  return {
    async get(input: TKeyInput): Promise<TValue> {
      const cacheKey = opts.keyOf(input);

      // 分支 1：纯本地有界 TTL + LRU + 单飞（无远端版本源，如能力自省微缓存）
      if (!opts.readVersion) {
        const nowMs = now();
        const local = readValidLocal(cacheKey, nowMs);
        if (local) {
          touchLru(cacheKey, local, nowMs, false);
          counters.hits++;
          return local.value;
        }
        counters.misses++;
        try {
          return await singleFlightLoad(cacheKey, TTL_ONLY_VERSION, false, input);
        } catch (err) {
          handleLoadFailure(err, cacheKey, 'ttl_miss_load_failed');
        }
      }

      // 分支 2：远端版本驱动（先读版本并检查失效世代，await 之后再读取本地条目防 TOCTOU）
      const { remoteVersion, epochChanged } = await resolveVersionWithEpochGuard(input, cacheKey);
      const nowMs = now();
      const local = readValidLocal(cacheKey, nowMs);

      if (epochChanged) {
        counters.forcedRefreshes++;
        try {
          return await singleFlightLoad(cacheKey, DEGRADED_REFRESH_VERSION, true, input);
        } catch (err) {
          handleLoadFailure(err, cacheKey, 'invalidation_race_refresh_failed');
        }
      }

      if (remoteVersion !== null) {
        const isUpToDate =
          local !== undefined &&
          !local.isDegraded &&
          (local.version === remoteVersion ||
            (opts.compareVersion !== undefined && opts.compareVersion(remoteVersion, local.version) < 0));
        if (isUpToDate) {
          touchLru(cacheKey, local, nowMs, true);
          counters.hits++;
          return local.value;
        }
        counters.misses++;
        try {
          return await singleFlightLoad(cacheKey, remoteVersion, false, input);
        } catch (err) {
          handleLoadFailure(err, cacheKey, local ? 'version_mismatch_load_failed' : 'cold_start_load_failed');
        }
      }

      // 分支 3：远端版本源异常/超时 -> 陈旧宽限判定或强制回源
      const staleAgeMs = local ? Math.max(0, nowMs - local.verifiedAtMs) : Number.POSITIVE_INFINITY;
      if (local && policy.maxStaleMs > 0 && staleAgeMs <= policy.maxStaleMs) {
        touchLru(cacheKey, local, nowMs, false);
        counters.staleHits++;
        logger.warn(
          { cacheName: policy.name, sensitivity: policy.sensitivity, cacheKey, staleAgeMs, maxStaleMs: policy.maxStaleMs },
          '远端版本不可用，宽限期内短时复用本地快照',
        );
        return local.value;
      }

      counters.forcedRefreshes++;
      logger.warn(
        {
          cacheName: policy.name,
          sensitivity: policy.sensitivity,
          cacheKey,
          reason: local ? 'stale_window_exceeded' : 'cold_start_degraded',
          staleAgeMs: local ? staleAgeMs : null,
        },
        '远端版本不可用且超出陈旧宽限或冷启动，强制回源加载',
      );
      try {
        return await singleFlightLoad(cacheKey, DEGRADED_REFRESH_VERSION, true, input);
      } catch (err) {
        handleLoadFailure(err, cacheKey, local ? 'stale_exceeded_load_failed' : 'degraded_cold_start_failed');
      }
    },

    invalidateKey(key: string): void {
      bumpKeyEpoch(key);
      entries.delete(key);
      const pending = inflight.get(key);
      if (pending) {
        pending.stale = true;
        inflight.delete(key);
      }
    },

    invalidateMatching(predicate: (key: string) => boolean): void {
      // 仅对命中的键递增 epoch（同时覆盖正在 readVersion 的在途键），避免跨租户失效放大
      const matched = new Set<string>();
      for (const key of entries.keys()) {
        if (predicate(key)) matched.add(key);
      }
      for (const key of inflight.keys()) {
        if (predicate(key)) matched.add(key);
      }
      for (const key of readingKeys.keys()) {
        if (predicate(key)) matched.add(key);
      }
      for (const key of matched) {
        bumpKeyEpoch(key);
        entries.delete(key);
        const pending = inflight.get(key);
        if (pending) {
          pending.stale = true;
          inflight.delete(key);
        }
      }
    },

    clear(): void {
      globalClearEpoch++;
      entries.clear();
      for (const pending of inflight.values()) {
        pending.stale = true;
      }
      inflight.clear();
      keyEpochs.clear();
    },

    recordInvalidationFailure(): void {
      counters.invalidationFailures++;
    },

    getStats(): CacheLifecycleStats {
      return {
        name: policy.name,
        sensitivity: policy.sensitivity,
        currentSize: entries.size,
        maxEntries: policy.maxEntries,
        ...counters,
      };
    },
  };
}
