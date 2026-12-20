# 936: P08 缓存生命周期管理 · 测试计划与验收映射

- **有效需求来源**：[PRD.md](../prd/PRD.md)（AC-01 ~ AC-09）
- **技术方案**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v2，已通过 L4 三路独立复评 3/3）
- **风险分级**：L4

---

## 1. AC → 测试用例与执行入口映射

| AC | 场景类型 | 测试用例与断言 | 执行位置 |
|---|---|---|---|
| **AC-01** | 正常 + 反例 | `assertValidCacheLifecyclePolicy` 放行 5 类默认策略；对 `BILLING`/`AUTH` 设 `maxStaleMs > 0` 或 `maxEntries > 0`、`maxStaleMs > idleTtlMs` 同步抛 `VALIDATION_FAILED`；`AppError.complianceUnavailable` 返回 `503` + `retryable: true`。 | `packages/shared/src/cache-lifecycle.test.ts` |
| **AC-02** | 边界 + 并发 + 故障 | `createManagedVersionedCache`：高基数 LRU 淘汰（含 `maxEntries=1` 同键更新不误计淘汰）、idle/absolute TTL、同键同版本单飞、`compareVersion` 拦截乱序旧版本反杀、`clear()`/`invalidateMatching()` 跨 `await readVersion()` TOCTOU 防护、`degraded:refresh` 不反杀健康单飞、`loadStartedAtMs` 时间基准、宽限复用、超期强制回源、fail-closed 按请求计数、Redis 恢复收敛、`withRedisTimeout` 无 `unhandledRejection`。 | `packages/redis/src/cache/managed-versioned-cache.test.ts` |
| **AC-03 / AC-04 / AC-05** | 单元 + D20 反例 | `createVersionedSnapshotCache`：600 键容量 ≤ 500、租户×行业×渠道隔离、宽限期内复用、超 30s 强制回源命中新词、Redis+PG 双故障抛 `COMPLIANCE_UNAVAILABLE` (503)、Redis 版本升级但 PG 故障直接抛 503（不复用已知过期旧词库）、`bumpPlatformVersion`/`bumpTenantVersion` 先清本机再带超时 `incr`、失败记 `invalidationFailures` 并抛错。 | `packages/compliance/src/compliance.test.ts` |
| **AC-04（上游调用方）** | 异常防泄漏 + 透传 | `engine.ts` `BUFFER_BEFORE_SEND` 模式下 `COMPLIANCE_UNAVAILABLE` 抛出时，同步清空内存并下发 `eventPayloadPatches` 清空 PG 草稿（补丁失败不覆盖原错误）；`tool-plane.ts` `executeTool` / `executeApprovedTool` 透传 `COMPLIANCE_UNAVAILABLE` 及 `retryable: true`。 | `packages/agent-runtime/src/core/runtime-hardening.test.ts`（或专项单测） |
| **AC-06** | 并发 + 超时 | `createModelConfigCache`：`invalidateAllInstances()` 期间慢 `loadFromDb` 晚到绝不覆写新快照；Redis 挂起在 500ms 内超时直查 PG；降级期间 `snapshot.version` 唯一递增区分。 | `packages/model-runtime/src/infra/config-cache.test.ts` |
| **AC-07** | 容量泄漏反例 | `createCapabilityIntrospector`：连续 500 个不同 `snapshot.version` 调用后 `getStats().currentSize <= 256`，同键并发单飞去重。 | `packages/model-runtime/src/core/capability-introspector.test.ts` |
| **AC-08** | 超时 + 失败观测 | `createRedisCatalogPricingCache`：Redis `get` 挂起 500ms 内超时返回 `null` 回源 PG；`del` 失败记录 `invalidationFailures` 且不阻断事务；零进程内缓存（`maxEntries=0, maxStaleMs=0`）。 | `packages/core-domains/src/catalog-pricing/catalog-pricing.cache.test.ts` |
| **AC-09** | 静态门禁 `C3` | 正反例测试：拦截 `sensitivity: 'BILLING'/'AUTH'` 与 `...DEFAULT_CACHE_POLICIES.BILLING` 非零 `maxStaleMs`/`maxEntries`（含 `30 * 1000`）；拦截缓存文件顶层/工厂体 `new Map()`；放行 `loadFromDb()` 内合法局部 `Map`。 | `scripts/constraints/governance.test.mjs` |
| **AC-03~08（真机）** | 真机 PG + Redis 集成 | 使用真实 PG + 真实 Redis（外包可控故障注入代理）验证合规快照冷启动、热刷新、30s 宽限、超 30s 强制回源命中 PG 新词、恢复收敛 `pX:tY`、双故障 503；验证 `config-cache` 并发失效与 `catalog-pricing.cache` 真机读写/失效；全量后置校验零残留。 | `apps/api/test/cache-lifecycle.pg-redis.integration.test.ts` + 既有真机集成测试 |

---

## 2. 真机环境与零残留清理契约

- 必须显式传入：`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL=redis://localhost:6379/0`。
- 严禁 `FLUSHDB`/`FLUSHALL`。
- 临时租户 PG 数据与租户级 Redis Key 在 `afterAll`/`finally` 精准删除；平台级 Key（`ls:sys:compliance:dict_ver`、`ls:sys:model_runtime:config_ver`、`ls:sys:catalog:*`、`ls:sys:pricing:*`）测试前快照原值与 TTL，`finally` 中精准还原或 `DEL`。
