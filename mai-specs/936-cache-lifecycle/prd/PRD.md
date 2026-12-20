# 936: P08 缓存生命周期管理 · PRD

- **Feature**：[BRIEF.md](../BRIEF.md)
- **原始需求与债务证据**：[REQUIREMENTS.md](../context/REQUIREMENTS.md) · [D20 防复发案例](../../../.agents/engineering-cases/data-scale-performance.md)
- **风险分级**：**L4**（涉及多租户合规降级边界、`BILLING` 计费目录缓存及核心模型路由配置缓存；方案与代码评审各需 3 位独立评审者）
- **UI 变更**：无（纯后端公共基础设施、领域缓存迁移与静态门禁）

---

## 1. 目标与范围

### 1.1 核心目标
1. 在 `@lingshu/shared` 与 `@lingshu/redis` 建立全仓统一的 **缓存生命周期策略契约** 与 **有界版本缓存引擎**，按数据敏感度（`BILLING`、`AUTH`、`COMPLIANCE`、`PLATFORM_CONFIG`、`DERIVED_MICRO_CACHE`）严格区分作用域、容量、空闲 TTL、最大陈旧期、回源与降级策略。
2. 彻底根治 **D20（合规词库编译快照缓存）** 无界常驻、断连无限陈旧、同键并发未按版本单飞、旧结果晚到覆写及缺乏 fail-closed 保护的问题。
3. **一次性收尾全仓剩余热缓存技术债**，不留第三阶段尾巴：
   - `packages/model-runtime/src/infra/config-cache.ts`（模型运行时配置快照缓存）
   - `packages/model-runtime/src/core/capability-introspector.ts`（能力自省微缓存）
   - `packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts`（平台目录与计价 Redis Cache-Aside 缓存）
4. 交付自动化静态门禁 `C3`、可复现单测与本地真机 PG + Redis 集成回归证据。

### 1.2 非目标与显式排除项
- 保留健康状态版本比对、冷启动读库与合规正常复检逻辑，不改变 `ComplianceGuardService` 正常裁决语义。
- 不将合规宽限策略（`maxStaleMs > 0`）复制到 `BILLING` 或 `AUTH` 缓存；`catalog-pricing.cache.ts` 保持纯 Redis Cache-Aside，不引入进程内本地快照。
- 以下条目经盘点明确非跨请求热缓存或已独立治理，不纳入迁移：
  - `packages/kb/src/ingest/image-bridge.ts:195`：单次文档入库函数内局部去重 `Map`，随请求结束即 GC。
  - `packages/db/src/repositories/file-parse-cache.repo.ts` / `input-materializer.ts`：单文件按 `(fileId, bridgeStrategyVersion)` 内容寻址的 PG 主存 + Redis 固定 TTL 不可变结果，无进程内无界常驻。
  - 会话与鉴权上下文：由 939（P06）独立治理，遵循 `AUTH` 实时校验策略。

---

## 2. 数据敏感度分层策略矩阵（SSOT）

| 敏感度 (`CacheSensitivity`) | 典型场景 | 进程内容量上限 | 空闲/生存 TTL | 最大陈旧期 (`maxStaleMs`) | 版本源异常行为 | 回源失败 / 确认失败行为 |
|---|---|---:|---:|---:|---|---|
| `COMPLIANCE` | 合规词库编译快照 | 500 条（LRU） | 15 分钟 | 30 秒（可配置） | 宽限期内复用本地并告警；超期/冷启动强制回源 PG（写入 `degraded` 且仍受 30s 约束） | **Fail-closed**：抛 `COMPLIANCE_UNAVAILABLE` (503) |
| `PLATFORM_CONFIG` | 模型厂商/资产/路由策略快照 | 1 条（平台全局） | 5 秒（可配置） | 0（不沿用过期） | 带超时读版本失败后直查 PG 刷新；防晚到覆写 | 向上抛错（不静默返回旧凭证） |
| `DERIVED_MICRO_CACHE` | 能力自省微缓存 | 256 条（LRU） | 2 秒（可配置） | 0（到期即失效） | 跟随上层 `configCache` 版本指纹 | 向上抛错（不缓存异常） |
| `BILLING` | 平台目录 SKU / 计价规则 Redis 缓存 | 禁止进程内缓存（0） | Redis TTL 300 秒 | **0（硬红线）** | Redis 读超时/失败直接回源 PG | PG 读失败直接向上抛错；失效失败记 `error`/告警 |
| `AUTH` | 鉴权与权限上下文（保留声明，939 治理） | 禁止陈旧缓存（0） | 0 | **0（硬红线）** | 禁止降级放行 | 强制拒绝 |

---

## 3. 核心验收标准（AC）与反例映射

| AC | 业务/工程承诺 | 不可破坏不变量 | 必验反例与可观察结果 |
|---|---|---|---|
| **AC-01** | **公共敏感度契约与错误码 SSOT**：`@lingshu/shared` 定义 `CacheSensitivity`、`CacheLifecyclePolicy`、`DEFAULT_CACHE_POLICIES`、策略校验函数（禁止 `BILLING`/`AUTH` 配置 `maxStaleMs > 0`）及错误码 `COMPLIANCE_UNAVAILABLE`（HTTP 503，`retryable: true`）。 | `BILLING`/`AUTH` 任何路径构造 `maxStaleMs > 0` 必须同步拒绝（抛错）。 | 反例：尝试为 `BILLING` 或 `AUTH` 传入 `maxStaleMs: 1000` -> 构造期立即抛错拒绝。 |
| **AC-02** | **有界版本缓存引擎（`@lingshu/redis`）**：提供 `createManagedVersionedCache`，支持有界 LRU 淘汰、空闲 TTL、Redis 版本读超时控制、按 `(key, version)` 合并并发回源（单飞）、单调世代号防旧结果晚到覆写、`invalidateScope/clear`、及命中/未命中/淘汰/陈旧复用/强制回源/fail-closed 观测统计。 | `size <= maxEntries` 恒成立；旧世代或旧版本晚到回源结果绝不覆写已写入的新版本或 `clear()` 后的空槽。 | 反例：并发写入 `maxEntries + 50` 个租户键 -> 内存条数严格 `<= maxEntries`；旧版本慢加载晚于新版本完成 -> 缓存保留新版本。 |
| **AC-03** | **合规快照试点（D20 全闭环）**：`createVersionedSnapshotCache` 迁移至 `@lingshu/redis` 公共引擎，默认 `maxEntries=500`、`idleTtlMs=900_000`、`maxStaleMs=30_000`、`redisTimeoutMs=500`；保持现有公开方法签名向后兼容并透出 `getStats()` 观测快照。租户×行业×渠道键严格隔离，不得串用。 | 高基数下内存有界；Redis 异常在 `<= maxStaleMs` 内可短时降级；超过 `maxStaleMs` 或冷启动强制回源 PG；Redis 恢复后下次请求必收敛到真实版本 `pX:tY`。 | 反例：600 个租户×渠道组合压测后容量 `<= 500`；租户 A 改词不误伤租户 B；Redis 断连 0s 时命中宽限（复用旧快照），断连超过 `maxStaleMs` 后改词并请求 -> 强制回源 PG 命中新违禁词；Redis 恢复并递增版本 -> 快照版本号收敛为 `pX:tY`。 |
| **AC-04** | **合规 fail-closed 降级红线**：① Redis 异常且（超 `maxStaleMs` 或冷启动）同时 PG 回源失败；② Redis 健康且已知远端版本已变更，但 PG 回源失败。两种场景均必须抛出 `AppError(COMPLIANCE_UNAVAILABLE, 503, retryable: true)`，严禁静默放行或复用已知过期旧词库。 | 无法确认最新合规规则时绝不返回 `PASS`。 | 反例：Redis 断开超时且 PG 故障 -> `guardService.checkFields()` 抛 `COMPLIANCE_UNAVAILABLE`；Redis 版本从 `v1` 升至 `v2` 且 PG 故障 -> 不复用 `v1` 快照，直接抛 `COMPLIANCE_UNAVAILABLE`。 |
| **AC-05** | **合规版本写入失败防本机陈旧**：`bumpPlatformVersion()` / `bumpTenantVersion(tenantId)` 在 Redis `INCR` 失败时，先主动失效本进程对应本地缓存并记录结构化 `error` 日志，再向上抛出错误。 | 词库已写 PG 但 Redis 版本递增失败时，本实例不得继续命中旧词库。 | 反例：Redis `incr` 抛错 -> 本实例后续 `getSnapshot` 不会命中修改前的旧快照。 |
| **AC-06** | **模型配置缓存收口（`config-cache.ts`）**：`createModelConfigCache` 接入公共生命周期引擎或统一版本/世代号防覆写与 Redis 读超时保护（默认 500ms），修复 `invalidateAllInstances()` 期间在途旧回源晚到覆写回 `cached` 的竞态，并接入观测统计。 | `invalidateAllInstances()` 调用后，此前在途的旧加载结果绝不回写覆盖新状态；Redis 卡顿在超时阈值内降级直查 PG。 | 反例：慢 `loadFromDb` 进行中触发 `invalidateAllInstances()`，随后新加载完成，旧加载晚到 -> 缓存保留新快照而非旧快照。 |
| **AC-07** | **能力自省微缓存收口（`capability-introspector.ts`）**：将无界 `microCache = new Map()` 迁移为有界 TTL/LRU 缓存（默认 `maxEntries=256`、`ttlMs=2_000`），附带同键单飞去重，彻底消除配置升级或 Redis 抖动导致的内存泄漏。 | 反复变更 `snapshot.version` 1000 次后，微缓存条目数严格 `<= 256` 且过期条目可自动清理。 | 反例：连续 500 个不同版本号调用 `resolveEffectiveCapabilities` -> 内部缓存条目数严格 `<= 256`。 |
| **AC-08** | **目录与计价 Redis 缓存收口（`catalog-pricing.cache.ts`）**：接入 `BILLING` 敏感度策略声明（`maxStaleMs = 0`、零进程内缓存）、Redis 读写删统一超时保护（默认 500ms，防 Redis 挂起拖死计价/下单链路）及失效失败结构化告警/观测统计。 | Redis 挂起超时后 500ms 内回源 PG，绝不引入进程内陈旧计价兜底；失效失败产生结构化 `error` 日志与统计计数。 | 反例：Redis `get` 挂起永不返回 -> 500ms 内超时回源 PG 拿到最新真实价格；`del` 失败 -> 记录结构化告警且不阻断 PG 事务。 |
| **AC-09** | **可自动化静态门禁 `C3` 与真机零残留回归**：在 `scripts/constraints/governance.mjs` 新增门禁 `C3`（禁止业务/领域缓存文件绕过公共缓存契约新增无界 `Map` 缓存、禁止 `BILLING`/`AUTH` 配置正 `maxStaleMs`），补齐 `governance.test.mjs` 正反例单测；全套真机 PG + Redis 集成测试通过且测试数据零残留。 | `pnpm check:constraints` 0 违例；真机测试结束后 PG 与 Redis 无残留 Key/记录。 | 反例：测试文件模拟无界 `snapshots = new Map()` 或 `BILLING` `maxStaleMs: 5000` -> `C3` 精确检出报错。 |

---

## 4. 观测与运维要求

- 每次缓存实例暴露 `getStats(): CacheLifecycleStats`（含 `hits`、`misses`、`evictions`、`staleHits`、`forcedRefreshes`、`failClosedCount`、`invalidationFailures`、`currentSize`、`maxEntries`）。
- 关键状态切换（陈旧宽限复用、超期强制回源、fail-closed 拒绝、Redis 版本写入失败、缓存失效失败）均输出结构化日志，附带 `cacheName`、`sensitivity`、`tenantId`（如有）、`staleAgeMs`、`reason`，严禁输出词库明文或 API Key 明文。
