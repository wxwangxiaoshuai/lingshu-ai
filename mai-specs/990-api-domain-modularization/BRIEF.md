# 990: API 业务域模块化重构与语义统一

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/api,apps/web-admin,apps/web-merchant,packages/db |

## 一句话描述

消除按端建域的 admin 模块与占位 billing 模块，沉淀 tenant/auth/store/team/kyb/platform-overview 清晰业务域边界、单向 Port 依赖与物理分端路由，并统一 /api/v1/admin/auth 与 /api/v1/merchant/kyb/verification-check 接口语义。

## 背景

当前 apps/api 存在 modules/admin 按端建域、admin-ops 混装计价与概览、modules/billing 仅存占位路由、auth 职责过载、tenant 域缺位且 tenant.repository 跨模块直查 creditBuckets、store/team/auth 单文件超长且跨模块直查表等问题，需对照 01-architecture.md 与 order/credit 标杆模式完成模块化重构与全仓前后端对齐。

## 关键决策

- **不设立 `common/` 业务域**：严守 `01-architecture.md` 边界规范，跨模块技术设施下沉 `apps/api/src/infra/`，跨领域驾驶舱概览独立为 `modules/platform-overview/`。
- **消除 `modules/admin/` 与 `modules/billing/`**：按真实业务域重组为 `tenant`、`auth`、`store`、`team`、`kyb`、`platform-overview`；`apps/api/src/modules/billing/` 及内存版 `rate-cards` 接口一并下线，管理端 `/billing` 回归 `ComingSoonState` 占位，保留 `packages/billing/` 共享领域内核。
- **语义与入口统一（零历史兼容）**：所有认证与会话强踢统一归属 `/api/v1/admin/auth/*`；实名准入检查从 `reach/access-check` 收敛至 `GET /api/v1/merchant/kyb/verification-check`；全系统区分信任域入口（`merchant`/`admin`/`public`）与业务域实体（`tenant`）。
- **单向依赖与单文件瘦身**：`tenant` 经 `CreditQueryPort` 聚合积分余额（消除 `tenant.repository.ts` 对 `creditBuckets` 直查）；`plugins/auth-guard.ts` 仅依赖 `SessionStorePort` 与窄接口 `AuthIdentityPort`；各模块拆分 `domain/`、`*.store.ts`、`*.in-memory.store.ts` 与端路由，单文件控制在 ≤ 300 行。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求源）](spec/PRD.md)
- [技术方案（standard Profile，已评审通过）](design/TECH_DESIGN.md)
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
- [技术方案评审报告（复核通过）](review/design_review.md)
- [业务测试计划](test/TEST_PLAN.md)
- [代码评审报告（全仓验证通过）](review/code_review.md)
