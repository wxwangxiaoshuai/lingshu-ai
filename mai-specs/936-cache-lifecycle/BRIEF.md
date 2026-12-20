# 936: P08 缓存生命周期管理

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 2026-12-20 |
| 涉及子系统 | packages/shared、packages/redis、packages/compliance、packages/model-runtime、packages/core-domains、apps/api、apps/agent-worker、scripts/constraints |

## 一句话描述

定义按数据敏感度分层的缓存生命周期公共契约与有界版本缓存引擎（容量、版本、最大陈旧期、回源、防晚到覆写与降级边界），并一次性收尾全仓 4 处热缓存技术债（合规快照 D20、模型配置缓存、能力自省微缓存、目录计价 Redis 缓存）及自动化静态门禁 `C3`。

## 背景

1. **D20 合规快照**：`packages/compliance/src/cache/versioned-snapshot.ts` 按租户×行业×渠道常驻无界 `Map`，Redis 失联后无限期复用旧词库且单飞未按版本区分、存在旧结果晚到覆写新版本竞态。
2. **全仓缓存债务一并收尾**：按用户确认，本需求将原计划第三阶段迁移清单中的 3 处存量缓存一并收口：
   - `packages/model-runtime/src/infra/config-cache.ts`（无超时保护、`invalidateAllInstances()` 与在途加载竞态覆写）；
   - `packages/model-runtime/src/core/capability-introspector.ts`（`microCache` 无容量上限且按 `version:profileKey` 持续泄漏内存）；
   - `packages/core-domains/src/catalog-pricing/catalog-pricing.cache.ts`（`BILLING` 敏感度 Redis 缓存无超时保护、无统一策略声明与失效失败结构化观测）。
3. **风险定级**：因范围扩大涵盖 `BILLING` 计费目录缓存与核心模型路由配置缓存，按 SDD 风险评审契约由 L3 升级为 **L4**（方案评审与代码评审各需 3 位独立评审者）。

## 关键决策

- **公共抽象落点（方案 A）**：敏感度策略契约、默认预设与错误码（`COMPLIANCE_UNAVAILABLE` 503）放 `@lingshu/shared`；有界版本缓存引擎（`createManagedVersionedCache`）与 Redis 超时/缓存观测工具放 `@lingshu/redis`。
- **合规默认边界**：`maxStaleMs = 30_000`（30s）、`maxEntries = 500`、`idleTtlMs = 15 * 60_000`（15 分钟）；支持构造参数覆写。
- **合规 fail-closed 边界**：Redis 异常超最大陈旧期或冷启动时强制回源 PG，若回源失败抛 `COMPLIANCE_UNAVAILABLE`（503，`retryable: true`）；Redis 健康且已知远端版本已变更但 PG 回源失败时，直接 fail-closed 不复用已知过期词库。
- **计费/鉴权硬边界**：`BILLING` 与 `AUTH` 策略强制 `maxStaleMs = 0`，严禁进程内陈旧降级，目录计价保持纯 Redis Cache-Aside + 操作超时保护 + 失效失败结构化告警。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)
- [素材索引](context/_INDEX.md)
- [产品需求规格 PRD](prd/PRD.md)
