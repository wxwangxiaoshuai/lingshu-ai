# 技术方案评审报告：945 开放式执行插件生态（Phase 4A）

> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design/CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 需求基线：[spec/PRD.md](../spec/PRD.md)（v1 · 2026-12-17） · 代码基线：`main@9d79c5e`
> 初评日期：2026-12-17 · **复评日期：2026-12-17（第 2 轮复评）**

---

## 1. 总体结论

- **评审结论**：**通过**（初评 3 项 P0、4 项 P1 及 3 项 P2 建议已全部修订闭环，经逐项对照真实代码核验无新增阻断风险，可进入开发实施）
- **复评核心依据**：
  - **架构克制且完整**：保持零新建物理表、零 DDL 变更与零新增第三方 npm 依赖；复用 948 `SystemCapabilityPack` + 962 `createModelAsyncHandsAdapter` + 969 `ssrf-fetch`/`ToolBillingGatePort` + 977 `model_async_jobs` + 993 文件下载接口。
  - **全链路契约已对齐真实代码**：
    1. `ToolSpec.execute` 向后兼容可选第 4 参数 `execCtx?: ToolExecuteContext` 与 `turn-recovery-signals.ts:234-242` 二次挂起落盘已补齐（P0-1 闭环）；
    2. `session-format.ts` 的 `card/state_updated` 回放合并、`web_sources` 按 `surfaceId` 去重（同步更新 `workbench-sse-reducer.ts`）与 `agent-session-snapshot.service.ts` 的 `APPROVED` 窗口期回落已补齐（P0-2 闭环）；
    3. 全文 `hitlLevel` 字段名统一、`open_media` 显式配置 `recoveryPolicy: 'VERIFY_BEFORE_RETRY'` + `verifyHandler`、`beforeHitlGuard` 带原因合规拦截已补齐（P0-3 闭环）；
    4. 动态媒资余额预检（`resolveDynamicQuotaEstimate`）、`packages/db` 批量查询走 `uq_majob_tenant_idem` 唯一索引、取消接口 `sig.applied` 幂等守卫、以及 `LiquidActionHostAdapter.resolveMediaUrl` 宿主注入 + `LiquidSurfaceFrame.compact` 均已补齐（P1-1 ~ P1-4 闭环）；P2-1 ~ P2-3 一并收口。
- **本次审查范围与未覆盖项**：
  - 已对照真实代码核验：`packages/agent-runtime`（`tool-plane.ts`、`step-loop-tools.ts`、`turn-recovery-signals.ts`、`session-format.ts`、`system-capability-pack.ts`、`types.ts`、`model-async-hands.adapter.ts`）、`packages/model-runtime`（`types.ts`、`async-job-engine.ts`）、`packages/capability-hub`（`runtime-bridge.service.ts`）、`packages/db`（`schema/model-runtime.ts`、`agent-ledger.repo.ts`、`model-async-job.repository.ts`）、`packages/shared`（`a2ui-actions.ts`）、`packages/ui`（`liquid-action-button.tsx`、`a2ui-renderer.tsx`）、`apps/api`（`agent.service.ts`、`agent-session-snapshot.service.ts`、`merchant-agent.routes.ts`）、`apps/job-worker`（`agent-hands-completion.handler.ts`）、`apps/web-merchant`（`WorkbenchComposer.tsx`、`workbench-sse-reducer.ts`）。
  - 未核验项：方案代码为设计示意，尚未写入生产源码与运行态集成测试（将在实施阶段 `T8` 通过真机 PG + Redis 集成测试、`pnpm check:constraints` 与 `web-design-guidelines` 离线审计验收）。

---

## 2. 复评核销清单（保留初评记录与复核依据）

| 编号 | 级别 | 状态 | 初评问题摘要 | 复评核销依据（修订位置与代码对齐） |
|---|---|---|---|---|
| **P0-1** | **P0** | **已解决** | L2 审批恢复路径漏改 `turn-recovery-signals.ts`，且 `ToolSpec.execute` 缺少执行上下文透传 | `TECH_DESIGN.md`（D1/D2、§2.3.2、T2）与 `CODE_DESIGN.md §2.1/§3.2/§3.3` 已补齐：`ToolSpec.execute(ctx, args, signal, execCtx?)` 新增向后兼容第 4 参数 `ToolExecuteContext` 并由 `tool-plane.ts:304` 透传；`turn-recovery-signals.ts:234-242` 与 `step-loop-tools.ts:594` 共享异步挂起卡片落盘逻辑并已纳入 `T2` 变更清单。 |
| **P0-2** | **P0** | **已解决** | `projectDisplayMessages` 忽略 `card/state_updated` 且未按 `surfaceId` 去重，导致刷新僵尸卡与重复来源胶囊 | `TECH_DESIGN.md`（D1、§2.1.2、§2.3.2、T2/T5/T7）与 `CODE_DESIGN.md §2.3/§2.4/§5.1` 已补齐：`session-format.ts` 回放合并 `card/state_updated`（还原 `executionId`），`upsertSurfaceIntoMessages` 与 `workbench-sse-reducer.ts` 均按 `surfaceId` 原位去重 `web_sources`；快照水合补齐 `APPROVED`/`APPROVED_WITH_EDITS` 窗口期回落 `GENERATING` 且 `canDecide: false`。 |
| **P0-3** | **P0** | **已解决** | `open_media` 缺少 `recoveryPolicy` 触发启动崩溃，且 `defaultHitlLevel`/`complianceCheckInput` 与真实 `ToolSpec` 失配 | 全文已清零 `defaultHitlLevel` 并统一为 `hitlLevel`；`open_media` 3 工具显式声明 `recoveryPolicy: 'VERIFY_BEFORE_RETRY'` + `verifyHandler`（对齐 `tool-plane.ts:179-188`）；提示词合规校验移至 `beforeHitlGuard`（Step ④，早于 Step ⑥ HITL）并抛出带具体违规原因的 `AppError.validation`（`TECH_DESIGN.md §2.3.2/T4`、`CODE_DESIGN.md §3.3`）。 |
| **P1-1** | **P1** | **已解决** | D5 `open_media` 余额预检的动态 `meterKey` 与计价模式未闭环 | `TECH_DESIGN.md`（D5、§2.3.2、T2/T4）与 `CODE_DESIGN.md §2.1/§3.3` 新增 `ToolSpec.resolveDynamicQuotaEstimate`（`ToolPlane` Step ① 优先调用），通过 `modelRuntime` 只读路由估价 Port 实时解析当前主候选可用性与按参数计算的 `estimatedPoints`，与 L2 确认卡共用单一估价源。 |
| **P1-2** | **P1** | **已解决** | `packages/db` 缺失批量查询方法且 `T5` 变更清单遗漏 | `TECH_DESIGN.md`（§2.3.2、T5）与 `CODE_DESIGN.md §2.4` 已将 `agent-ledger.repo.ts`（`findByIds`）与 `model-async-job.repository.ts`（`findByBizRefs`）补入 `T5`；核实 `packages/db/src/schema/model-runtime.ts:327` 与 `model-async-hands.adapter.ts:87,109` 后明确以 `inArray(idempotencyKey, bizRefIds)` 命中既有唯一索引 `uq_majob_tenant_idem`，保持零 DDL 变更与零全表扫描。 |
| **P1-3** | **P1** | **已解决** | 取消媒资接口（`CODE_DESIGN.md §4`）存在幂等重入空指针与 `CANCELLING` 态处理缺口 | `TECH_DESIGN.md §2.1.3 #3` 与 `CODE_DESIGN.md §4` 已增加 `if (!sig.applied \|\| !sig.sessionId \|\| !sig.threadId \|\| !sig.turnId)` 守卫，`!sig.applied` 时查当前权威态幂等返回；并明确 `CANCELLING` 态即时收敛卡片与后续 `ModelAsyncJobDoneEvent` 的幂等收敛语义。 |
| **P1-4** | **P1** | **已解决** | `MediaGenerationCard` 渲染期获取 COS 签名 URL 路径未设计（U8 风险），且 `WebSourcesCard` 胶囊间距待确认 | `TECH_DESIGN.md`（D6、§2.3.4、T6/T7）与 `CODE_DESIGN.md §5.2` 已补齐：核实 `packages/ui/src/ai/liquid-action-button.tsx:24-42,159-255`，在 `LiquidActionHostAdapter` 扩展只读 `resolveMediaUrl?: (fileId: FileId) => Promise<string>`（由 `apps/web-merchant` 注入并带短 TTL 缓存，`packages/ui/src/ai/**` 零 `fetch`），并在 `LiquidSurfaceFrame` 新增 `compact?: boolean` 适配 `WebSourcesCard` 折叠胶囊态。 |
| **P2-1** | **P2** | **已采纳** | D4 单轮频控存在内存计数 + 重建双轨 | 已简化为直接以当前 Turn 的 `tool/result` 耐久事件流为单一事实源（`TECH_DESIGN.md` D4/§2.1.2、`CODE_DESIGN.md §3.2`）。 |
| **P2-2** | **P2** | **已采纳** | `BochaWebSearchAdapter` 缺少 URL 校验与脱敏约束 | 已在 `TECH_DESIGN.md §2.3.1/T3` 与 `CODE_DESIGN.md §3.2` 明确启动期 `new URL()` 协议校验及错误脱敏映射。 |
| **P2-3** | **P2** | **已采纳** | `minPlanCode` 常量分散在多处 | 已收口至 `packages/shared/src/open-execution.ts` 导出 `OPEN_WEB_MIN_PLAN` / `OPEN_MEDIA_MIN_PLAN`（`TECH_DESIGN.md §2.1.1/T1`、`CODE_DESIGN.md §1.1`）。 |

---

## 3. 项目 UI 门禁专项核查（lingshu-ui-ux & a2ui-patterns）

| 核查项 | 状态 | 说明 |
|---|---|---|
| 零紫色 / 三层 Token / 零原生表单控件 | **通过** | `WorkbenchComposer` 使用 `@lingshu/ui` `Button + Tooltip`、`WebSourcesCard`/`MediaGenerationCard` 封装于 `packages/ui/src/ai/`，生成中骨架采用科技蓝语义类。 |
| 工作台零抽屉（U7） | **通过** | 媒资放大预览采用居中大弹窗 `MediaPreviewModal`（`@lingshu/ui` `Modal size="xl"`），未使用 `Drawer`。 |
| 五类 A2UI 动作防漂移（SSOT & U8） | **通过** | 按钮动作全部收口在五类契约内；渲染期签名预览 URL 通过 `LiquidActionHostAdapter.resolveMediaUrl` 只读注入，确保 `packages/ui/src/ai/**` 零 `fetch`/零 `apiClient`；`LiquidSurfaceFrame.compact` 满足 `WebSourcesCard` 折叠胶囊比例。 |
| 外部链接安全与画廊登记（U5） | **通过** | `WebSourcesCard` 使用声明式 `<a>` + `isSafeExternalHttpUrl` 协议白名单（不用 `window.open`）；已规划登记 `apps/web-admin/src/gallery/registry.ts` 与 `AiTeamSection` 状态矩阵。 |
| `web-design-guidelines` 离线审计 | **通过** | `T8` 已明确纳入 `web-design-guidelines` 离线逐行审计与 P0/P1 清零。 |

---

## 4. 决策收敛与实施前置说明

- **复评结论**：全部 P0 / P1 / P2 事项均已核销，无剩余阻断项，建议**通过**并可进入编码实施（`T1 → T8`）。
- **实施期关注点（非阻断）**：
  - 实施 `T4` 时，核对 `packages/model-runtime` 内部路由估价函数与 `async-job-engine.ts:195-200` 保持同一 `estimatedUnits` 换算逻辑，避免两处重复公式；
  - 实施 `T8` 时，真机 PG + Redis 集成测试需在 `afterAll` 清理全部测试数据并主动失效相关 Redis 缓存 Key（铁律 #3）。

---

## 5. 业务测试缺口说明

- 本 Feature 尚未创建 `test/TEST_PLAN.md`（方案文末已标注）。
- 本次新增了**跨进程异步媒资回调唤醒**（`model_async_jobs → job-worker → signalTurn → agent-worker → SSE`）、**L2 确认 → 生成中 → 取消/已完成竞态**、**刷新回放权威水合**以及**工作台联网三态芯片与 946 无人值守隔离**，单靠单元/局部集成测试难以完整覆盖端到端业务路径。
- **建议动作**：方案复评已通过，建议在进入编码实现前或并行阶段按需调用 `my-create-test-plan` 补齐 `test/TEST_PLAN.md` 验收用例矩阵，或直接启动 `my-implement-code` 按 `T1 ~ T8` 顺序实现。
