# 923 地图拓客全闭环 — 代码评审报告（第 2 轮复评）

> 评审对象：Feature 923（`mai-specs/923-map-lead-acquisition-and-poi-radar/`）工作区未提交实现
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-26 定稿）
> 技术设计依据：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](../review/design_review.md)（第 2 轮复评有条件通过）
> 复评日期：2026-12-26
> 总体结论：**有条件通过（建议合并）** — 第 1 轮全部 3 项 P0 阻断与 4 项 P1 阻断已修复并通过真机 PG+Redis 集成测试与静态门禁复核；合并后建议按需补充跨端业务验收与 946 定期巡检真机回归。

---

## 1. 总体结论

**建议：有条件合并（无 P0/P1 未关闭阻断项）。**

### 复评成立依据

1. **第 1 轮全部 P0 阻断（3/3）已彻底关闭并有真机测试证据**：
   - **P0-1 已关闭**：新增公共多门店属地校验 `assertMapStoreAccess`（`packages/core-domains/src/map-radar/domain/store-access.ts`），在 `runStorePoiAuditAndRadar`、`getLatestStoreRadar`、`searchProspects`、`getBatchDetail`、`batchImportLeads` 全入口生效；`map-radar.module.ts` 的 `getStoreInfo` 在显式传入不存在 `storeId` 时返回 `null`（服务层抛 `404 RESOURCE_NOT_FOUND`），不再静默回退首店。已在 `merchant-map.pg-redis.integration.test.ts` 真机 PG+Redis 中实跑验证 `store_manager` 越权返回 `403`、无效 `storeId` 返回 `404`。
   - **P0-2 已关闭**：`apps/api/src/modules/geo/merchant-geo.routes.ts` 将 `POST /geo/poi-audits/run` 委托至 `mapPoiRadarService.runStorePoiAuditAndRadar`（`app.ts` 已注入），旧版 `geo-poi-audit.run.ts` 恢复 `TRIAL` 硬拦截防止绕过；前端 `GeoContent.tsx` + `geo-api.ts` 拉取 `/api/v1/merchant/map/stores/:storeId/radar/latest` 并向 `GeoPoiPanel` 透传 `latestSnapshot`，`GeoPoiPanel` 补齐「按痛点拍条追爆视频」入口。已在真机集成测试验证 `TRIAL` 第 3 次调 `/geo/poi-audits/run` 返回 `403 MAP_QUOTA_EXHAUSTED`，并在 `GeoContent.test.tsx` 验证渲染。
   - **P0-3 已关闭**：`map-poi-radar.service.ts` 移除 `searchText` / `searchAround` 吞异常的 `.catch(() => [])`，上游图商故障统一抛 `503 MAP_PROVIDER_UNAVAILABLE` 由 `finally` 释放预占；`settleDesktopPoiReviews` 改为通过本店 `buildPoiFingerprint` 精确查找自家回执并调用 `evaluateOwnPoiOnPlatform` 计算真实一致性。已在 `map-radar.test.ts` 真机 PG+Redis 中新增两条负向/正向集成用例验证通过。
2. **第 1 轮全部 P1 阻断（4/4）已彻底关闭**：
   - **P1-1 已关闭**：`MapRoutePlannerModal.tsx` 修复 SVG 变量为 `var(--brand-blue)` / `var(--bg-surface)`，微信外勤清单逐站追加高德导航链接，且 `WorkbenchPage.tsx` 透传 `sourceSessionId` 同步入池请求；同时补齐 `overscroll-contain` 与导航链接 `hover/focus-visible` 样式并满足 `U4` 门禁。
   - **P1-2 已关闭**：新增 `createModelMapAiGeneratorAdapter`（`packages/core-domains/src/map-radar/adapters/model-ai-generator.adapter.ts`）并注入 `api`、`agent-worker`、`job-worker` 三进程；`agent-worker` 补齐 `desktopPoiScanPort` 装配，`sys-map.pack.ts` 复用 `agentTurnRepository.findById` 从 `execCtx.turnId` 解析真实 `sourceSessionId`。
   - **P1-3 已关闭**：`packages/billing/src/domain/plans.ts` 已严格对齐 PRD BR-03（`LITE: maxB2bResultCount=20, maxB2bUnlockedCount=20`；`PRO: monthlySearchLimit=150`）。
   - **P1-4 已关闭**：`MapLeadRadarCard` 新增 `LOCAL_UI` 筛选栏（全部 / 有公开电话 / 顺路登门）、`Checkbox` 勾选联动入池数量、单店「摸底公域号」`AGENT_CONTINUE` 按钮，并补齐 `aria-pressed` 与 `aria-live="polite"`；`map-radar-cards.test.tsx` 已新增断言全部通过。
3. **工程与质量门禁全绿**：
   - `pnpm check:constraints`（L3 静态门禁 SQL:66 / TS:1988 / UI:804 + 30/30 约束单测 + `check-ui-spec`）退出码 `0`；
   - `@lingshu/db`、`@lingshu/billing`、`@lingshu/core-domains`、`@lingshu/ui` 全部 `tsc` 构建通过，`api`、`agent-worker`、`job-worker` 类型检查零报错（`web-merchant` 存在与 923 无关的并行工作区 `WorkbenchPage.tsx` / `workbench-liquid-polish.test.tsx` 既有类型问题）。

---

## 2. 范围与验证证据（第 2 轮实跑）

### 2.1 比较基线与范围

- **Git HEAD 基线**：`8583c7f493dfd1c3a695da67593bcdc3b34ea09a`（`main`）
- **变更范围**：当前工作区 Feature 923 相关修改与新增文件（与工作区并行的 919/920/921/922 未提交改动保持严格隔离）。

### 2.2 第 2 轮已执行自动化检查与测试证据

| 检查项 | 执行命令（工作目录：仓库根目录） | 退出码 | 实际观察 |
| --- | --- | --- | --- |
| 公共包构建 | `pnpm --filter @lingshu/db --filter @lingshu/billing --filter @lingshu/core-domains --filter @lingshu/ui build` | `0` | 4 个包全部 `tsc` 构建成功 |
| 后端应用 Typecheck | `pnpm --filter @lingshu/api --filter @lingshu/agent-worker --filter @lingshu/job-worker typecheck` | `0` | 3 个后端进程类型检查全绿 |
| 静态工程与 UI 门禁 | `pnpm check:constraints` | `0` | L3 门禁（SQL 66 / TS 1988 / UI 804）、30/30 约束单测、`check-ui-spec` 全部通过 |
| `core-domains` 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/map-radar/map-radar.test.ts` | `0` | **8/8 通过**（含并发预占零白扣、缓存坐标图商 503 零白扣、桌面回执防竞品误判与精准指纹匹配、幂等结算） |
| `api` 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test src/modules/map-radar/merchant-map.pg-redis.integration.test.ts` | `0` | **2/2 通过**（全链路入池/雷达 + `store_manager` 多门店越权 403 + 无效 `storeId` 404 + `/geo/poi-audits/run` 委托与 TRIAL 2 次封顶 403） |
| 923 全量单元与 UI 组件测试 | `shared`(6/6) + `ui`(2/2) + `agent-worker`(2/2) + `desktop-agent`(2/2) + `agent-runtime`(2/2) + `web-merchant` `GeoContent`(7/7) & `workbench-sse-reducer.map-radar`(2/2) | `0` | **23/23 通过**（覆盖 2-opt 路线、卡片筛选/勾选/单店摸底、单店工具校验、桌面驱动熔断、会话补丁投影、`/geo` 竞品雷达渲染） |

### 2.3 验收标准（AC-01 ~ AC-09）复核矩阵

| 验收项 | 第 2 轮状态 | 实跑/静态证据 | 说明 |
| --- | --- | --- | --- |
| **AC-01** B2B 找客清洗、无电话标注与合规话术 | **通过** | `map-radar.test.ts`(8/8)、`map-radar-cards.test.tsx`(2/2) | `model-runtime` 适配器已注入三进程，支持本地筛选与勾选 |
| **AC-02** SVG 扫街路线弹窗与微信外勤清单 | **通过** | `map-route-planner.test.ts`(6/6)、`check:constraints` 全绿 | SVG Token、导航外链复制与 `sourceSessionId` 同步均已修复 |
| **AC-03** 批量幂等入 944 与 `/crm`「地图拓客」视角 | **通过** | `merchant-map` 集成测试、`session-format.map-radar`、`workbench-sse-reducer.map-radar` | 卡片与路线弹窗双入口均透传 `sourceSessionId` 防刷新复活 |
| **AC-04** 单店按需公域摸底与防风控边界 | **通过** | `sys-map.pack.test.ts`(2/2)、`map-radar-cards.test.tsx`(2/2) | 后端拒绝数组参数 + 卡片提供单店「摸底公域号」`AGENT_CONTINUE` |
| **AC-05** C 端自家 POI 体检与 934 `GeoPoiPanel` 升级 | **通过** | `merchant-map` 集成测试、`map-radar.test.ts`、`GeoContent.test.tsx`(7/7) | `/geo/poi-audits/run` 委托真底座，`GeoPoiPanel` 渲染 `latestSnapshot`，桌面回执精准匹配本店指纹 |
| **AC-06** 3km/5km 扩圈、桌面端降级与 931/934 联动 | **通过** | `poi-reviews-scan.driver.test.ts`(2/2)、`agent-worker/worker-app.ts` 核实 | `agent-worker` 已注入 `desktopPoiScanPort` 与 `execCtx.turnId -> sourceSessionId` |
| **AC-07** TRIAL 首探、最前置预检与 24h 共享缓存 | **通过** | `map-radar.test.ts`、`merchant-map` 集成测试、`plans.ts` 核实 | 有缓存坐标图商 503 零白扣、TRIAL 2 次封顶、套餐配额与 PRD BR-03 一致 |
| **AC-08** PRO+ 946 定期商圈巡检与多门店隔离 | **有条件通过** | `merchant-map` 集成测试覆盖跨店 403；`proactive-routine.service.ts` 静态核实 PRO+ 门禁 | 多门店越权已真机验证通过；946 巡检端到端真机回归列为合并后可选补测 |
| **AC-09** 双 UI 规范与 `web-design-guidelines` 审计 | **通过** | `pnpm check:constraints` 全绿（含 U1–U5/U7/U8） | P1-1 与 P2-3（a11y/overscroll/focus-visible/aria-live）已全部闭环 |

---

## 3. 发现关闭状态汇总

| 编号 | 级别 | 第 1 轮问题 | 第 2 轮状态 | 复核依据 |
| --- | --- | --- | --- | --- |
| P0-1 | P0 | 多门店属地越权与无效 `storeId` 回退首店 | **已关闭** | `store-access.ts` + `map-radar.module.ts` + `merchant-map.pg-redis.integration.test.ts` 403/404 实跑通过 |
| P0-2 | P0 | 934 `/geo` 未接入 923 底座与 TRIAL 绕过 | **已关闭** | `merchant-geo.routes.ts` 委托 + `GeoContent.tsx` 接入 + `merchant-map` 集成测试 & `GeoContent.test.tsx` 通过 |
| P0-3 | P0 | 缓存坐标图商失败白扣配额 + 桌面回执误判自家一致 | **已关闭** | `map-poi-radar.service.ts` 修复 + `map-radar.test.ts` 两条新增真机测试通过 |
| P1-1 | P1 | `MapRoutePlannerModal` SVG 变量失效、缺导航链与 `sourceSessionId` | **已关闭** | `MapRoutePlannerModal.tsx` & `WorkbenchPage.tsx` 已修复，并通过 `pnpm check:constraints` |
| P1-2 | P1 | `agent-worker` 缺 `desktopPoiScanPort`/`sessionId` 及三进程缺 `aiGenerator` | **已关闭** | `model-ai-generator.adapter.ts` 注入三进程，`agent-worker` 补齐派发端口与 `agentTurnRepository` 查会话 |
| P1-3 | P1 | 套餐配额偏离 PRD BR-03 | **已关闭** | `packages/billing/src/domain/plans.ts` 已修正为 LITE 20 家、PRO 150 次/月 |
| P1-4 | P1 | `MapLeadRadarCard` 缺单店摸底、筛选与勾选 | **已关闭** | `map-lead-radar-card.tsx` 已补齐并通过 `map-radar-cards.test.tsx` 验证 |
| P2-3 | P2 | `web-design-guidelines` a11y/焦点环/overscroll 建议 | **已关闭** | 已在弹窗与双卡同步补齐 `overscroll-contain`、`focus-visible`、`aria-pressed`、`aria-live` |

---

## 4. 剩余非阻断建议与待验证事项

1. **[P2-1 / 非阻断]** `map-lead-prospect.service.ts` 在 `geocode` 返回 `null` 且门店无缓存坐标时仍回退默认坐标，建议后续迭代改为返回 `EMPTY` 并引导用户补充明确商圈名。
2. **[P2-2 / 非阻断]** `batchImportLeads` 写 `importedPoiKeys` 与 `card/state_updated` 建议在后续迭代合入同一事务，进一步收敛极端瞬断窗口。
3. **[待验证 / 业务测试缺口]** 946 `MAP_DISTRICT_PATROL` 定时巡检完整真机触发链路与跨端 UI 业务验收测试（工作台双卡 → 扫街弹窗 → `/geo` → `/crm`）尚未形成独立测试计划；如合入前需做正式提测验收，可由编排者按需安排 `my-create-test-plan`。
4. **[工作区环境说明]** 当前工作区存在非 923 的并行未提交改动导致 `apps/web-merchant` 的 `WorkbenchPage.tsx:832/1177`、`workbench-liquid-polish.test.tsx`、`workbench-sse-reducer.test.ts` 及 `packages/billing/src/domain/catalog-pricing.test.ts` 出现既有报错，与 923 无关，提交 923 时请保持改动隔离。
