# 971 技术方案评审报告（Design Review）

> Feature：`971-agent-hitl-presets-skills-and-replay` | 评审对象：[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) & [TECH_DESIGN.html](../design/TECH_DESIGN.html) | 对齐基线：972 最新加固方案 [HARDENING_PLAN.md](../../972-agent-runtime-core-and-sse/design/HARDENING_PLAN.md) 与当前工作区 `@lingshu/agent-runtime` 实装代码（`HEAD @ 52de146` + 工作区 H-01~H-15 加固） | 评审轮次：**第 5 轮复评（2026-12-10）**

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md)

---

## 1. 总体结论

- **第 5 轮复评结论**：**通过（Approved）**
- **核心依据**：
  - 971 已完成面向 972 独立多租户 `@lingshu/agent-runtime`（四层架构 + `AgentHarnessPlugin` + H-01~H-15 加固）的全面修订，同步更新了 `PRD.md`、`TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html`。
  - 逐条对照 972 真实代码（`extension-ports.ts`、`core/types.ts`、`core/tool-plane.ts`、`core/step-loop-tools.ts`、`core/run-scope.ts`、`core/engine.ts`、`core/engine-prepare.ts`、`core/engine-helpers.ts`、`core/session-format.ts`、`coordination/lua-scripts.ts`、`apps/agent-worker/src/run-scheduler.ts`、`apps/api/src/modules/agent/agent-session.service.ts`）复核后，第 4 轮新增的 **DR-10 ~ DR-12（P0）**、**DR-13 ~ DR-14（P1）** 与 **DR-15（P2）** 已全部闭环关闭，且无新增阻断项或过时路径残留，方案已具备进入 `my-implement-code` 实施的条件。
- **历史轮次留档**：
  - 第 1 轮（2026-12-09）：**需要修改**（DR-01 ~ DR-09）；
  - 第 2 轮（2026-12-09）：DR-01 ~ DR-09 全部关闭；
  - 第 3 轮（2026-12-10）：架构解耦（底层资产纯净化 + 985 套餐正向关联 + 可选 `icon` + 记忆混合模型）整体复评 **通过**；
  - 第 4 轮（2026-12-10）：基于 972 独立多租户 Runtime 最新加固代码查缺补漏，新增 DR-10 ~ DR-15（**需要修改**）；
  - **第 5 轮（2026-12-10）**：核验 DR-10 ~ DR-15 全部闭环关闭且与 972 实装代码 100% 对齐，结论更新为 **通过（Approved）**。

---

## 2. 本次审查范围与核验基线

- **重点核查链路**：972 四层 `packages/agent-runtime` 内核契约与 971 设计对齐、`ToolPlane` 前置 RBAC 与 HITL 挂起/闭合/持久化、`PresetResolverPort` 与 972 H-09/H-12 兼容性、`RunScope` / `run-scheduler.ts` 对 `ADMIN_KILLED` 与 `HITL_SUSPENDED` 队列行为、`AgentHarnessPlugin` 接入与 300 行约束、Resume 与 H-01 Compaction / H-13 COS 清理的交互边界。
- **已核验 972 最新真实代码**：
  - `packages/agent-runtime/src/ports/extension-ports.ts`
  - `packages/agent-runtime/src/core/types.ts`、`plugin.ts`、`run-scope.ts`、`engine.ts`、`engine-prepare.ts`、`engine-helpers.ts`、`step-loop.ts`、`step-loop-tools.ts`、`tool-plane.ts`、`session-format.ts`
  - `packages/agent-runtime/src/coordination/lua-scripts.ts`
  - `packages/agent-runtime/src/adapters/executor-facade.ts`
  - `apps/agent-worker/src/worker-app.ts`、`run-scheduler.ts`
  - `apps/api/src/modules/agent/agent-session.service.ts`

---

## 3. 第 4 轮发现与第 5 轮复核关闭总览（基于 972 最新加固基线）

| 编号 | 级别 | 状态 | 问题摘要 | 第 5 轮复核依据 |
|---|---|---|---|---|
| **DR-10** | **P0** | **已关闭** | `HitlGatePort` / `ToolPlane` 前置 RBAC / `step-loop-tools.ts` 并发多工具未闭合 & 审批卡未持久化 | 已对齐 972 `HitlBeforeToolDecision`（门禁内落库+构建 A2UI 卡）；`core/tool-plane.ts` 调整为 `dryRun -> Zod -> 非可代批 RBAC -> 合规 -> hitlGate -> ALLOW 后可代批补 RBAC`；`core/step-loop-tools.ts` L1 优先+剩余补写 `DEFERRED_BY_HITL`+写 `plugin:lingshu/hitl-suspended` 并在 `projectDisplayMessages` 还原（`TECH_DESIGN.md` D1/D2/§2.3.1、`CODE_DESIGN.md` §2.1/§2.2） |
| **DR-11** | **P0** | **已关闭** | `PresetResolverPort` 版本类型冲突（`string` vs `number`）、`engine.ts` 未传 `pinnedVersion`、未对齐 `agent-session.service.ts` 且官方 Seed 漏 `read_attachment` | 统一 `presetVersion` 与 `opts.pinnedVersion` 为 `number`（默认实现返 `1`），补齐 `boundSkillCodes`/`hitlActionOverrides` 与 `SkillCatalogPort` 签名；`engine.ts` 透传 `{ pinnedVersion: input.presetVersion }`；T5 明确改造 `agent-session.service.ts` 与 `packages/shared/src/agent.ts` `AgentSessionDto`；T2 11 员官方 Seed 显式包含 `'read_attachment'` 与 `'skill_load'`（`TECH_DESIGN.md` D7/§2.3.2/T1/T2/T5、`CODE_DESIGN.md` §1.1/§3.1） |
| **DR-12** | **P0** | **已关闭** | `ADMIN_KILLED` 在 `RunScope` / `engine-helpers.ts` / `run-scheduler.ts` 存在 5 处断层，且 `run-scheduler.ts` 对 `HITL_SUSPENDED` 设 `skipDequeue=true` | 5 处断层全闭环（`core/types.ts`、`core/run-scope.ts`、`RunCoordinationPort.getCancelReason`、`core/engine-helpers.ts` 标废积分+`AGENT_ADMIN_KILLED`、`run-scheduler.ts` `onPubSubMessage`）；`run-scheduler.ts` `skipDequeue` 已移除 `HITL_SUSPENDED` 仅保留 `USER_ABORTED \| ADMIN_KILLED`（`TECH_DESIGN.md` D1/D4/§2.3.5/T4、`CODE_DESIGN.md` §2.4/§4.2） |
| **DR-13** | **P1** | **已关闭** | 971 全文沿用旧 `packages/dsh-plugins` 路径，未利用 `AgentHarnessPlugin`，且未按 `core/` 零业务耦合与 ≤ 300 行拆文件 | 全文及 HTML 审阅版旧路径清零（grep 核验无残留）；熔断经 `adapters/circuit-breaker.plugin.ts`（`AgentHarnessPlugin` `beforeRun`+`beforeStep`）零侵入接入；明确拆出 `core/hitl-types.ts`、`core/resume-handler.ts`、`coordination/circuit-breaker.ts`、`adapters/fork-sandbox.ts`、`adapters/session-replay.ts` 严控 ≤ 300 行（`TECH_DESIGN.md` §1.1/§2.3/T3、`CODE_DESIGN.md` §2~§4） |
| **DR-14** | **P1** | **已关闭** | Resume 与 H-01 `engine-prepare.ts` / `session-format.ts` 投影断层、Fork 沙箱未显式隔离 H-13 COS 旧检查点清理 | `core/engine-prepare.ts` + `core/resume-handler.ts` 走独立 Resume 分支不写空 `user/message`；`session-format.ts` `eventToChatMessage` 投影 `plugin:lingshu/hitl-resumed`；`adapters/fork-sandbox.ts` 强制注入只读 `ArchiveStorePort`（`saveSessionCheckpoint` 纯 no-op）彻底隔离 H-13；`run-scheduler.ts` `COALESCE_NEXT` 写入 `presetVersion`/`resumedFromApprovalId`、回填 `resume_run_id` 并明确 H-12 积分预检处理（`TECH_DESIGN.md` D5/§2.3.1/§2.3.5、`CODE_DESIGN.md` §2.2/§2.4/§4.1） |
| **DR-15** | **P2** | **已关闭** | `PRD.md` 残留 DSH 旧术语、详情页待批卡片查询口径与 `AgentSseStreamHub` 端到端断言待明确 | `PRD.md` 旧术语已刷新为 `@lingshu/agent-runtime`、`SkillCatalogPort` + `skill_load` 与 `core/context.ts`；`TECH_DESIGN.md` §2.1.3 明确详情页并行查询口径保持 H-08 单一职责；T6 补齐 6 项回归断言含 H-11 `AgentSseStreamHub` 实时帧验证 |

---

## 4. 第 4 轮逐项详细分析与可执行修正

### DR-10（P0）：`HitlGatePort` / `ToolPlane` / `step-loop-tools.ts` 契约与实现 4 处冲突

- **证据与触发路径**：
  1. **门禁契约互斥**：972 [extension-ports.ts#L59-L83](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/ports/extension-ports.ts#L59-L83) 已固化 `HitlGatePort.evaluateBeforeTool(HitlEvaluateInput)` 直接返回 `{ decision: 'SUSPEND_HITL'; approvalId: string; a2uiCard?: A2UIV1Message; summary?: string }`（在门禁内落库并返回卡片）；而 971 [CODE_DESIGN.md#L242-L251](../design/CODE_DESIGN.md#L242-L251) 与 `#L346-L355` 仍定义 `evaluateBeforeTool` 仅返回 `{ level, actionType, requiredPermission }` 再由外部调 `createPendingApproval`。
  2. **前置 RBAC 阻断可代批工具（违反 BR-02）**：972 [tool-plane.ts#L83-L85](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L83-L85) 在调用 `hitlGate.evaluateBeforeTool` **之前**即执行 `assertPermission(input.ctx, spec.requiredPermission)`。`store_operator` 触发可代批 L2/L3 工具时会直接抛 403 并被 `catch` 降级为 `TOOL_EXECUTION_FAILED`，无法进入 HITL 挂起。
  3. **多工具并发挂起漏闭合剩余 `tool_calls`（DR-01 回归）**：972 [step-loop-tools.ts#L45-L70](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/step-loop-tools.ts#L45-L70) 与 `#L108-L118` 遇 `SUSPEND_HITL` 时仅给当前 `tc` 写入 `tool/result` 就 `return`，既未先执行同 step 的 L1 工具，也未给剩余未执行的 `toolCalls` 补写 `DEFERRED_BY_HITL` `tool/result`。一旦单步并发调用 ≥ 2 个工具，归档将残留悬空 `tool_call_id`，下轮普通对话直接触发 LLM 400。
  4. **审批卡未持久化（与 972 H-06 脱节）**：972 [session-format.ts#L165-L175](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/session-format.ts#L165-L175) 已支持 `a2uiSurfaces` 持久化，但 `step-loop-tools.ts#L47,L110` 仅实时 `sink.emitA2ui` 未写回 `events`，刷新会话详情页后审批卡丢失。
- **可执行修正**：
  1. 971 对齐 972 `HitlGatePort` 契约：在 `DbHitlGateAdapter.evaluateBeforeTool` 内完成“渐进授权判定 + 方案 A+ 去重 + `hitl_approvals` 落库 + A2UI 卡片构建”并返回 `{ decision: 'SUSPEND_HITL', approvalId, a2uiCard, summary }`；在 `HitlEvaluateInput` 补充可选 `hitlActionOverrides` 与 `checkpointRef`（`archiveVersion`/`stepIndex`）；
  2. 在 `core/types.ts` 扩展 `ToolSpec`（增零业务依赖治理字段 `delegatable?`、`hitlLevel?`、`actionType?`、`isWriteExternal?` 等），改造 `core/tool-plane.ts` 执行顺序：**`dryRun && spec.isWriteExternal` 拦截 → Zod 校验 → 非可代批工具前置 RBAC → 合规前置检查 → `hitlGate.evaluateBeforeTool` → 若返回 `ALLOW` 再对可代批工具补执行 `assertPermission`**；
  3. 改造 `core/step-loop-tools.ts`：先按 L1 / 候选 HITL 分组执行 L1，遇首个 `SUSPEND_HITL` 时除写当前 `tc` 的 `PENDING_HITL_APPROVAL` 外，遍历同 step 剩余未执行工具补写 `DEFERRED_BY_HITL` `tool/result`；
  4. 挂起时写入 `plugin:lingshu/hitl-suspended`（含 `approvalId`、`a2uiCard`）并在 `core/session-format.ts` 的 `projectDisplayMessages` 中将其还原为展示消息的 `a2uiSurfaces`，确保刷新不丢卡。

### DR-11（P0）：`PresetResolverPort` 版本类型与 972 H-09 / H-12 / H-14 / H-15 存在 4 处断层

- **证据与触发路径**：
  1. **版本号类型互斥**：972 [extension-ports.ts#L86-L101](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/ports/extension-ports.ts#L86-L101) 定义 `ResolvedAgentPreset.presetVersion?: string` 及 `resolve(ctx, agentCode, opts?: { pinnedVersion?: string })`；971 [CODE_DESIGN.md#L643-L656](../design/CODE_DESIGN.md#L643-L656) 与 DB `agent_preset_versions.version` 均为 `number`，且传参方式为第三位置参数 `pinnedVersion?: number`。
  2. **`engine.ts` 未接入代际版本与扩展字段**：972 [engine.ts#L90](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine.ts#L90) 仅调 `presetResolver.resolve(input.ctx, agentCode)` 未传 `pinnedVersion`；`ResolvedAgentPreset` 缺少 `boundSkillCodes` 与 `hitlActionOverrides`；`SkillCatalogPort.buildCatalogSummary(ctx, agentCode)`（[extension-ports.ts#L107-L109](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/ports/extension-ports.ts#L107-L109)）未接收 `boundSkillCodes`。
  3. **会话创建入口已拆分**：972 H-15 已将 `createSession` 拆至 [agent-session.service.ts#L107-L146](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-session.service.ts#L107-L146) 并接入了 `presetResolver.exists()`（H-12），但 971 T5 仍写修改 `agent.service.ts`，且未更新 `packages/shared/src/agent.ts` 中的 `AgentSessionDto`（972 H-14 已收口至 shared）。
  4. **官方员工 Seed 遗漏 972 H-09 `read_attachment`**：972 [extension-ports.ts#L185](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/ports/extension-ports.ts#L185) 默认 `allowedTools` 已包含 `'read_attachment'`，若 971 11 位官方员工 Seed 未包含 `'read_attachment'` 与 `'skill_load'`，上线后将回归破坏附件与 Spill 读取能力。
- **可执行修正**：
  1. 统一将 `ResolvedAgentPreset.presetVersion` 与 `opts.pinnedVersion` 改为 `number`（同步更新 `createDefaultPresetResolverPort` 返回 `presetVersion: 1`），并补齐 `boundSkillCodes?: readonly string[]`、`hitlActionOverrides?: Readonly<Record<string, HitlLevel>>` 与 `SkillCatalogPort.buildCatalogSummary(ctx, agentCode, opts?: { boundSkillCodes?: readonly string[] })`；
  2. `ExecuteAgentRunInput` 增加 `presetVersion?: number`，`core/engine.ts#L90` 透传 `{ pinnedVersion: input.presetVersion }` 并将 `boundSkillCodes`、`hitlActionOverrides` 分别注入 `skillCatalog` 与 `pluginCtx`；
  3. T5 明确改造 `apps/api/src/modules/agent/agent-session.service.ts`（校验 `presetResolver.exists` + `checkAgentAccess` + 确定性灰度选版写入 `preset_version`）并扩展 `packages/shared/src/agent.ts` 的 `AgentSessionDto`；
  4. T2 的 11 位官方员工 Seed 默认 `allowedTools` 显式包含 `'read_attachment'` 与 `'skill_load'`。

### DR-12（P0）：`ADMIN_KILLED` 5 处断层 & `run-scheduler.ts` 对 `HITL_SUSPENDED` 误删排队消息

- **证据与触发路径**：
  1. [run-scope.ts#L27-L44](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/run-scope.ts#L27-L44) 与 [core/types.ts#L297](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/types.ts#L297)：`abortWithReason` 无 `'ADMIN_KILLED'`，`onParentAbort` 收到 `'ADMIN_KILLED'` 会落入 `'PARENT_ABORTED'` → 被 [engine-helpers.ts#L138-L148](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-helpers.ts#L138-L148) 误判为 `'TIMEOUT'`；
  2. [engine.ts#L115-L117](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine.ts#L115-L117) 与 [engine-helpers.ts#L165-L168](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-helpers.ts#L165-L168)（Watchdog）：调 `isCancelled()` 后硬编码 `'USER_ABORTED'`；
  3. [engine-helpers.ts#L252-L254](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-helpers.ts#L252-L254)：`finalizeTurnOutput` 未对 `ADMIN_KILLED` 调用 `guard.markRemainingAsWasted()`；[engine-helpers.ts#L58-L110](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-helpers.ts#L58-L110) 缺 `ADMIN_KILLED` 对应 `AppError` 映射（按 H-07 将走 `SseEvent.error` 下发）；
  4. **高危队列误删 Bug**：[run-scheduler.ts#L136](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/run-scheduler.ts#L136) 当前代码为 `skipDequeue: result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'HITL_SUSPENDED'`。按 [lua-scripts.ts#L46-L50](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/coordination/lua-scripts.ts#L46-L50)，`skipDequeue=true` 会直接 `DEL KEYS[2]` 清空排队队列！在 971 方案 A+ 中，若用户在 HITL 挂起收尾瞬间已发送新消息入队，将被静默丢弃。
- **可执行修正**：
  1. 在 `core/types.ts`、`core/run-scope.ts` 扩展 `'ADMIN_KILLED'`、`isAdminKilled()` 与 `onParentAbort` 透传；
  2. 在 `RunCoordinationPort` 增加 `getCancelReason(tenantId, runId)`，`engine.ts#L115` 与 Watchdog 改用 `getCancelReason()`；
  3. 在 `core/engine-helpers.ts` 补齐 `resolveScopeAbortReason`、`finalizeTurnOutput`（`ADMIN_KILLED` 标废积分）与 `resolveRunTerminalAppError`（新增 `AGENT_ADMIN_KILLED` 供 H-07 `SseEvent.error` 下发）；
  4. 将 `apps/agent-worker/src/run-scheduler.ts#L136` 修正为 `skipDequeue: result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'ADMIN_KILLED'`（**移除 `HITL_SUSPENDED`**），同时将 `onPubSubMessage` 与 `nextRole` 透传的改造点精确指向 `run-scheduler.ts`（而非已拆分的 `worker-app.ts`）。

### DR-13（P1）：全面对齐 `@lingshu/agent-runtime` 四层架构、`AgentHarnessPlugin` 与 ≤ 300 行拆文件边界

- **证据与影响**：
  - 971 `TECH_DESIGN.md` / `CODE_DESIGN.md` 全文仍引用已删除的 `packages/dsh-plugins`、`agent-run-executor.ts`、`redis-agent-coordinator.ts`、`five-layer-assembler.ts`、`session-archive-codec.ts`；
  - 972 [HARDENING_PLAN.md#L51](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/mai-specs/972-agent-runtime-core-and-sse/design/HARDENING_PLAN.md#L51) 确立 `core/` **零业务域直接依赖**铁律，且当前 `core/engine.ts`（298 行）、`core/types.ts`（299 行）、`run-scheduler.ts`（264 行）均已逼近 300 行红线。
- **可执行修正**：
  1. 更新 971 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 T3/T4/T5 文件清单为 `@lingshu/agent-runtime` 真实路径（`core/`、`coordination/lua-scripts.ts`、`coordination/redis-coordinator.ts`、`adapters/`、`ports/`、`run-scheduler.ts`、`agent-session.service.ts`）；
  2. 租户/Preset 熔断校验通过 `adapters/circuit-breaker.plugin.ts` 实现 `AgentHarnessPlugin`（`beforeRun` + `beforeStep`）零侵入接入，不修改 `core/step-loop.ts`；
  3. 明确拆文件策略避免超 300 行：新增 `core/resume-handler.ts` 承接 `resumeContext` 与临时雇佣入口；新增 `adapters/fork-sandbox.ts` 与 `adapters/session-replay.ts`；新增 HITL/Resume 共享类型放 `@lingshu/shared` 或独立 `core/hitl-types.ts`；DB Adapter 统一放 `packages/agent-runtime/src/adapters/`。

### DR-14（P1）：`Resume` 与 972 H-01 上下文投影断层 & Fork 沙箱需显式隔离 H-13 COS 清理

- **证据与影响**：
  1. [engine-prepare.ts#L86-L90](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L86-L90) 无条件写 `user/message` 并传给 `assembleFiveLayerMessages`；[core/types.ts#L119-L133](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/types.ts#L119-L133) 缺少 `'plugin:lingshu/hitl-suspended'` / `'plugin:lingshu/hitl-resumed'`；[session-format.ts#L68-L91](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/session-format.ts#L68-L91) 的 `eventToChatMessage` 未投影 `plugin:lingshu/hitl-resumed`，导致 Resume 完成后的下一轮对话中模型看不到此前审批执行的工具结果（失忆），且若直接 `loopMessages.push` 会在第 5 层留下空 `user` 消息引发 LLM 400。
  2. 972 H-13 在 `session-pg-cos.adapter.ts` 中会在 `saveSessionCheckpoint` 推进 `archiveVersion` 后异步删除旧 COS 检查点对象。若 Fork 沙箱复用生产 `archiveStore`，极易误写或误删生产商家 COS 归档。
- **可执行修正**：
  1. `core/types.ts` 补齐 `'plugin:lingshu/hitl-suspended'` 与 `'plugin:lingshu/hitl-resumed'`；`core/session-format.ts` 的 `eventToChatMessage` 将 `plugin:lingshu/hitl-resumed` 投影为结构化上下文消息（保证跨轮记忆连续），`projectDisplayMessages` 还原审批卡与审批结果；
  2. `core/engine-prepare.ts` 对 `resumeContext` 走独立分支：将审批执行结果或拒绝原因作为 `effectiveUserText` 传给 `assembleFiveLayerMessages`，不写空 `user/message`；
  3. Fork 沙箱强制注入**只读 `ArchiveStorePort`**（`saveSessionCheckpoint` 为纯 no-op）+ `NoopMetricsRecorderPort` + `skipLockCheck: true` + `publishToStream: false`，从架构上 100% 阻断触碰生产 PG/COS/H-13 清理逻辑；
  4. `run-scheduler.ts` 在 `COALESCE_NEXT` 接力 `HITL_RESUME` 时同步写入 `presetVersion` 与 `resumedFromApprovalId` 并回填 `hitl_approvals.resume_run_id`，并明确 H-12 积分预检拦截排队 Resume 时的错误提示与已批状态保留。

### DR-15（P2）：文档术语对齐与 H-08 / H-11 联调口径补齐

- **可执行建议**：
  1. 同步刷新 [PRD.md](../spec/PRD.md) 中残留的 `packages/dsh-plugins`、`DSH ctx.skills` 等旧表述为 `@lingshu/agent-runtime` 与 `SkillCatalogPort` + `skill_load`，避免与 972 独立 Runtime 定调冲突；
  2. 在 `TECH_DESIGN.md` 明确商家端详情页刷新时由前端并行查 `GET /agent/approvals?sessionId=...&status=PENDING` 获取可操作审批单（保持 972 H-08 `GET /sessions/:sessionId` 单一职责，同时通过 `projectDisplayMessages` 保留历史审批卡展示）；
  3. 在 T6 集成测试中补充经 972 H-11 `AgentSseStreamHub` 实时接收 `hitl_approval` 卡 + `done(HITL_SUSPENDED)` 与 `ADMIN_KILLED` `SseEvent.error` 帧的断言。

---

## 5. 范围与减法评估（必须补齐 / 保持现状 / 可延后）

- **本次必须补齐**：DR-10 ~ DR-12（P0）、DR-13 ~ DR-14（P1）。
- **保持现状（MVP 减法合理，无需加码）**：
  - 4 维观测直走 PG 复合索引聚合（≤ 30 天），不引入 ClickHouse/OLAP；
  - Fork 沙箱同步受控内网调用返回，不建额外持久化表；
  - 临时雇佣单会话授权存 `agent_sessions.temp_hired_agents JSONB`，不新建关联表；
  - 管理端强停复用 Cancel 通道，不新增 Pub/Sub 频道；
  - `agent_skills` 沿用 976 `PLATFORM_TENANT_ID + FORCE RLS` 双事务合并，不放宽 RLS；
  - 复用 972 H-11 `AgentSseStreamHub`，无需为 HITL/Kill Switch 改造 SSE 共享连接模型。
- **可延后（已记录触发条件）**：Fork 沙箱异步化（单次耗时普遍 > 60s 时触发）；L3 记忆离线 LLM 自动提炼（Wave 4）。

---

## 6. 历史轮次发现关闭留档（第 1 ~ 3 轮：DR-01 ~ DR-09）

| 编号 | 级别 | 状态 | 问题摘要 | 历史复核依据 |
|---|---|---|---|---|
| **DR-01** | **P0** | **已关闭** | HITL 挂起残留悬空 `tool_calls` 与 Resume `executeRun` 协议缺失 | 已在 971 第 2 轮闭环（注：第 4 轮因 972 重构 `step-loop-tools.ts` 需在 DR-10 中重新对齐实装位置） |
| **DR-02** | **P0** | **已关闭** | `QUEUE_COALESCE` 全量合并冲突与 `worker-app.ts` 丢失审批人角色 | 已在 971 第 2 轮闭环（注：第 4 轮因 972 拆分 `run-scheduler.ts` 与 `lua-scripts.ts` 需在 DR-12/DR-13 中同步路径） |
| **DR-03** | **P0** | **已关闭** | `_customEnabledAgentsOverride` 与 `entitlements` 透传链 3 处断层 | 已闭环，与 972 加固无冲突 |
| **DR-04** | **P0** | **已关闭** | LITE 临时雇佣入口落在 `createSession` 未闭环 + 缺共享工具治理注册表 | 已闭环（注：注册表落位需对齐 DR-13 `@lingshu/agent-runtime`） |
| **DR-05** | **P1** | **已关闭** | 临时雇佣并发错扣风险、`consumeDirect` 契约与审批权限待定 | 已闭环，`requiredPermission = 'workspace.chat'` |
| **DR-06** | **P1** | **已关闭** | `ADMIN_KILLED` 与 `HITL_SUSPENDED` 4 处现有代码改造遗漏 | 已在 971 第 2 轮闭环（注：第 4 轮因 972 重构 `RunScope`/`engine-helpers.ts`/`run-scheduler.ts` 需按 DR-12 补齐新增断层） |
| **DR-07** | **P1** | **已关闭** | `PresetResolverPort` 契约与执行器硬编码 `'chat.default'` 脱节 | 已在 971 第 2 轮闭环（注：第 4 轮需按 DR-11 与 972 H-14 `extension-ports.ts` 对齐版本号类型） |
| **DR-08** | **P2** | **已关闭** | `resolveEffectiveSkills` 将 `boundSkillCodes: []` 误判为不限制 | 已闭环 |
| **DR-09** | **P2** | **已关闭** | 4 维观测缺 `granularity: hour \| day` 时区分桶查询示意 | 已闭环 |

---

## 7. 测试缺口与验证安排

- T6 真机集成测试在原有 AC-01 ~ AC-09 基础上，需补齐以下 972 加固后的关键回归与联调断言：
  1. 单步并发调用 `[L1, L2, L1]` 触发 `SUSPEND_HITL` 后，验证 COS 归档 `tool/result` 100% 闭合且后续普通对话不报 LLM 400；
  2. `store_operator` 触发可代批 L2 工具不被 `core/tool-plane.ts` 前置 403 拦截，挂起后刷新 `GET /sessions/:id` 审批卡不丢失；
  3. 挂起收尾期间排队入队的普通消息不被 `run-scheduler.ts` `skipDequeue` 清空；
  4. `ADMIN_KILLED` 经 `RunScope` 准确落库 `turnEndReason='ADMIN_KILLED'`、`wastedCredits=consumedCredits` 并经 `AgentSseStreamHub` 下发 `SseEvent.error`；
  5. 官方员工 Seed 启用后仍可正常调用 972 H-09 `read_attachment` 读取附件与 Spill；
  6. Fork 沙箱执行后断言生产会话 `archiveVersion` 与 COS 归档对象未被修改或触发 H-13 删除。
- 如需独立业务验收测试计划，可按需调用 `my-create-test-plan` 补齐。
