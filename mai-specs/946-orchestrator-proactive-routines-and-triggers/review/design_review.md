# 技术方案评审报告（Feature 946）

> Feature：946（AI 总管家主动托管与定时事件驱动例行任务）  
> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design/TECH_DESIGN.html](../design/TECH_DESIGN.html)  
> 需求依据：[spec/PRD.md](../spec/PRD.md)（Round 2 复评就绪，Profile：`standard`）  
> 代码基线：`main@a8ce606`（迁移最新至 `0042`）  
> 评审轮次：Round 2 复评（2026-12-17）  

---

## 1. 总体结论（Round 2 复评）

**评审结论：通过（0 项 P0 阻断、0 项 P1 重要缺陷；1 项 P2 实施提示）**

**核心依据**：
1. Round 1 识别的 **3 项 P0、4 项 P1、3 项 P2 全部已在 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 中逐项闭环**，且与用户拍板的两项关键决策（P0-1 采用方案 A、P1-1 批准 `LOCAL_UI.op` 增加 `'draft_chat'` 并限定 `lingshu.business` 轨道）完全一致。
2. 对照真实代码基线二次核验：`packages/agent-runtime/src/core/`（`types.ts`、`system-capability-pack.ts`、`engine-prepare.ts`、`tool-plane.ts`）、`apps/agent-worker/src/turn-poller.ts`、`packages/core-domains/src/org/`（`team-member.store.ts`、`store.store.ts`）与 `apps/api/src/app.ts`、`packages/redis/src/lock.ts`、`packages/ui/src/ai/liquid-action-button.tsx` 的路径、类型签名、事务边界与并发槽位机制均已 100% 对齐，无跨 app 引用与运行期契约错位。
3. 方案保持了克制的 MVP 边界，完整覆盖 PRD `FR-01` ~ `FR-07`、`UI-01` ~ `UI-04`、`BR-01` ~ `BR-10` 与 `AC-01` ~ `AC-11`，**已达到可进入编码实施（`my-implement-code`）的标准**。

---

## 2. Round 1 历史发现复核台账（10 / 10 已闭环）

| ID | 原优先级 | 复核状态 | 修订落实证据 |
|---|---|---|---|
| **P0-1** | P0 阻断 | **已解决** | `ProactiveRoutineExecutor` 已下沉至 `packages/core-domains/src/agent-ops/`（`TECH_DESIGN.md` §1.1/§1.2/§2.3.2、T3、`CODE_DESIGN.md` §4），彻底消除跨 app 引用；用户拍板方案 A 完整落地：`BUSINESS_BRIEF` 走 SQL 聚合 + `modelRuntime` 单轮总结，`CUSTOM_ROUTINE` 经 Durable `agent_turns` 交 `apps/agent-worker`（`turn-poller.ts`）执行并在 Turn 终态同事务回调 `finalizeCustomRoutineTurnInTx`；`POST /test-run` 明确区分 `200 SYNC` 与 `202 ASYNC_DISPATCHED`（§2.1.3/§2.3.4）。 |
| **P0-2** | P0 阻断 | **已解决** | 全部路径与符号对齐真实基线：`core/types.ts`（`ExecuteAgentRunInput.unattendedReadOnlyMode` + `ToolSpec.isReadOnly` 显式白名单，缺省非只读）、`core/system-capability-pack.ts`（`prunePacksForContext` / `pruneForContext` 同步过滤防 `system_pack_load` 动态加载写包）、`core/engine-prepare.ts`（同步过滤 `availableTools` 与 `runToolSession`）、`core/tool-plane.ts`（`executeTool` Step 4 校验 `spec.isReadOnly === true && effectiveLevel === 'L1_AUTO' && spec.isWriteExternal !== true` 并返回 `failOutcome(..., 'TOOL_DENIED_BY_POLICY', ..., false)`）；明确无人值守严禁创建悬空 `hitl_approvals`（§2.3.3、`CODE_DESIGN.md` §3）。 |
| **P0-3** | P0 阻断 | **已解决** | 新增 `packages/core-domains/src/org/proactive-revocation.port.ts`，注入 `team-member.store.ts`（`updateSubAccount` / `disableSubAccount`）与 `store.store.ts`（`freezeStoreAtomic`）的既有 `withTenantTransaction` 内；并核实并收口 `apps/api/src/app.ts` 改用 `@lingshu/core-domains/org` Store 工厂，消除双份 Store 副本导致的网页入口遗漏（§1.3 D6、§2.3.2、T3/T6、`CODE_DESIGN.md` §5）。 |
| **P1-1** | P1 重要 | **已解决** | 用户已批准 `LOCAL_UI.op` 增加 `'draft_chat'`；已在 `TECH_DESIGN.md` §1.3 D5 / §2.1.3 / T1 / T7 与 `CODE_DESIGN.md` §1 明确 `LiquidActionProvider` 强校验 `catalogId === 'lingshu.business'` + `DraftChatPayloadSchema`（仅受控 `broadcastId` 引用摘要），并同步更新 `a2ui-patterns.md` §5.1。 |
| **P1-2** | P1 重要 | **已解决** | `CODE_DESIGN.md` §4 与 `TECH_DESIGN.md` §2.3.2/§2.3.4 已全部修正：① Redis 锁改为 `{ scope: 'tenant', tenantId, resource: ... }` + `ttlMs: 60_000` + `autoRenew: true`；② BullMQ `jobId` 彻底去除 `:`（`prtn_exec_${routineId}_${safeWindow}`）；③ Step 3A/3B 补齐完整 `try/catch` 统一落库 `FAILED`、递增 `consecutive_errors` 并达 3 次自动置 `PAUSED_ERROR`；④ 静默期顺延同步写 `SKIPPED_QUIET` 记录。 |
| **P1-3** | P1 重要 | **已解决** | 补齐租户级 `entitlements.cloudConcurrencyLimit` 并发槽保护：`CUSTOM_ROUTINE` 天然复用 `agent-worker` `turn-poller.ts` 并发槽（槽满 `requeueFenced`），`BUSINESS_BRIEF` 消费前抢并发槽、槽满延迟重入队且不标 `FAILED`/不递增 `consecutive_errors`（§2.3.4、R5、`CODE_DESIGN.md` §4）。 |
| **P1-4** | P1 重要 | **已解决** | 4 张新表所有字符串列统一改为 `text`（与仓库现有 Drizzle Schema 一致），落库前显式 `truncateText` 防溢出（§2.1.1、`CODE_DESIGN.md` §4）；`pause`/`resume` 遇软删除任务明确返回 `404 ROUTINE_NOT_FOUND`，前端 Toast 提示「该托管任务已删除」（§2.1.3/§2.3.2/§2.3.5）。 |
| **P2-1** | P2 建议 | **已解决** | `AiPreferenceModal.tsx` 明确仅做极薄第 4 Tab 挂载不堆叠状态；`WorkbenchSidebarPanel.tsx` / `ProactiveBroadcastView.tsx` 明确窄屏（`< 640px`）自动调用 `onCollapse` 收起侧栏并在顶栏保留返回入口（§2.3.5、T8）。 |
| **P2-2** | P2 建议 | **已解决** | `PROACTIVE_THRESHOLD_PROBE` 与 `PROACTIVE_MORNING_FLUSH` 明确按 `batchSize = 50` 租户/批分页，单租户独立 `try/catch` 隔离并打带 `tenantId`/`traceId` 结构化日志（§2.1.2/§2.3.4）。 |
| **P2-3** | P2 建议 | **已解决** | 明确 `sys_routine` 审批通过回调与 `card/state_updated` 载荷回传服务端落库的 `{ routineId, routineName, nextRunAtIso }`，由 `RoutineConfigConfirmCard` 原地格式化展示 `COPY-04`（§2.3.3/§2.3.5、T4）。 |

---

## 3. Round 2 新增实施提示（非阻断）

| ID | 优先级 | 类别 | 说明与建议 |
|---|---|---|---|
| **P2-4** | **P2 建议** | 会话列表降噪（方案 A 配套） | 方案 A 为 `CUSTOM_ROUTINE` 创建 `spawnSource: 'SCHEDULED_JOB'`、`visibilityScope: 'PRIVATE'` 的独立 `agent_session`。实施 T6 时，请核对 `packages/db/src/repositories/agent-session-visibility.ts` 与 `GET /agent/sessions` 列表查询，确认默认过滤掉 `spawnSource = 'SCHEDULED_JOB'` 的后台例行会话，避免污染用户左侧普通对话历史列表（保留在 `proactive_routine_runs.agent_run_id` 可追溯即可）。 |

---

## 4. UI 视觉与 A2UI 规范门禁核查（`lingshu-ui-ux`）

- **全部通过**：
  - 居中弹窗沿用 947 `<Modal size="lg" viewport="stable" scroll="pane">`，`AiPreferenceModal.tsx` 保持极薄挂载，全端零 `Drawer`、零弹窗叠弹窗；
  - `RoutineConfigConfirmCard` 与 `ProactiveBriefCard` 基于 `LiquidSurfaceFrame` + `LiquidActionButton` 封装，已登记 `apps/web-admin/src/gallery/registry.ts`（U5）并纳入 `pnpm check:constraints`（U1–U5/U7/U8）与 `web-design-guidelines` 离线逐行审计（T9）；
  - `LOCAL_UI: 'draft_chat'` 已获用户批准并在 `LiquidActionProvider` 强制限定 `catalogId === 'lingshu.business'`；
  - 窄屏（`< 640px`）侧栏收起与返回入口、单店全程隐藏门店元素、无裸 ID/无裸 Cron 均已明确。

---

## 5. 业务测试缺口回传（延续）

- 方案评审已通过，但针对 **AC-04（夜间暂存 + 注入时钟次日二次核验合并）**、**AC-06（Prompt 注入尝试触发 L1 写库工具与 L2/L3 工具均被白名单双层拦截）**、**AC-07（双实例并发扫表 + 网页/对话双入口店长降级与门店冻结同事务联动）** 仍建议在实施前或实施并行阶段由编排者调用 `my-create-test-plan` 补齐端到端业务验收用例清单。
