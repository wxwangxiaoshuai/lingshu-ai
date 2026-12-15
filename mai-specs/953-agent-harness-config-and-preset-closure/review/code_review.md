# Feature 953 代码评审报告（Code Review）

> Feature：`953`（Agent Runtime Harness 配置与数字员工能力编排闭环）  
> 有效需求真源：[PRD.md](../spec/PRD.md)（FR-01~FR-08、CHG-01、BR-01~BR-12、NFR-01~NFR-02、AC-01~AC-14）  
> 配套设计真源：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [design_review.md](design_review.md) · [TEST_PLAN.md](../test/TEST_PLAN.md)  
> 评审日期：2026-12-15  
> 比较基线：`HEAD = 288a41fc96b6fbb0db089718232e94b4faa397e3`（`main`）vs 当前工作区（unstaged + untracked，无 staged 变更）

---

## 1. 总体结论

**复评结论：有条件合并（原 P0-1、P1-1 ~ P1-4 及全部 9 项 `web-design-guidelines` 审计问题均已修复并关闭，V1 真机审批集成测试与 V3 前端核心状态机单测全部通过；无 P0/P1 阻断缺陷）**

### 复评关闭汇总（2026-12-15 复评）
- **原 P0-1（已关闭）**：新建 [`apps/web-admin/src/api/admin-test-sse.ts`](../../../apps/web-admin/src/api/admin-test-sse.ts) 采用 `fetch` + `credentials: 'include'` + `Last-Event-ID` 完整解析双轨命名 SSE 帧（预览轨 `text.delta` / `tool.progress` 与事实轨 `snapshot.reset` / `message.committed` / `a2ui.surface` / `turn.state`），[`AgentTestRunTab.tsx`](../../../apps/web-admin/src/pages/agents/detail/AgentTestRunTab.tsx) 已替换原 `EventSource.onmessage`，单测实证流式拼接、`StepRail` 与终态刷新全通。
- **原 P1-1（已关闭）**：`ChatRoutingProfileSummaryDto` 补充 `hasBoundModels` 并由 [`apps/api/src/app.ts`](../../../apps/api/src/app.ts) 真实计算填充；[`VersionOrchestrationTab.tsx`](../../../apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx) 下拉仅展示启用路由（当前为历史停用路由时降级回显），选中未绑定模型路由时展示温和提示 + 模型网关链接；[`PublishAndCanaryModals.tsx`](../../../apps/web-admin/src/pages/agents/detail/PublishAndCanaryModals.tsx) 的发布与灰度弹窗均已补充未绑定模型强警告。
- **原 P1-2（已关闭）**：补齐无版本空态「创建首版草稿」与历史/灰度版「基于此版新建草稿」入口；补齐 HITL 覆写表勾选批量改级、移除确认弹窗及 `HitlRuleBatchModal` 自定义动作键校验输入；补齐发布确认弹窗相对当前正式版的变更摘要（首次发布标明「首次上线正式版」）；Tab 3 版本对比已默认「正式版 vs 草稿」，排队策略本地化为中文，补齐连续失败/重复调用两项护栏行，并将协同白名单 `agentCode` 映射为数字员工中文名。
- **原 P1-3（已关闭）**：[`useDraftAutoSave.ts`](../../../apps/web-admin/src/pages/agents/detail/useDraftAutoSave.ts) 引入 `effectiveVersionRef` 同步追踪派生/保存后的最新草稿版本与修订号，[`AdminAgentDetailPage.tsx`](../../../apps/web-admin/src/pages/agents/detail/AdminAgentDetailPage.tsx) 引入 `autoDerivedVersionRef` 跳过自动派生切入时的表单重置并挂载 `beforeunload` 离开提醒；[`AdvancedGovernanceAccordion.tsx`](../../../apps/web-admin/src/pages/agents/detail/AdvancedGovernanceAccordion.tsx) 7 项数字护栏改为字符串输入态 + `HarnessRunPolicyInputSchema.safeParse` 字段级红框校验，越界时阻止静默改写与脏保存。
- **原 P1-4（已关闭）**：[`admin-agent-test.service.ts`](../../../apps/api/src/modules/agent/admin-agent-test.service.ts) `cancelTestTurn` 改为查询关联真实 `agent_runs.id`（移除 `turn.id` 强转）并同步取消挂起审批/推进 Turn 取消态；`getTestSessionMessages` 返回 `runMetrics`，前端 [`AgentTestRunTab.tsx`](../../../apps/web-admin/src/pages/agents/detail/AgentTestRunTab.tsx) 已接入 `@lingshu/ui` `StepRail` 与回复底部中文结束状态、步数、思考档位及耗时。
- **合并前建议条件**：本地 `git commit` 时仅纳入 Feature 953 文件（排除工作区未提交的品牌 Logo / 认证页 / 954 规格文件）；上线前按需执行 V2 真机浏览器端到端试跑走查。

---

## 2. 范围与证据

### 2.1 变更范围与工作区归属
- **Feature 953 范围文件**：
  - `packages/shared/src/{agent.ts,agent-preset.ts,hitl-override.ts,a2ui-catalog.ts,errors.ts,index.ts,agent-harness.test.ts,hitl-override.test.ts}`
  - `packages/db/{migrations/0028_agent_preset_closure.sql,src/schema/agent.ts,src/repositories/agent-preset.repo.ts,src/repositories/agent-session.repo.ts,src/repositories/agent-session-visibility.ts,src/repositories/hitl-approval.repo.ts,src/repositories/agent-preset.repo.integration.test.ts}`
  - `packages/agent-runtime/src/{ports/delegation-handoff.port.ts,ports/extension-ports.ts,core/tool-governance-registry.ts,core/engine.ts,core/engine-prepare.ts,core/collaboration-call.ts,core/harness-closure.test.ts,core/multi-agent-l5.test.ts,adapters/db-preset-resolver.ts,adapters/db-hitl-gate.ts,adapters/agent-handoff.service.ts}`
  - `apps/agent-worker/src/{adapters/pg-delegation-handoff.adapter.ts,worker-app.ts}`
  - `apps/api/src/{app.ts,modules/agent/agent-preset.service.ts,modules/agent/agent-preset-helpers.ts,modules/agent/admin-agent.routes.ts,modules/agent/admin-agent-test.service.ts,modules/agent/admin-agent-test.routes.ts,modules/agent/agent-hitl.service.ts}`、`apps/api/test/admin-agent-preset-closure.pg-redis.integration.test.ts`
  - `packages/ui/src/{text-line-diff.tsx,text-line-diff.test.tsx,ai/hitl-approval-card.tsx,ai/a2ui-business-cards.tsx,index.tsx}`
  - `apps/web-admin/src/{App.tsx,layout/AdminAppShell.tsx,api/capability-api.ts,gallery/registry.ts,gallery/sections/DataSection.tsx,pages/agents/AdminDigitalEmployeesPage.tsx,pages/agents/detail/*}`（已删旧抽屉 `AgentPresetFormDrawer.tsx`、`AgentVersionsDrawer.tsx`）
- **工作区混杂的非 953 改动（提醒隔离）**：工作区同时存在品牌 Logo/认证页（`packages/ui/src/brand-logo.*`、`packages/ui/src/auth/*`、`apps/web-*/public/*`、`MerchantAppShell.tsx`、`tokens.css`）、`mai-specs/954-*`、`docs/system-review-2026-12-14.md` 等未提交变更。后续 953 修复提交时须严格剔除这些非 953 文件。

### 2.2 已执行检查与命令结果

| 检查项 | 执行命令（工作目录：仓库根） | 退出码 | 结果与观察 |
|---|---|---|---|
| 全仓工程与 UI 约束门禁（复评） | `pnpm check:constraints` | `0` | **通过**：L3/T1/T2/U1–U5/U7–U8 全绿，UI 规范校验通过 |
| Web-Admin 全量单测（含 V3 新增） | `pnpm --filter @lingshu/web-admin test` | `0` | **全部通过**：22/22 测试文件、70/70 用例全绿（其中 `admin-agent-detail.test.tsx` 8/8 全绿） |
| API 953 真机集成测试（含 V1 真实 HITL 与 P1-4 取消） | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/admin-agent-preset-closure.pg-redis.integration.test.ts` | `0` | **通过**：1/1 全流程通过（真实 `createAgentHitlService` `platformTestMode` 审批通过且零渐进授权写入、`cancelTestTurn` 命中真实 `agent_runs.id`，`afterAll` 零残留清理） |
| 商家端审批回归真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/merchant-workbench-approvals.pg-redis.integration.test.ts` | `0` | **通过**：5/5 通过 |
| TypeScript 类型检查（复评） | `pnpm --filter @lingshu/shared build && pnpm --filter @lingshu/shared --filter @lingshu/api --filter @lingshu/web-admin typecheck` | `0` | **通过**：0 错误 |

### 2.3 验收标准（AC-01 ~ AC-14）核对矩阵

| AC | 核心要求 | 当前状态 | 关键缺口 / 依据 |
|---|---|---|---|
| AC-01 | 11 项 Harness 强校验与运行态生效 | **已满足** | 后端强校验、Runtime 生效与前端 7 项数字输入越界红框校验均已闭环 |
| AC-02 | 8 类工具、外部连接器开关与 4 步协同白名单 | **已满足** | `engine.ts`、`collaboration-call.ts`、`pg-delegation-handoff.adapter.ts`、`agent-handoff.service.ts` 与 `harness-closure.test.ts` 已覆盖 |
| AC-03 | HITL 3 级通配覆写与试跑原位审批 | **已满足** | 双轨命名 SSE 客户端已修复（P0-1 关闭），V1 真机 PG+Redis 集成测试已装配真实 `createAgentHitlService` 验证无副作用审批 |
| AC-04 | 中文 `CHAT` 路由筛选与发布就绪门禁 | **已满足** | 下拉过滤停用路由、`hasBoundModels` 透传、表单温和提示与发布/灰度强警告均已实现（P1-1 关闭） |
| AC-05 | 独立详情页、草稿改删、灰度锁定与只读态 | **已满足** | 详情页路由、侧栏高亮、只读审计员、API 锁定/不可变约束均已实现并验证 |
| AC-06 | 平台真实对话试跑、租户隔离与试跑时效 | **已满足** | 双轨命名 SSE、`StepRail`、中文结束状态/步数/档位/耗时及真实 `runId` 取消均已闭环（P0-1/P1-4 关闭） |
| AC-07 | 结构化版本对比与发布确认摘要 | **已满足** | 默认正式版 vs 草稿、中文排队策略、员工中文名、补齐 2 项护栏行及发布确认变更摘要已落地（P1-2 关闭） |
| AC-08 | UI 规范与可访问性离线审计 | **已满足** | `pnpm check:constraints` 全绿，`web-design-guidelines` 9 项离线审计问题全部清零 |
| AC-09 | 变更保护、保存失败与空态 | **已满足** | 飞行期自动派生不丢字、`beforeunload` 离开提醒与无版本空态创建首版草稿均已落地并经单测覆盖（P1-2/P1-3 关闭） |
| AC-10 | 灰度生效范围、0% 白名单与关闭归档 | **已满足** | 仓储与服务层真机集成测试覆盖先发后灰度、锁定、关闭归档与可选克隆 |
| AC-11 | 试跑可信度、旧会话只读与跨操作者隔离 | **已满足** | 旧会话 409、旧审批 CANCELLED、跨操作者 403、真实 `decideApproval` 与运行指标展示均已验证 |
| AC-12 | 基础档案编辑弹窗与权限 | **基本满足** | 居中 `Modal`、形象选择器、名称/编码/领域/简介计数、未保存关闭确认与占位符规范已满足 |
| AC-13 | 批量配置审批规则与逐级验证 | **已满足** | 跨组搜索保留勾选、组内全选、范围通配、自定义动作键、已有规则批量改级与确认移除均已实现并单测覆盖（P1-2 关闭） |
| AC-14 | 全平台单草稿与静默自动保存 | **已满足** | DB 唯一索引 + 幂等键 + 乐观锁真机验证 + 前端自动派生飞行期防丢字单测全绿（P1-3 关闭） |

---

## 3. 关键发现

### P0-1（阻断）：管理端对话试跑 SSE 监听与服务端双轨帧契约不匹配，流式输出与实时审批卡完全失效

- **位置**：`apps/web-admin/src/pages/agents/detail/AgentTestRunTab.tsx:108-128`（对比服务端 `apps/api/src/modules/agent/agent-sse.gateway.ts:38`、`apps/api/src/modules/agent/admin-agent-test.routes.ts:149-159`）
- **归因**：本次新增 | **证据状态**：已确认缺陷（静态调用链确证） | **是否阻断**：**是（P0）**
- **触发条件**：管理员在 Tab 2「对话试跑」发送任意消息，服务端通过 `streamSessionDualTrack` 下发 `SseEvent.formatCommitted(seq, event, data)` / 预览轨帧。
- **问题机制**：
  1. 服务端下发的是标准命名 SSE 事件（`event: text/delta`、`event: turn/state`、`event: turn/done`、`event: a2ui/surface`、`event: snapshot.reset` 等），且 `data:` 行直接为该事件的 payload JSON。
  2. `AgentTestRunTab.tsx:112-123` 仅绑定了 `es.onmessage`（按浏览器 EventSource 规范，`onmessage` **仅接收无 `event:` 行的默认 `message` 事件**，对所有命名事件静默丢弃），且代码错误地尝试读取 `parsed.type` 和 `parsed.payload?.delta`。
- **影响**：试跑发消息后，前端永远收不到流式增量文本、HITL 审批卡弹出事件或轮次结束信号，页面持续停留在“发送中/空白”状态，必须手动刷新才能看到结果，直接破坏 FR-06、AC-03、AC-06、NFR-02。
- **最小修复**：
  - 改为对双轨 SSE 真实事件名分别调用 `es.addEventListener(...)`（至少监听 `text/delta`、`turn/state`、`turn/done`、`a2ui/surface`、`snapshot.reset`、`step/update`），并直接按各事件真实 `data` 结构解析（或直接复用 `apps/web-merchant` 既有双轨 SSE 客户端解析器）。
  - 同时核对管理端鉴权方式：若管理端使用 Bearer Token（而非仅 Cookie），`new EventSource()` 无法附带 `Authorization` Header，需改为带鉴权头的 `fetch` 流式读取（与 `web-merchant` 保持一致）。
- **复验方式**：新增 `AgentTestRunTab` 单元测试模拟命名 SSE 帧（`text/delta`、`a2ui/surface`、`turn/done`）验证流式拼接与审批卡刷新，并在本地启动 `api` + `agent-worker` + `web-admin` 实测一轮真实对话试跑。

---

### P1-1（阻断）：模型路由「未绑定可用模型」状态缺失、下拉未过滤已停用策略（违背 FR-03 / FR-08 / AC-04）

- **位置**：
  - `packages/shared/src/agent-preset.ts:216-222`
  - `apps/api/src/app.ts:1318-1338`
  - `apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx:335-358`
  - `apps/web-admin/src/pages/agents/detail/PublishAndCanaryModals.tsx:201-250`
- **归因**：本次新增 | **证据状态**：已确认缺陷 | **是否阻断**：**是（P1，AC-04 显式验收项）**
- **问题机制**：
  1. `ChatRoutingProfileSummaryDto` 与 `modelRoutingQueryPort.listChatProfiles()` 未暴露路由是否已绑定可用模型（如 `hasBoundModels: boolean` / `boundModelCount: number`）。
  2. `VersionOrchestrationTab.tsx:340-346` 将 `chatProfiles` 全量放入下拉选项，未过滤 `status !== 'ACTIVE'` 的已停用路由（FR-03 要求下拉仅展示启用的 `CHAT` 策略，仅当当前版本已绑定历史停用路由时做降级回显）。
  3. 表单内与 `PublishConfirmDialog` / `CanaryConfigModal` 均缺失「所选启用路由未绑定可用模型」时的温和提示（COPY-07 + 前往模型网关）与发布/灰度确认弹窗内强警告。
- **最小修复**：
  1. 在 `ChatRoutingProfileSummaryDto` 新增 `readonly hasBoundModels?: boolean`（并在 `app.ts` 通过 `gatewayService.listProfiles()` 中的绑定模型/端点信息真实填充）。
  2. 下拉选项仅保留 `status === 'ACTIVE'` 项（若当前选中值已停用，单独追加一条 disabled 或带「已停用」标注的当前值项）。
  3. 选中 `status === 'ACTIVE' && hasBoundModels === false` 时，在 Tab 1 表单展示 COPY-07 温和提示 + `/model-gateway` 链接，在发布/灰度弹窗展示强警告 `InlineCallout`（不阻断确认）。
- **复验方式**：补充 API 集成测试与前端单测覆盖「启用已绑定 / 启用未绑定 / 已停用」三种路由态。

---

### P1-2（阻断）：详情页工作台缺失 4 项 PRD 明确验收的交互与展示契约（FR-04 / FR-05 / FR-07 / FR-08 / AC-07 / AC-09 / AC-13）

- **位置**：
  - `apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx:161,242-272`
  - `apps/web-admin/src/pages/agents/detail/AdvancedGovernanceAccordion.tsx:340-398` & `HitlRuleBatchModal.tsx`
  - `apps/web-admin/src/pages/agents/detail/PublishAndCanaryModals.tsx:264-267`
  - `apps/web-admin/src/pages/agents/detail/AgentVersionCompareTab.tsx:41-44,60-63,188-193`
- **归因**：本次新增 | **证据状态**：已确认缺陷 | **是否阻断**：**是（P1，多项 AC 未覆盖）**
- **具体缺口**：
  1. **无版本空态与历史/灰度版新建草稿入口缺失（AC-09 / AC-14 / COPY-01）**：删除唯一草稿后 `versions.length === 0`，`VersionOrchestrationTab.tsx:161` 直接渲染 `null` 无空态引导与「创建首版草稿」入口；查看历史版或灰度版且无草稿时，缺少「基于此版新建草稿」按钮。
  2. **HITL 覆写表缺失勾选批量改级、确认移除与自定义动作键输入（FR-04 / AC-13）**：`AdvancedGovernanceAccordion.tsx:387-391` 点击删除图标直接移除规则无确认弹窗；不支持勾选多条已有规则批量改级；`HitlRuleBatchModal.tsx` 未提供手动输入合法自定义 `actionType` 的输入框。
  3. **发布确认弹窗缺失相对当前正式版的变更摘要（FR-08 / AC-07）**：`PublishAndCanaryModals.tsx:264-267` 仅展示目标版本静态计数，未对比 `preset.publishedVersion` 展示变更摘要（首次发布应标明「首次上线正式版」）。
  4. **Tab 3 版本对比契约偏差（FR-07 / AC-07 / NFR-01）**：
     - `AgentVersionCompareTab.tsx:60-63` 默认未优先选中「当前正式版 vs 最新草稿」；
     - `AgentVersionCompareTab.tsx:188-193` 排队策略直接展示裸枚举 `lp.sessionQueuePolicy`，且漏对比 `consecutiveToolFailureLimit` 与 `repeatToolCallThreshold` 两项护栏；
     - `AgentVersionCompareTab.tsx:41-44` 协同白名单直接展示裸 `agentCode`，未映射为数字员工中文名称。
- **最小修复**：补齐上述 4 处 UI 与纯函数逻辑（复用现有 `createPresetVersion` 接口与 `allPresets` 名称映射）。
- **复验方式**：补充前端组件单测覆盖无版本空态、批量改级/确认移除、默认对比选版与中文枚举/名称映射。

---

### P1-3（重要）：正式版自动派生草稿存在覆盖飞行期输入竞态，且护栏数字输入缺少越界校验与错误定位（AC-01 / AC-09 / AC-14）

- **位置**：
  - `apps/web-admin/src/pages/agents/detail/AdminAgentDetailPage.tsx:115-136`
  - `apps/web-admin/src/pages/agents/detail/useDraftAutoSave.ts:83-143`
  - `apps/web-admin/src/pages/agents/detail/AdvancedGovernanceAccordion.tsx:135-241`
- **归因**：本次新增 | **证据状态**：已确认缺陷 | **是否阻断**：**是（P1，并发编辑丢字风险）**
- **问题机制**：
  1. **飞行期丢字竞态**：无草稿状态下用户修改正式版，首次触发 `POST /versions` 派生草稿。在请求未返回期间用户继续打字，`form` 已更新为新文本；请求返回后 `onVersionSaved(created, true)` 执行 `setSelectedVersionNum(saved.version)`，进而触发 `AdminAgentDetailPage.tsx:115-119` 的 `useEffect([selectedVersion?.id, selectedVersion?.version])` 调用 `setForm(versionToFormState(selectedVersion))`，**将用户飞行期间刚输入的内容覆盖回旧快照**。
  2. **护栏数字输入体验与校验缺口**：`AdvancedGovernanceAccordion.tsx:144` 等处用 `Number(e.target.value) || 1` 在输入瞬间强制吞掉非法值，导致清空重输困难，且不触发 PRD §5 / AC-01 要求的字段级红框越界提示。
- **最小修复**：
  1. 在 `AdminAgentDetailPage.tsx` 记录「由当前表单自动派生切入的版本号 ref」，自动派生切版本时不重置本地 `form`（保留最新用户输入并让 `drainQueue` 紧接着把最新差异 `PATCH` 到新草稿）。
  2. 护栏数字输入使用本地字符串态或允许越界态触发 `HarnessRunPolicyInputSchema.safeParse`，越界时字段级红框标错并阻止自动保存，而非静默改写为 `1`。
- **复验方式**：为 `useDraftAutoSave` 补充单元测试验证“派生请求飞行期间继续输入不丢字”与“越界值拦截不发脏请求”。

---

### P1-4（重要）：平台试跑取消轮次强转 `turn.id` 为 `runId`，且前端试跑消息缺运行指标与步骤轨（FR-06 / AC-06）

- **位置**：
  - `apps/api/src/modules/agent/admin-agent-test.service.ts:387-393`
  - `apps/web-admin/src/pages/agents/detail/AgentTestRunTab.tsx:328-354`
- **归因**：本次新增 | **证据状态**：静态确认（`cancelTestTurn` 类型强转 + 前端缺字段渲染） | **是否阻断**：建议一并修复
- **问题机制**：
  1. `admin-agent-test.service.ts:391` 将 `turn.id`（`turn_*`）强转为 `AgentRunId` 传入 `coordinator.requestCancel({ runId })`，而 Worker 运行时 `isCancelled` 按真实 `agent_runs.id`（`run_*`）检查取消标记，可能导致 Redis 取消信号未命中活跃 Run。
  2. `AgentTestRunTab.tsx:328-354` 仅渲染了消息正文与 A2UI 卡片，未按 PRD FR-06(5) / AC-06 展示步骤轨（`StepRail`）及每轮回复底部的中文结束状态（正常完成/达步数上限/达积分上限/已停止）、步数、命中路由档位与耗时。
- **最小修复**：
  1. `cancelTestTurn` 查出该 Turn 关联的最新活跃 `agent_runs.id`（或对齐商家端取消轮次实现）再传给 `coordinator.requestCancel`。
  2. 在 `AgentTestRunTab.tsx` 复用 `@lingshu/ui` 的 `StepRail` 与回复底部指标条展示真实结束态与运行指标。
- **复验方式**：集成测试验证运行中试跑调用 `cancelTestTurn` 后 Worker 实际中止；前端单测验证结束状态与指标渲染。

---

## 4. 待验证事项（复评状态更新）

| 编号 | 证据 / 测试缺口 | 建议验证动作 | 完成条件 | 当前状态 |
|---|---|---|---|---|
| **V1** | 平台试跑原位 HITL 审批真实 Service 集成验证 | 已在 `admin-agent-preset-closure.pg-redis.integration.test.ts` 装配真实 `createAgentHitlService`，端到端验证 `decideTestApproval` → `decideApproval(..., { platformTestMode: true })` 不报 403、不写渐进授权记忆，且验证 `cancelTestTurn` 命中真实 `agent_runs.id` | 真实 PG + Redis 集成测试通过且清理零残留 | **已完成（通过）** |
| **V2** | 浏览器端到端试跑与并发走查（TC-01 ~ TC-14） | 启动本地 `api` + `agent-worker` + `web-admin`，按 [TEST_PLAN.md](../test/TEST_PLAN.md) 执行人工浏览器端到端走查 | 端到端业务验收通过，本地共享 PG/Redis 测试数据零残留 | 待执行（建议上线前人工走查） |
| **V3** | 前端核心状态机单测 | 已在 `apps/web-admin/src/pages/agents/detail/admin-agent-detail.test.tsx` 补齐 `useDraftAutoSave`（飞行期派生不丢字/IME/409）、`HitlRuleBatchModal`（跨组搜索保留/组内全选/自定义键）、`AgentTestRunTab`（双轨命名 SSE/`StepRail`/中文运行指标）与 `AgentVersionCompareTab`（默认正式版 vs 草稿/中文排队策略/员工中文名）单测 | 新增单测全部通过 | **已完成（8/8 通过）** |
| **V4** | `packages/db/src/rls.integration.test.ts` 与存量测试环境复核 | 传入 `TEST_RLS_DATABASE_URL` 复跑 `packages/db` RLS 测试；存量 `apps/web-merchant/src/pages/agents/agents-workspace.test.tsx:157` 的 `TS2820` 由对应模块独立修复 | 非 953 阻断项 | 非阻断 |

---

## 5. 双 UI Skill 离线逐行审计报告（`lingshu-ui-ux` + `web-design-guidelines` · 复评）

- **`lingshu-ui-ux` 门禁复核**：`pnpm check:constraints`（U1–U5 / U7–U8）全绿，零紫色、零十六进制硬编码、零原生表单控件，`TextLineDiff` 已登记画廊 `registry.ts`。
- **`web-design-guidelines` 离线逐行复审（`file:line`）**：

```text
## packages/ui/src/text-line-diff.tsx
✓ pass

## packages/ui/src/ai/hitl-approval-card.tsx
✓ pass

## apps/web-admin/src/pages/agents/detail/AgentVersionCompareTab.tsx
✓ pass (agentCode mapped to localized agent name; sessionQueuePolicy localized to Chinese labels)

## apps/web-admin/src/pages/agents/detail/AdvancedGovernanceAccordion.tsx
✓ pass (destructive rule removal gated by AlertDialog tone="danger")

## apps/web-admin/src/pages/agents/detail/AgentTestRunTab.tsx
✓ pass (destructive session delete gated by AlertDialog tone="danger")

## apps/web-admin/src/pages/agents/detail/AdminAgentDetailPage.tsx
✓ pass (beforeunload warning registered when unsaved changes / saving / error / conflict)

## apps/web-admin/src/pages/agents/detail/AgentProfileModal.tsx
✓ pass (all placeholders end with `…`)

## apps/web-admin/src/pages/agents/detail/PublishAndCanaryModals.tsx
✓ pass (all placeholders end with `…`)

## apps/web-admin/src/pages/agents/detail/VersionOrchestrationTab.tsx
✓ pass (all placeholders end with `…`)
```

---

## 6. 其他建议（非阻断）

1. **P2-1（文件体量拆瘦）**：`apps/api/src/modules/agent/agent-preset.service.ts`（774 行）、`admin-agent-test.service.ts`（465 行）、`VersionOrchestrationTab.tsx`（540 行）、`AgentTestRunTab.tsx`（450 行）、`AdvancedGovernanceAccordion.tsx`（419 行）超过工程宪章单文件 ≤ 300 行建议，建议在修复 P0/P1 时顺手拆分静态子块与表单分组。
2. **P2-2（提交范围隔离）**：修复复评通过准备本地 `git commit` 时，务必仅 `git add` Feature 953 清单内文件，切勿把工作区中未提交的品牌 Logo / 认证页 / Feature 954 规格文件混入本次提交。
