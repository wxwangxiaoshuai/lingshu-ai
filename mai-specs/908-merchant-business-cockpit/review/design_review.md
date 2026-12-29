# 908 液态经营驾驶舱 技术方案评审报告

> Feature：908 | 被评审文档：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md)（同步审阅版：[TECH_DESIGN.html](../design/TECH_DESIGN.html)） | 有效需求来源：[PRD.md](../spec/PRD.md)（v2026-12-28 深度核验版） | 代码核验基线：`main@2b175670` | 初评日期：2026-12-29 | **复评日期：2026-12-29**

[返回需求简报](../BRIEF.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看代码设计附录](../design/CODE_DESIGN.md) · [查看 HTML 审阅版](../design/TECH_DESIGN.html)

## 1. 总体结论与依据

- **复评结论**：**通过**（初评全部 **2 项 P0**、**4 项 P1**、**2 项 P2** 及 **2 项待核验事项**已全部修复并对照真实代码核验闭合，无新增 P0/P1 阻断，可按任务分解依次进入实施：先执行 T0 UI 精修门禁与 T1/T2/T3 后端并行开发）
- **核心肯定（保持现状，不加戏）**：
  - **MVP 边界克制**：仅新增 1 张表 `dashboard_pinned_views`（无物理外键、FORCE RLS、中文 `COMMENT`），100% 复用现有业务表只读聚合与 946 主动托管底座，无多余数仓/ETL 建设。
  - **安全、计费与并发设计到位**：运营专员财务字段服务端物理脱敏、问数最前置只读积分预检（`chat.estimateHold` + 实时直读 `credit_accounts`）+ `ModelRuntimeClient.chat.invoke` 内置 6 层管线统一结算（防双重扣费）、6 工具白名单禁自由 SQL、Pin 个人隔离与 `pg_advisory_xact_lock` 防并发超限均贴合业务真实风险。
  - **UI 门禁与 Token 边界清晰**：设立 Task 0 UI 设计师美学精修门禁并明确 `tokens.css`（唯一色值字面量真源）与 `cockpit-stage.css`（仅引用 `var(--...)`）分工，符合 `U1-hex` 与 `lingshu-ui-ux` 要求。

## 2. 历史发现清单与复评核验结果

| 编号 | 优先级 | 问题摘要 | 初评证据（方案 vs 真实代码） | 复评状态与核验依据 |
| --- | --- | --- | --- | --- |
| **F-01** | **P0** | 单源 4 阶漏斗 SQL 引用不存在的 `LeadStatus` 枚举值 | 初评使用 `status IN ('FOLLOWING', 'APPOINTED', 'WON')`；真实代码 [packages/shared/src/lead.ts:26](../../../packages/shared/src/lead.ts#L26) 为 `['NEW', 'CONTACTING', 'QUALIFIED', 'WON', 'LOST', 'INVALID']` | **已关闭**：`TECH_DESIGN.md §2.3.2`、`CODE_DESIGN.md §2.1` 与 `TECH_DESIGN.html` 均已修正为 `(${leads.intentLevel} = 'A' OR ${leads.status} IN ('QUALIFIED', 'WON'))`，与线索中心口径完全对齐 |
| **F-02** | **P0** | 问数引擎对 `ModelGateway`、`CreditService`、Branded ID 及错误码的契约假设与真实代码不符 | 初评调用不存在的 `precheckAvailable` / `generateStructuredJson` / `settleModelUsage` / `generateBrandedId` / `BLOCK_CREDIT_INSUFFICIENT`，存在编译失败与双重扣费风险 | **已关闭**：`TECH_DESIGN.md §1.2/§2.1.2/§2.1.3/§2.3.3/§5` 与 `CODE_DESIGN.md §1.1/§3.1/§3.2` 已全面对齐真实运行态契约：① 最前置预检采用 `modelRuntime.chat.estimateHold` + 直读 `credit_accounts`，冻结抛 `CREDIT_ACCOUNT_FROZEN`（403）、不足抛 `BILLING_INSUFFICIENT_CREDITS`（402，`details.action: 'TOPUP_CREDITS'`）；② 改用 `modelRuntime.chat.invoke(ctx, { target: { mode: 'profile', profileKey: 'chat.fast' }, outputSchema: AskIntentPlanSchema, idempotencyKey })` 由内置 6 层管线统一 Hold/Commit 结算，删除外层手写 `settleModelUsage`；③ 登记 `IdFactory.dashboardPin()` 与 `DASHBOARD_PIN_LIMIT_REACHED` 至 `ids.ts` / `errors.ts` |
| **F-03** | **P1** | 多处存量表列名与 946 既有路由路径偏差 | ① `wecom_sessions.status` 真实列名为 `host_state`；② 946 试跑路由为 `/test-run` 而非 `/run-now`；③ 接口前缀未统一 `/api/v1/merchant/...` | **已关闭**：已全面修正 `wecom_sessions.host_state = 'HUMAN_TAKEOVER'`、`/api/v1/merchant/agent/routines/:routineId/test-run` 及全部 `/api/v1/merchant/dashboard/...` 路由前缀；复核二级 Schema 时同步修正了 `geo_syndicate_contents.publish_status = 'PUBLISHED'`（原误写 `status`）与合规拦截源表（改查 `viral_drafts.compliance_status = 'BLOCKED'` 及 `geo_syndicate_contents.compliance_state = 'BLOCKED'`，移除误用的 `compliance_rewrite_candidates`） |
| **F-04** | **P1** | `packages/ui/src/cockpit-stage.css` 若含硬编码色值/渐变将触发 `U1-hex` 门禁 | 真实门禁 [ui-rules.mjs:85](../../../scripts/constraints/ui-rules.mjs#L85) 仅放行 `packages/ui/src/tokens.css` 中的色值字面量 | **已关闭**：`TECH_DESIGN.md §1.3 (D-01)/§2.3.1/§5 (T4)`、`CODE_DESIGN.md §4.1` 与 `TECH_DESIGN.html` 均已明确：新增颜色/微光/渐变/阴影字面量 Token 一律落入 `packages/ui/src/tokens.css`，`cockpit-stage.css` 仅引用 `var(--...)` 语义变量 |
| **F-05** | **P1** | `leads` 周期过滤按 `created_at` 未命中既有复合索引 | [0044_lead_pool_and_handoff_bus.sql:126-148](../../../packages/db/migrations/0044_lead_pool_and_handoff_bus.sql#L126-L148) 复合索引基于 `first_touch_at DESC` | **已关闭**：`TECH_DESIGN.md §1.3 (D-02)/§2.3.2/§3 (R-01)`、`CODE_DESIGN.md §2.1` 与 `TECH_DESIGN.html` 均已改为按 `first_touch_at`（`leads.firstTouchAt`）过滤，零新增索引即可直接命中既有复合索引 |
| **F-06** | **P1** | 问数载荷与 `LiquidSurfaceFrame` / Pin 放大弹窗明细表的 DTO 契约未定义 | 初评仅写 `payload` / `chartPayload` 与未定义的 `formatDeterministicSummary` | **已关闭**：`CODE_DESIGN.md §1.1` 已定义判别联合 `DashboardToolPayloadSchema` / `DashboardToolPayloadDto`（覆盖 `TREND`/`DISTRIBUTION`/`DONUT`/`TABLE`/`KPI` 及可选 `detailColumns` + `detailRows`），`CODE_DESIGN.md §3.1` 已补齐 `formatDeterministicSummary` 纯函数契约，`TECH_DESIGN.md §2.3.3` 明确采用「后端强类型载荷 → 前端 `LiquidSurfaceFrame` 包裹 `@lingshu/ui` 图表渲染」，不让 LLM 拼装 A2UI 树 |
| **F-07** | **P2** | `CODE_DESIGN.md` 存在标识符笔误与 Redis Key 未走 SSOT | `raw.scrm承接Kpi` 与缓存 Key 未登记至 `RedisKeys` | **已关闭**：已修正为 `raw.scrmAcceptedKpi`，并在 `TECH_DESIGN.md §2.1.2/§2.1.3/§5 (T1)` 与 `CODE_DESIGN.md §1.1` 登记 `RedisKeys.dashboardSnapshot(...)` 至 `packages/shared/src/tenant.ts` |
| **F-08** | **P2** | `BRIEF.md` 涉及子系统包含 `apps/agent-worker`，但本方案实际不涉及 | 全部变更均在 `packages/*`、`apps/api`、`apps/web-merchant` 与 `apps/web-admin` | **已关闭**：已在 `TECH_DESIGN.md §1.1` 明确说明本次不涉及 `apps/agent-worker`（`BRIEF.md` 后续同步裁剪） |

## 3. 待验证事项复核结果

1. **946 主动托管写接口对 `store_operator` 的服务端拦截（已核验闭合）**：
   - **代码证据**：[proactive-routine.service.ts:476](../../../packages/core-domains/src/agent-ops/proactive-routine.service.ts#L476) 与 [proactive-routine.policy.ts:116-123](../../../packages/core-domains/src/agent-ops/proactive-routine.policy.ts#L116-L123) 的 `canManageRoutine(ctx, existing)` 已在领域服务层强制执行权限裁决：`store_operator` 无法修改、启停、删除或试跑任何 `TENANT` 或 `STORE` 级早报/预警规则（仅允许操作自己创建的 `USER` 个人任务），无需在 T2 重复补拦截。已记录于 `TECH_DESIGN.md §2.1.3`。
2. **二级聚合表 Drizzle Schema 逐表核验（已核验闭合）**：
   - 已核验 `desktop_devices`（`device_name`、`status`、`paused`、`last_seen_at`）、`desktop_slots`（`health`）、`hitl_approvals`（`status`）、`viral_publish_items`（`status`）、`viral_render_jobs`（`status`）、`viral_drafts`（`compliance_status`）、`viral_metrics_snapshots`、`geo_probe_results`（`status`、`brand_mentioned`）、`geo_syndicate_contents`（`publish_status`、`compliance_state`）、`wecom_connections`（`status`）、`wecom_sessions`（`host_state`）、`credit_accounts`（`status`、`total_remaining_points`、`held_points`）及 `credit_ledger`（`entry_type`、`source_domain`、`store_id`），发现的 2 处列名/源表偏差已并入 `F-03` 同步修正。

## 4. 演进与后续测试规划建议

- **维持克制（保持现状）**：日聚合汇总表继续延后（触发条件：单租户月线索 > 50 万或首屏聚合 P95 > 600ms）。
- **业务测试规划建议（回传编排者，不阻断实施）**：
  - 908 包含 5 种经营/角色态切换（多店老板、单店、救火态、冷启动、运营脱敏）与跨模块深链（`/crm?overdueOnly=true`、`/scrm?tab=config|live`、`/workbench` `prefillPrompt`），建议在进入编码/提测前结合 `my-create-test-plan` 补齐端到端业务验收用例。
