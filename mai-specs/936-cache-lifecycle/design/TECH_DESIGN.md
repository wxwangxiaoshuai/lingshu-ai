# 936: P08 缓存生命周期管理 · 技术设计方案（v2 · 已关闭 L4 首轮全部评审意见）

- **Feature**：[BRIEF.md](../BRIEF.md)
- **有效需求来源**：[PRD.md](../prd/PRD.md)（AC-01 ~ AC-09）
- **风险分级**：**L4**（跨租户合规降级边界、`BILLING` 计费目录缓存、核心模型路由配置缓存；实施前须通过 3 位独立评审者方案评审）
- **数据库迁移**：无（零新表、零 DDL 变更）
- **第三方依赖变更**：无（零新增 npm 依赖，仅 `@lingshu/compliance` 新增工作区单向依赖 `@lingshu/redis`）

---

## 1. 架构总览与包依赖方向

遵循战略 DDD 与单向无环依赖原则（宪章 §1–§2）：

```mermaid
flowchart LR
  SHARED["@lingshu/shared\nCacheSensitivity / CacheLifecyclePolicy\nDEFAULT_CACHE_POLICIES / assertValidCacheLifecyclePolicy\nCOMPLIANCE_UNAVAILABLE (503)"]
  REDIS["@lingshu/redis\nwithRedisTimeout\ncreateManagedVersionedCache\n(有界LRU + TTL + 单飞 + 世代/单调版本防覆写 + 观测)"]
  COMP["@lingshu/compliance\ncreateVersionedSnapshotCache\n(COMPLIANCE 策略试点)"]
  AR["@lingshu/agent-runtime\nengine.ts BUFFER_BEFORE_SEND 失败防泄漏\ntool-plane.ts 透传 COMPLIANCE_UNAVAILABLE"]
  MR["@lingshu/model-runtime\nconfig-cache (PLATFORM_CONFIG)\ncapability-introspector (DERIVED_MICRO_CACHE)"]
  CD["@lingshu/core-domains\ncatalog-pricing.cache (BILLING)\n纯 Redis Cache-Aside + 超时 + 观测"]
  GATE["scripts/constraints/governance.mjs\nC3 缓存生命周期静态门禁"]

  REDIS --> SHARED
  COMP --> REDIS
  COMP --> SHARED
  AR --> SHARED
  MR --> REDIS
  MR --> SHARED
  CD --> REDIS
  CD --> SHARED
```

**依赖校验**：`@lingshu/redis` 仅依赖 `@lingshu/shared`，因此 `@lingshu/compliance`、`@lingshu/model-runtime`、`@lingshu/core-domains` 依赖 `@lingshu/redis` 完全单向无环。

**新增导出清单**：
- `packages/shared/src/index.ts`：新增 `export * from './cache-lifecycle.js'`；`packages/shared/src/errors.ts` 新增 `'COMPLIANCE_UNAVAILABLE'` 与 `AppError.complianceUnavailable`。
- `packages/redis/src/index.ts`：新增 `export * from './cache/redis-timeout.js'` 与 `export * from './cache/managed-versioned-cache.js'`。
- `.agents/rules/07-data-scale-performance.md`：按 `REQUIREMENTS.md` 同步补充缓存生命周期按需规则（敏感度分层、`C3` 门禁与反例引用）。

---

## 2. 公共契约设计（`@lingshu/shared`）

### 2.1 `packages/shared/src/cache-lifecycle.ts`

```ts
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
  readonly maxEntries: number;
  readonly idleTtlMs: number;
  readonly ttlMode: CacheTtlMode;
  readonly maxStaleMs: number;
  readonly redisTimeoutMs: number;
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
```

**策略硬不变量校验 `assertValidCacheLifecyclePolicy(policy)`**：
1. 若 `sensitivity === 'BILLING' || sensitivity === 'AUTH'`：
   - `maxStaleMs` 必须严格等于 `0`（严禁陈旧降级）；
   - `maxEntries` 必须严格等于 `0`（严禁在进程内缓存计费/鉴权状态）。
   - 违背时同步抛出 `AppError`（`VALIDATION_FAILED`），阻断启动/构造。
2. 数值边界：`maxEntries` 为非负整数；`idleTtlMs >= 0`、`maxStaleMs >= 0` 为有限数；`redisTimeoutMs > 0` 为有限正数。
3. 若 `idleTtlMs > 0 && maxStaleMs > idleTtlMs`，同步抛出 `AppError`（`VALIDATION_FAILED`），防止出现“已过 TTL 却仍在宽限期”的配置矛盾。

**默认预设 `DEFAULT_CACHE_POLICIES`**：
- `COMPLIANCE`: `maxEntries: 500`, `idleTtlMs: 900_000` (15m), `ttlMode: 'idle'`, `maxStaleMs: 30_000` (30s), `redisTimeoutMs: 500`, `failureMode: 'FAIL_CLOSED'`
- `PLATFORM_CONFIG`: `maxEntries: 1`, `idleTtlMs: 5_000` (5s), `ttlMode: 'absolute'`, `maxStaleMs: 0`, `redisTimeoutMs: 500`, `failureMode: 'PROPAGATE'`
- `DERIVED_MICRO_CACHE`: `maxEntries: 256`, `idleTtlMs: 2_000` (2s), `ttlMode: 'absolute'`, `maxStaleMs: 0`, `redisTimeoutMs: 500`, `failureMode: 'PROPAGATE'`
- `BILLING`: `maxEntries: 0`, `idleTtlMs: 300_000` (5m Redis TTL), `ttlMode: 'absolute'`, `maxStaleMs: 0`, `redisTimeoutMs: 500`, `failureMode: 'BYPASS_TO_SOURCE'`
- `AUTH`: `maxEntries: 0`, `idleTtlMs: 0`, `ttlMode: 'absolute'`, `maxStaleMs: 0`, `redisTimeoutMs: 500`, `failureMode: 'FAIL_CLOSED'`

### 2.2 新增错误码（`packages/shared/src/errors.ts`）
- 新增 `ErrorCode`: `'COMPLIANCE_UNAVAILABLE'`
- 新增静态构造器 `AppError.complianceUnavailable(message = '合规校验服务暂不可用，请稍后重试', detail?: unknown)`：HTTP `503`，`retryable: true`。

---

## 3. 公共引擎设计（`@lingshu/redis`）

### 3.1 `packages/redis/src/cache/redis-timeout.ts`
- `withRedisTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T>`
- **防 `unhandledRejection` 硬契约**：入口首行即挂载 `void promise.catch(() => undefined)`，确保即便超时后或前置校验抛错时底层 Promise 延迟拒绝，绝不触发进程级 `unhandledRejection`；使用 `Promise.race` + `finally { clearTimeout(timer) }` 防止定时器句柄泄漏。

### 3.2 `packages/redis/src/cache/managed-versioned-cache.ts`

```ts
export interface ManagedVersionedCacheOptions<TKeyInput, TValue> {
  readonly policy: CacheLifecyclePolicy;
  readonly logger: Logger;
  readonly keyOf: (input: TKeyInput) => string;
  /** 可选远端版本读取器；引擎内部统一包裹 withRedisTimeout(readVersion(input), policy.redisTimeoutMs) 并捕获异常转为降级分支 */
  readonly readVersion?: (input: TKeyInput) => Promise<string>;
  /** 可选版本单调比较器：返回值 > 0 表示 a 新于 b，< 0 表示 a 旧于 b，0 表示相等；用于拦截 readVersion 乱序返回反杀新版本 */
  readonly compareVersion?: (a: string, b: string) => number;
  readonly load: (input: TKeyInput, version: string) => Promise<TValue>;
  readonly onFailClosed?: (err: unknown, context: { key: string; reason: string }) => Error;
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
```

#### 核心机制与并发不变量

1. **构造期硬校验**：
   - 调用 `assertValidCacheLifecyclePolicy(opts.policy)`；
   - 额外校验 `opts.policy.maxEntries >= 1`（彻底阻止 `BILLING`/`AUTH` 策略误用进程内引擎）。
2. **$O(1)$ 有界 LRU + 先判 TTL 前置规则**：
   - 底层使用 JS `Map<string, CacheEntry<TValue>>` 维护访问顺序。
   - **前置规则**：所有读取本地条目的分支都先执行 `readValidLocal(cacheKey, nowMs)`——若 `idleTtlMs > 0` 且（`ttlMode === 'idle'` 时 `nowMs - entry.lastAccessedAtMs > idleTtlMs`，或 `ttlMode === 'absolute'` 时 `nowMs - entry.loadedAtMs >= idleTtlMs`），立即删除该过期条目并视为不存在。
   - 命中时执行 `delete + set` 移至队尾（MRU）；写入**新键**且 `entries.size >= maxEntries` 时淘汰队首最久未访问键并 `evictions++`；**更新已存在键**时先 `delete` 再 `set`，不误计淘汰（覆盖 `maxEntries = 1` 边界）。
3. **TOCTOU 防护（`invalidationEpoch`）与 `await readVersion()` 后再读本地**：
   - 维护单调递增 `invalidationEpoch`（每次 `clear()` / `invalidateKey()` / `invalidateMatching()` 均递增）。
   - `get()` 严禁在 `await readVersion()` 之前读取并跨 `await` 持有 `local` 引用：
     1. 先记录 `epochBeforeRead = invalidationEpoch`；
     2. 由引擎统一执行 `withRedisTimeout(opts.readVersion(input), policy.redisTimeoutMs, ...)` 并 `try/catch`（异常/超时得 `remoteVer = null`）；
     3. 若 `invalidationEpoch !== epochBeforeRead`（读版本期间发生了 `clear()`/`invalidate*()`），丢弃本次 `remoteVer` 并最多重试 1 次重读版本（若仍变化则直接以当前最新 `invalidationEpoch` 强制回源，绝不使用旧版本或旧本地条目）；
     4. 在 `await` 之后才调用 `readValidLocal(cacheKey, now())`。
4. **单调版本保护（`compareVersion`）+ 按 `(cacheKey, targetVersion)` 单飞 + 世代防晚到覆写**：
   - 维护单调递增 `writeSeq` 及 `inflight = new Map<string, InflightRecord<TValue>>()`（键为 `cacheKey`）。
   - `InflightRecord` 包含 `{ versionKey: string; isDegraded: boolean; startSeq: number; stale: boolean; promise: Promise<TValue> }`。
   - **乱序版本防反杀**：当 `compareVersion` 存在且 `remoteVer !== null`：
     - 若本地有效条目 `local` 存在且 `!local.isDegraded` 且 `compareVersion(remoteVer, local.version) < 0`（`remoteVer` 严格旧于已缓存新版本）-> 直接命中并返回 `local`（`hits++`），绝不倒退回源！
     - 若同键存在 `!existing.stale && !existing.isDegraded` 的在途请求且 `compareVersion(remoteVer, existing.versionKey) < 0` -> 直接复用 `existing.promise`，绝不把更新版本的在途请求标为 `stale`！
   - **降级请求不反杀健康单飞**：当 `targetVersion === 'degraded:refresh'` 且同键已存在 `!existing.stale` 的在途请求（无论是健康版本还是降级刷新），**直接复用 `existing.promise`**，禁止降级请求踢掉健康在途加载。
   - **其他同键并发**：
     - `existing.versionKey === targetVersion && !existing.stale` -> 直接复用 `existing.promise`（单飞去重）；
     - 否则（版本确实升级）-> 将 `existing.stale = true`，发起新在途请求并替换 `inflight.set(cacheKey, nextRecord)`。
   - **时间基准防陈旧期放大**：`loadStartedAtMs = now()` 在发起 `opts.load(...)` 前采集；回源成功后写入条目的 `loadedAtMs` 与 `verifiedAtMs` 均取 `loadStartedAtMs`（而非完成时刻），避免慢查询放大 `maxStaleMs`。
   - **提交守卫**：回源完成时仅当 `!record.stale` 且（当前无条目或 `current.writeSeq < record.startSeq`，且若 `compareVersion` 存在且两者均非降级则 `compareVersion(version, current.version) >= 0`）才写入 `entries`；晚到旧结果绝不覆写新版本或已被清空的槽位。`finally` 中仅当 `inflight.get(cacheKey) === record` 时删除 `inflight`。
   - **统计口径**：`failClosedCount` 在 `get()` 外层捕获回源失败并按 `FAIL_CLOSED` 拒绝时递增（按被拒绝请求数统计，与外部 503 响应 1:1 对齐）。

5. **完整状态转移表（均在 TTL 前置检查后执行）**：

| 版本源路径 | 本地有效快照（已过 TTL 判定） | 动作 | 统计与日志 |
|---|---|---|---|
| `readVersion === undefined`（纯本地 TTL/LRU） | 存在 | 触碰 LRU，返回本地 | `hits++` |
| `readVersion === undefined` | 不存在 | 单飞回源 `(cacheKey, 'ttl')`，成功写入 `isDegraded=false` | `misses++`；失败则按 `failureMode` 抛出 |
| 健康（返回 `remoteVer`） | 存在、`!isDegraded` 且（`version === remoteVer` 或 `compareVersion(remoteVer, version) < 0`） | 刷新 `verifiedAtMs=now`、`lastAccessedAtMs=now`，触碰 LRU，返回本地 | `hits++` |
| 健康（返回 `remoteVer`） | 不存在、`isDegraded`，或 `remoteVer` 新于/不同于 `local.version` | 单飞回源 `(cacheKey, remoteVer)`，成功写入 `isDegraded=false, loadedAtMs=verifiedAtMs=loadStartedAtMs` | `misses++`；回源失败且 `FAIL_CLOSED` -> `failClosedCount++` 并抛 `onFailClosed`（绝不复用已知过期快照） |
| 异常 / 超时（`null`） | 存在且 `maxStaleMs > 0` 且 `now - verifiedAtMs <= maxStaleMs` | 复用本地快照（**不刷新 `verifiedAtMs`**，仅触碰 LRU） | `staleHits++`，打结构化 `warn`（含 `staleAgeMs`） |
| 异常 / 超时（`null`） | 不存在，或 `maxStaleMs === 0`，或 `now - verifiedAtMs > maxStaleMs` | 若已有健康/降级在途单飞则复用，否则强制单飞回源 `(cacheKey, 'degraded:refresh')`，成功写入 `isDegraded=true, loadedAtMs=verifiedAtMs=loadStartedAtMs` | `forcedRefreshes++`，打结构化 `warn`；回源失败且 `FAIL_CLOSED` -> `failClosedCount++` 并抛 `onFailClosed` |
| 恢复（再次返回 `pX:tY`） | 本地为 `isDegraded=true` | 命中条件 `!isDegraded` 为假，立即回源并覆盖为 `isDegraded=false, version=pX:tY` | 自动收敛至远端最新有效版本 |

---

## 4. 全仓 4 处热缓存迁移与上游调用方适配

### 4.1 合规词库编译快照（`packages/compliance/src/cache/versioned-snapshot.ts`，`COMPLIANCE`）
- **最小耦合与向后兼容**：保留最小 `RedisVersionClient`（仅 `mget`/`incr`），不强绑定完整 `ioredis`；`VersionedSnapshotCache` 保留全部现有方法，新增可选方法 `invalidateTenant?(tenantId: TenantId): void` 与 `getStats?(): CacheLifecycleStats`（100% 兼容存量 mock）。
- **策略与单调版本比较**：
  - 策略：`{ ...DEFAULT_CACHE_POLICIES.COMPLIANCE, ...(opts覆盖项) }`，默认 `maxEntries=500`、`idleTtlMs=900_000`、`maxStaleMs=30_000`、`redisTimeoutMs=500`、`failureMode='FAIL_CLOSED'`；
  - `compareVersion`：解析 `p{P}:t{T}` 数值对，比较 `aP >= bP && aT >= bT`（任一维度严格更大且另一维度不小则判新，严格更小则判旧，避免 `readVersion` 乱序反杀）。
- **键隔离**：`${input.tenantId}:${input.industry ?? '__default__'}:${input.channel}`（使用不可能与枚举冲突的哨兵 `__default__`），按租户前缀 `${tenantId}:` 精确失效，租户 A 失效绝不影响租户 B。
- **fail-closed**：`onFailClosed` 返回 `AppError.complianceUnavailable('合规词库校验服务暂不可用，已拒绝放行，请稍后重试', { cacheKey, reason })`。
- **版本写入顺序与超时防护（关闭 P0-2 / P1-3）**：
  - `bumpPlatformVersion()`：**先同步调用 `cache.clear()`**，再执行 `withRedisTimeout(opts.redis.incr(RedisKeys.compliancePlatformDictVersion()), policy.redisTimeoutMs, 'compliance:bumpPlatformVersion')`；若超时/失败，调用 `cache.recordInvalidationFailure()` + `logger.error` 并向上抛错；
  - `bumpTenantVersion(tenantId)`：**先同步调用 `invalidateTenant(tenantId)`**，再执行 `withRedisTimeout(opts.redis.incr(RedisKeys.complianceTenantDictVersion(tenantId)), policy.redisTimeoutMs, 'compliance:bumpTenantVersion')`；若超时/失败，调用 `cache.recordInvalidationFailure()` + `logger.error` 并向上抛错。
- **多实例写失败脑裂边界声明**：调用方（`compliance-admin.service.ts`、`compliance-merchant.service.ts`）严禁吞掉 `bump*Version` 异常；Redis 只读脑裂期间本实例已立即清空，其他实例依赖告警与管理端重试递增版本或 `idleTtlMs` 收敛。

### 4.2 上游合规调用方 fail-closed 闭环适配（关闭评审者 #1 P0-1 / P1-1）
1. **`packages/agent-runtime/src/core/engine.ts`（`BUFFER_BEFORE_SEND` 原文防泄漏）**：
   - 在 `catch (err)` 分支中，当 `policy.outputComplianceMode === 'BUFFER_BEFORE_SEND'` 且 `counters.assistantEventSeqs.length > 0` 时：
     - 同步清空内存 `events` 中本轮尚未审改的 `assistant/message.text`（设为 `''`）并将 `finalPlainText = ''`；
     - 若 `durableCtx && !scope.isLockLost()`，执行 `durableCtx.durableStore.commitMilestone(...)` 对 `counters.assistantEventSeqs` 下发 `eventPayloadPatches`（`{ text: '' }`），确保 PG `agent_events` 中不残留任何未经合规确认的违禁草稿文本，再返回 `FAILED(COMPLIANCE_UNAVAILABLE)`。
2. **`packages/agent-runtime/src/core/tool-plane.ts`（503 语义透传）**：
   - `executeTool`（L887）与 `executeApprovedTool`（L999）的 `AppError` 分支显式识别 `err.code === 'COMPLIANCE_UNAVAILABLE'`，原样透传 `errorCode: 'COMPLIANCE_UNAVAILABLE'` 与 `retryable: err.retryable`（`true`），不再压平为 `TOOL_EXECUTION_FAILED`。

### 4.3 模型运行时配置缓存（`packages/model-runtime/src/infra/config-cache.ts`，`PLATFORM_CONFIG`）
- 迁移至 `createManagedVersionedCache`：
  - 策略：`{ ...DEFAULT_CACHE_POLICIES.PLATFORM_CONFIG, idleTtlMs: deps.l1TtlMs ?? 5_000, redisTimeoutMs: deps.redisTimeoutMs ?? 500 }`；
  - `keyOf: () => 'global'`；
  - `readVersion`：读取 `RedisKeys.modelRuntimeConfigVersion()`（默认 `'0'`），引擎统一 500ms 超时控制；`compareVersion` 按整数比较单调性；
  - **降级版本区分度（关闭 P1-4）**：`load(input, version)` 回调中若 `version === 'degraded:refresh'`，将 `ModelRuntimeSnapshot.version` 设为 `degraded:${now()}:${++degradedSeq}`，保持下游 `capability-introspector` 微缓存键与 `policyFingerprint` 的实时区分度；
  - `invalidateAllInstances()`：**先同步调用 `cache.clear()`**（立即将任何在途加载标为 `stale = true` 防晚到覆写），再以 `withRedisTimeout(deps.redis.incr(...), timeoutMs, 'model-runtime:invalidateConfig')` 递增远端版本，失败记 `error` + `recordInvalidationFailure()`；
  - 暴露可选 `getStats?(): CacheLifecycleStats`；
  - **故障期 PG 放大边界确认**：Redis 持续故障时因 `maxStaleMs = 0`，每个新波次请求会经单飞合并后直查 PG 3 表并解密渠道凭证，符合“绝不静默沿用未知状态旧凭证”的硬边界；并发流量由引擎单飞合并并由 `forcedRefreshes` 指标告警兜底。

### 4.4 能力自省微缓存（`packages/model-runtime/src/core/capability-introspector.ts`，`DERIVED_MICRO_CACHE`）
- 删除无界 `const microCache = new Map()`；
- 迁移至 `createManagedVersionedCache`：
  - 策略：`{ ...DEFAULT_CACHE_POLICIES.DERIVED_MICRO_CACHE, maxEntries: 256, idleTtlMs: 2_000, ttlMode: 'absolute', maxStaleMs: 0 }`；
  - `logger` 兼容：`deps.logger ?? createLogger('model-runtime:capability-introspector')`（新增可选 `logger?: Logger`，100% 兼容现有调用方与单测）；
  - `keyOf: ({ snapshot, profileKey }) => `${snapshot.version}:${profileKey}``；无 `readVersion`（纯本地有界 LRU + 2s 绝对 TTL + 同键单飞）；
  - 在 `CapabilityIntrospector` 接口新增可选 `getStats?(): CacheLifecycleStats`。

### 4.5 目录与计价 Redis 缓存（`packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts`，`BILLING`）
- 构造期调用 `assertValidCacheLifecyclePolicy(DEFAULT_CACHE_POLICIES.BILLING)`，硬断言 `maxEntries === 0 && maxStaleMs === 0`；
- 所有 Redis `get` / `set` / `del` 均包 `withRedisTimeout(..., policy.redisTimeoutMs, ...)`（默认 500ms）；
- `get` 超时/异常：记 `warn` 返回 `null` 触发上层直查 PG（`BYPASS_TO_SOURCE`，零进程内陈旧兜底）；
- `del`（`invalidateSku` / `invalidateMeter`）超时/异常：记结构化 `error` 日志（带 `cacheName`、`sensitivity: 'BILLING'`、`keys`）并递增 `invalidationFailures`，不回滚已提交 PG 事务；
- `CatalogPricingCachePort` 同步新增可选 `getStats?: () => CacheLifecycleStats`；
- **已知协议边界声明**：`withRedisTimeout` 超时返回不会取消 ioredis 客户端底层已入队命令；`setJson` 超时/失败不重试，极端情况下若旧 `SET` 在重连后落盘并晚于 `DEL`，仍受 300s Redis TTL 收敛，若后续需彻底根治慢 `SET` 覆写 `DEL` 可演进为 Redis 版本号键方案。

---

## 5. 静态门禁设计（`C3`）

在 `scripts/constraints/governance.mjs` 新增规则 `C3`（零误报、防绕过）：
1. **敏感度红线检测**：
   - 扫描全仓生产 TS 文件中的对象字面量（`ObjectLiteralExpression`）；
   - 若对象包含 `sensitivity: 'BILLING'` / `'AUTH'`，**或**包含 `SpreadAssignment` 引用 `DEFAULT_CACHE_POLICIES.BILLING` / `DEFAULT_CACHE_POLICIES.AUTH`：
     - 检查其显式属性 `maxStaleMs` 与 `maxEntries`——凡属性值 AST 不是字面量 `0`（含正数字面量、二元表达式 `30 * 1000` 或非常量表达式），立即报 `C3` 阻断！
2. **无界 `Map` 缓存防回退与新增拦截（精确 AST 作用域）**：
   - 目标文件：4 个已收口缓存模块 + 全仓生产路径匹配 `/(?:cache|snapshot)[^/]*\.ts$/i` 或 `/\/cache\/[^/]+\.ts$/i` 的文件（排除 `packages/redis/src/cache/managed-versioned-cache.ts` 与测试文件）；
   - **AST 作用域精确判定**：仅拦截**模块顶层**、**导出工厂函数（`create*`）直接函数体块**或**类实例属性**上的 `new Map()`（避免误报函数内部单次构建数据的局部 `Map`，如 `config-cache.ts` `loadFromDb()` 中的 `providersById` / `assetsByKey` / `profilesByKey`）。
   - 如全仓扫描存在合理存量例外，须显式登记并说明，禁止给新增违规涨预算。
3. 在 `scripts/constraints/governance.test.mjs` 补充 `C3` 正反例自动化测试（覆盖 spread 覆写、表达式 `30 * 1000`、工厂顶层 `new Map()`、以及嵌套函数 `loadFromDb` 内合法 `new Map()` 放行）。

---

## 6. 验证策略、反例与真机零残留契约

### 6.1 确定性单元测试（注入 `now`，零 flaky sleep）
1. `@lingshu/shared`：`assertValidCacheLifecyclePolicy` 正反例（`BILLING`/`AUTH` 正 `maxStaleMs`/`maxEntries`、`maxStaleMs > idleTtlMs` 必抛错）。
2. `@lingshu/redis`：`createManagedVersionedCache` 与 `withRedisTimeout` 全边界——有界 LRU（含 `maxEntries=1` 同键更新不误计淘汰）、空闲/绝对 TTL、同版本单飞、**`readVersion` 乱序返回不反杀新版本**、**`clear()`/`invalidateMatching()` 跨 `await readVersion()` TOCTOU 防护**、**`degraded:refresh` 不反杀健康在途单飞**、`loadStartedAtMs` 时间基准、晚到旧结果防覆写、宽限复用、超期强制回源、fail-closed 按请求计数、恢复收敛、`withRedisTimeout` 超时无 `unhandledRejection`。
3. `@lingshu/compliance`：D20 全套反例（高基数 600 键容量 ≤ 500、租户隔离、宽限复用、超 30s 强制回源命中新词、Redis+PG 双故障 503、Redis 健康版本变更但 PG 故障 503、`bump*Version` 先清本机 + 超时失败记录 `invalidationFailures`）。
4. `@lingshu/agent-runtime`：`BUFFER_BEFORE_SEND` 模式下 `COMPLIANCE_UNAVAILABLE` 抛出时 PG `agent_events` 原文清空补丁验证；`ToolPlane` `executeTool` / `executeApprovedTool` 透传 `COMPLIANCE_UNAVAILABLE` 与 `retryable: true`。
5. `@lingshu/model-runtime`：`config-cache` 并发 `invalidateAllInstances()` 防晚到覆写、Redis 超时直查 PG 及 `degraded:*` 版本区分度；`capability-introspector` 500 个不同版本号调用后 `getStats().currentSize <= 256`。
6. `@lingshu/core-domains`：`catalog-pricing.cache` Redis 挂起 500ms 内超时回源 PG、`del` 失败记录 `invalidationFailures` 且不阻断事务。
7. `scripts/constraints/governance.test.mjs`：`C3` 门禁全套正反例。

### 6.2 真机 PG + Redis 集成验收与零残留清理契约
使用本地真机连接串（`TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`）：
1. **合规快照真机集成测试（新增 `packages/compliance/src/cache/versioned-snapshot.pg-redis.integration.test.ts` 或接入 `apps/api` 真机测试）**：
   - 使用真实 PG（`withTenantTransaction` + 真实写入/修改合规词条）与真实 `ioredis` 客户端外包**可控故障注入代理**（正常段 100% 透传真实 Redis `mget`/`incr`，故障段拦截抛错/模拟超时）+ 确定性 `now` 注入；
   - 必验链路：冷启动读 PG → 健康热刷新（改词 + `bumpTenantVersion`）→ Redis 故障 10s（≤ 30s）宽限复用 → PG 写入新违禁词且时间推进至 35s（> 30s）强制回源 PG 拦截新词 → Redis 恢复并递增版本后快照收敛为 `pX:tY` → Redis 故障 + PG 失败抛出 `COMPLIANCE_UNAVAILABLE` (503)。
2. **其余 3 处迁移缓存真机回归**：
   - 运行 `packages/model-runtime`、`packages/core-domains`、`apps/api`、`apps/agent-worker` 受影响真机集成测试，额外覆盖 `config-cache` 真机 PG+Redis 并发 `invalidateAllInstances()` 与 `catalog-pricing.cache` 真机 Redis 读写/失效/回源。
3. **测试数据零残留回收契约（严守宪章铁律 #3 与门禁 `S1`）**：
   - 严禁调用 `FLUSHDB`/`FLUSHALL`；
   - 测试创建的临时租户、合规词条、模型资产/SKU 在 `afterAll`/`finally` 按唯一测试 ID 精准删除 PG 行，并精准 `DEL` 租户级 Redis Key（`ls:{tenantId}:compliance:dict_ver`）；
   - 平台级全局 Key（`ls:sys:compliance:dict_ver`、`ls:sys:model_runtime:config_ver`、`ls:sys:catalog:*`、`ls:sys:pricing:*`）：测试前快照原始值（存在则记录原值与剩余 TTL，不存在则记 `null`），`finally` 中精准还原原值或精准 `DEL` 测试写入的 Key。
