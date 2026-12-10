# 969 能力层底座 — 技术方案评审报告（Design Review）

> **Feature**：969（`969-capability-hub-connectors-mcp-oauth`）
> **评审对象**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)
> **有效需求来源**：[PRD.md](../spec/PRD.md)（2026-12-10 评审修订版）
> **核验代码基线**：`main`（已逐行核验 `packages/agent-runtime`、`packages/model-runtime`、`packages/core-domains`、`packages/db`、`packages/shared`、`apps/api`、`apps/agent-worker`、`apps/job-worker`）
> **复评日期**：2026-12-10（首轮评审 → 修订 → 复评通过）

---

## 1. 总体结论

**最新复评结论：通过（首轮 3 项 P0、5 项 P1 及 3 项 P2 均已在修订版 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md) 中闭合，可进入编码实施阶段）**

<details>
<summary>首轮评审结论记录（2026-12-10，已归档）</summary>

首轮结论为**需要修改**（3 项 P0、4 项 P1、3 项 P2，外加负责人拍板追加 P1-5 审计出入参）。各项问题与复核依据见下文第 2 节与第 5 节。

</details>

**综合评价**：
- 方案的整体架构选型扎实、克制，符合 MVP 与工程宪章要求：独立横向包 `@lingshu/capability-hub`（D1）满足 NFR-05 零外部协议耦合；`PLATFORM` 连接器归属 `PLATFORM_TENANT_ID`（D2）与 971 `agent_skills` 一致且 100% 兼容 `tenant-guard.ts` 运行时 SQL 守卫；无头通知复用 `connector_auth_requests`（D4）与零第三方依赖的轻量 JSONPath（D5）做到了合理的 MVP 减法；`undici` 自定义 `connect.lookup` + 逐跳校验（D6）有效封堵 DNS Rebinding。
- 但对照当前仓库真实代码核验核心链路后，发现 **3 处高代价 P0 阻断缺口**：
  1. 动态连接器工具与既有静态 `ToolPlane`、`db-hitl-gate.ts`、`agent-hitl.service.ts` 存在契约断层，将导致**所有外部 L2/L3 写工具静默跳过 HITL 审批**或报 `TOOL_NOT_FOUND`；
  2. 外部 MCP / OpenAPI 的原始 JSON Schema 与 `@lingshu/model-runtime`（`openai-compat-driver` / `vercel-driver`）强依赖 Zod Schema 的协议断层未设计解决方案；
  3. HITL 审批通过后的 `executeApprovedTool` 漏接 985 计费与 401 退费挂起（存在官方付费 L2 工具 0 扣费漏洞），且 `prepareResumeTurn` 缺少 Auth Resume 触发二次挂起（HITL/Auth/Quota）的早退机制，以及 Resume Run 启动时未恢复动态挂载工具的 `ToolSpec`。
- 须先补齐 P0 与 P1 修正项并更新技术方案（及代码设计附录），复评通过后再进入编码实施。

---

## 2. 评审发现清单

### 2.1 P0（阻断项 — 必须在编码前修订方案）

| 编号 | 标题 | 核验证据（方案与真实代码） | 触发条件与影响 | 最小可执行修正动作 |
|---|---|---|---|---|
| **P0-1** | **动态连接器工具与既有静态 HITL 门禁及 `ToolPlane` 脱节，导致外部 L2/L3 写工具绕过审批或执行失败** | - `packages/agent-runtime/src/adapters/db-hitl-gate.ts:116-117`：`getSpec(input.toolName)` 查不到静态注册工具时直接 `return { decision: 'ALLOW' }`；<br>- `packages/agent-runtime/src/core/tool-plane.ts:53,94,253`：`toolMap` 为进程级静态 Map（`apps/agent-worker/src/worker-app.ts:201` 跨租户共享单例）；<br>- `apps/api/src/modules/agent/agent-hitl.service.ts:299`：`APPROVED_WITH_EDITS` 强查静态 `toolGovernanceRegistry.requireSpec`；<br>- 方案 `TECH_DESIGN.md §2.3.3` 仅描述把工具写入 `runToolSession` 与 `pluginCtx.availableTools`，未交代 `ToolPlane`、`HitlGatePort`、`agent-hitl.service.ts` 如何解析动态工具。 | **触发**：模型调用任意动态发现的 MCP / HTTP-to-MCP 写工具（L2/L3）。<br>**影响**：① 单例 `toolMap` 查不到动态工具直接报 `TOOL_NOT_FOUND`（若把租户工具写进单例 `toolMap` 则造成跨租户内存污染）；② 即使 `ToolPlane` 能执行，`db-hitl-gate.ts` 查不到静态契约会静默返回 `ALLOW`，**所有外部 L2/L3 写工具彻底绕过人工审批**；③ 审批改稿或一键覆写时 API 侧 `requireSpec` 报 `422 AGENT_TOOL_NOT_REGISTERED`。 | 1. `ToolPlane` 保持无状态，在 `executeTool` / `isPotentialHitlTool` / `executeApprovedTool` 新增可选 `dynamicTools?: ReadonlyMap<string, ToolSpec>` 参数（查找顺序 `dynamicTools ?? toolMap`）；<br>2. `HitlEvaluateInput` 新增可选 `toolGovernance` 字段（由 `ToolPlane` 从命中的 `ToolSpec` 透传 `hitlLevel`/`isWriteExternal`/`requiredPermission`/`meterKey`/`connectorId`/`rawToolName`/`allowAutoApproveOverride`），`db-hitl-gate.ts` 优先使用透传治理契约，缺失再回退静态 `toolGovernanceRegistry`；<br>3. `hitl_approvals.checkpointRef` 持久化 `connectorId`、`rawToolName`、`ownerScope`、`authScope`，供 `agent-hitl.service.ts` 在裁决与 `autoApproveFuture` 时按连接器治理快照校验。 |
| **P0-2** | **外部 MCP / HTTP-to-MCP 原始 JSON Schema 与 `@lingshu/model-runtime` 强依赖 Zod Schema 存在协议断层** | - `packages/agent-runtime/src/core/types.ts:44`：`CoreToolDefinition.parameters: z.ZodTypeAny`；`tool-plane.ts:119` 调用 `spec.parameters.safeParse`；<br>- `packages/model-runtime/src/protocols/openai-compat-driver.ts:87`：`parameters: zodSchema(t.parameters).jsonSchema`；<br>- `packages/model-runtime/src/protocols/vercel-driver.ts:172`：`tool({ description, parameters: t.parameters })`；<br>- `PRD.md` FR-03 要求转换 MCP Input JSON Schema，但 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与任务 T3/T5 均未设计转换或透传方案。 | **触发**：任意含结构化入参（嵌套 object/array/enum/required）的外部 MCP 或 OpenAPI 工具装配给 LLM。<br>**影响**：直接传原始 JSON Schema 会在 `openai-compat-driver.ts:87` 运行期崩溃；若图省事用 `z.record(z.unknown())` 兜底，LLM 将丢失全部参数名、类型与描述，外部工具调用准确率崩溃。 | 明确采用以下二选一并纳入任务清单（**推荐方案 A**）：<br>- **方案 A（推荐）**：扩展 `CoreToolDefinition` 与 `ChatToolDefinition` 支持可选 `rawJsonSchema?: Record<string, unknown>`；`openai-compat-driver.ts` 直接透传 `rawJsonSchema`，`vercel-driver.ts` 使用 Vercel AI SDK 原生 `jsonSchema(rawJsonSchema)`；`ToolPlane` 步骤 ③ 对带 `rawJsonSchema` 的外部工具调用轻量 JSON Schema 校验器校验入参。<br>- **方案 B**：在 `packages/capability-hub/src/domain/` 实现纯 TS 的受限 JSON Schema → Zod 编译器，并明确不支持语法（如循环 `$ref`）的降级策略。 |
| **P0-3** | **HITL 批准执行（`executeApprovedTool`）漏接 985 计费与 401 挂起；Auth/HITL Resume 缺少动态工具预加载与二次挂起早退机制** | - `packages/agent-runtime/src/core/tool-plane.ts:245-292`：`executeApprovedTool` 未执行步骤 ① 余额预检、⑤ Auth Pre-Check、⑧ 985 Hold、⑨ 401/失败退费转 `SUSPEND_AUTH`、⑩ `commitHold` 与 Spill；<br>- `packages/agent-runtime/src/core/resume-handler.ts:19-87` 与 `engine.ts:184-205`：`prepareResumeTurn` 仅返回 `{ effectiveUserText, effectiveFileIds }`，无法早退收敛 `HITL_SUSPENDED` / `AUTH_SUSPENDED` / `CREDIT_INSUFFICIENT`；<br>- `TECH_DESIGN.md` D3 要求 Auth Resume 走 `toolPlane.executeTool` 重放，但 Resume Run 为全新进程/Run，`runToolSession` 初始为空。 | **触发**：① 绑定 `meterKey` 的官方 L2 工具经 HITL 审批批准后执行；② Auth Resume 重放一个需 L2 审批或再次缺 scope 的工具；③ 经 `connector_load`/`skill_load` 动态挂载的工具触发挂起后唤醒 Resume Run。<br>**影响**：① 官方付费 L2 工具永久 0 扣费（资金穿仓/白嫖漏洞）；② Auth Resume 触发 HITL 时无法下发审批卡且继续错误推理；③ 动态工具 Resume 必现 `TOOL_NOT_FOUND`。 | 1. 抽出 `ToolPlane` 内部公共执行尾链（步骤 ⑧ Hold → ⑨ Resilience + 401/失败退费 → ⑩ `commitHold` + Spill），`executeTool` 与 `executeApprovedTool` 共同复用，确保审批通过的付费工具同样先检余额、Hold、实扣/退费与 Spill；<br>2. 扩展 `prepareResumeTurn` 支持返回 `earlySuspend`（参照 `engine.ts:162-182` `evaluateTempHireEntryGate` 早退模式），遇到 `HITL_SUSPENDED` / `AUTH_SUSPENDED` / `CREDIT_INSUFFICIENT` 时下发对应 A2UI 卡片、持久化 Checkpoint 并直接收敛 Run；<br>3. Resume Run 启动时，若 `resumeContext` 或 `authResumeContext` 携带 `connectorId`，先调用 `capabilityProvider.resolveSingleTool` 将目标工具预装入 `runToolSession`。 |

---

### 2.2 P1（重要项 — 需明确修正要求或接受条件）

| 编号 | 标题 | 核验证据（方案与真实代码） | 触发条件与影响 | 最小可执行修正动作 |
|---|---|---|---|---|
| **P1-1** | **985 `MeteringService.releaseHold` 存在 `freeOnFailure` 硬拦截，与失败 100% 退费规则存在冲突风险** | - `packages/core-domains/src/catalog-pricing/metering.service.ts:322-328`：当 `!rule.freeOnFailure && !input.forceCancel` 时抛出 `409 METERING_HOLD_RELEASE_NOT_ALLOWED`；<br>- `TECH_DESIGN.md §2.1.3` 管理端绑定 `meterKey` 仅校验 `FLAT_UNIT` 与已启用，未校验 `freeOnFailure`；`CODE_DESIGN.md §4.2` 未透传 `forceCancel`。 | **触发**：运营配置了 `freeOnFailure = false` 的 `FLAT_UNIT` 计量规则并绑定至官方连接器，工具执行超时或遇 401 挂起触发退费。<br>**影响**：`releaseHold` 抛 409，租户预冻结积分无法即时退还，违反 BR-09 / AC-08。 | 管理端绑定官方连接器 `meterKey` 时强校验 `rule.pricingMode === 'FLAT_UNIT' && rule.freeOnFailure === true`；同时在 `ToolBillingGatePort.releaseHold` 对 `RUNTIME_AUTH_REQUIRED`（尚未真正产生外部成功调用）显式传 `forceCancel: true`。 |
| **P1-2** | **`engine.ts` 终态状态判定、`step-loop-tools.ts` 工具积分累加与 `types.ts` 事件类型遗漏** | - `packages/agent-runtime/src/core/engine.ts:253-258`：`finalStatus` 仅把 `COMPLETED` 和 `HITL_SUSPENDED` 映射为 `'COMPLETED'`，其余全为 `'FAILED'`；<br>- `packages/agent-runtime/src/core/step-loop-tools.ts:193-196` 未将 `outcome.chargedPoints` 计入 `guard.recordStepCredits`，也未计算并传入 `remainingRunCredits`；<br>- `packages/agent-runtime/src/core/types.ts:120-136` 缺少 `plugin:lingshu/auth-suspended` 与 `plugin:lingshu/auth-resumed`；<br>- `TECH_DESIGN.md` 任务 T5 文件清单遗漏 `engine.ts`、`context.ts`、`db-hitl-gate.ts`。 | **触发**：任何 `AUTH_SUSPENDED` 挂起或官方付费工具执行成功。<br>**影响**：① 正常授权挂起被错误记为 `status = 'FAILED'` 污染观测指标与前端状态；② 付费工具扣减积分未计入 `agent_runs.consumedCredits` 且不扣减单轮 `maxRunCredits` 余量，AC-08 失败。 | 补全 T5 变更文件清单与设计说明：① `engine.ts:254` 将 `AUTH_SUSPENDED` 纳入 `COMPLETED` 终态并透出 `authRequestId`；② `step-loop-tools.ts` 传入 `remainingRunCredits = Math.max(0, scope.policy.maxRunCredits - guard.summary().consumedCredits)`，工具成功后调用 `guard.recordStepCredits(outcome.chargedPoints, false)`；③ `types.ts` 补齐 2 个 `LingshuSessionEvent` 类型。 |
| **P1-3** | **`USER_PERSONAL` 工具在 HITL 审批端缺少“禁止他人代批”强校验** | - `PRD.md` BR-03 规定 `USER_PERSONAL` 工具不支持他人代批，防错取审批人个人 Token；<br>- `apps/api/src/modules/agent/agent-hitl.service.ts:79-83` 允许 `tenant_owner`/`store_manager` 审批他人发起的审批单，且 `resume-handler.ts:47-51` 会以 `rc.decidedBy` 覆盖 `ctx.userId`；<br>- `CODE_DESIGN.md:449` 仅设 `spec.delegatable = false`，无法拦截已有权限的员工触发 L2 后被老板在审批中心代批。 | **触发**：员工 U2 触发需 `USER_PERSONAL` 凭证且为 L2 的写工具进入审批列表，老板 U1 点击批准。<br>**影响**：Resume 以 U1 的 `userId` 执行，要么错用 U1 个人 Token（严重越权/数据错乱），要么因 U1 未授权而报错。 | 在 `hitl_approvals.checkpointRef` 写入 `authScope`，并在 `agent-hitl.service.ts` `loadAndAuthorizeApproval` 强校验：若 `authScope === 'USER_PERSONAL'` 且 `approval.requestedBy !== ctx.userId`，返回 `403 FORBIDDEN`（提示个人授权工具仅限发起人本人确认）。 |
| **P1-4** | **`connector_auth` 卡片在 `AUTHORIZED` / `DENIED` / `EXPIRED` 后的实时推送与历史回放状态同步机制未闭合** | - `PRD.md` FR-08 / BR-08 / AC-07 要求终态自动更新 `connector_auth` 卡片状态并释放 Checkpoint；<br>- `TECH_DESIGN.md §2.3.4` 仅提 `job-worker` 发布 SSE，`CODE_DESIGN.md §5.2` 未说明刷新页面回放历史会话时如何避免读取 `plugin:lingshu/auth-suspended` 中冻结的旧 `status: 'PENDING'`。 | **触发**：用户拒绝授权、授权完成或 24h 超时后刷新对话页面。<br>**影响**：历史卡片仍显示 `PENDING`（可重复点击过期授权按钮），体验割裂且可能触发冗余报错。 | 明确双通道同步策略（不让 `job-worker` 反向篡改 COS 归档，避免抢会话写锁）：<br>1. 实时态：OAuth 回调与 `job-worker` 超时清理经 Redis PubSub / `agent-sse-hub` 向在线会话推送 `connector_auth` 状态更新帧；<br>2. 回放态：`apps/api` 会话回放/详情查询合并 `connector_auth_requests` 最新 `status` 覆写历史 `connector_auth` 卡片状态（或由 968 端用 `authRequestId` 对齐 `GET /auth-requests` 状态）。 |

---

### 2.3 P2（建议项 — 可在修订或实现期顺手完善）

| 编号 | 标题 | 证据 | 影响与建议动作 |
|---|---|---|---|
| **P2-1** | **`ssrfSafeFetch` 3xx 重定向时应剥离跨源敏感认证头** | `CODE_DESIGN.md:543-548` 逐跳循环直接复用原 `init`（含 `Authorization` / `Cookie` / `POST` body）。 | 跨 origin（`origin` 变化）重定向会向第三方域名泄露外部凭证；建议跨 origin 重定向时自动剥离 `Authorization`/`Cookie`/自定义认证头，或对带凭证工具默认拒绝跨 origin 重定向，且 303 重定向按规范转 `GET` 并清空 body。 |
| **P2-2** | **唯一新增第三方依赖 `@modelcontextprotocol/sdk` 需显式确认** | `AGENTS.md §3.10` 要求新增第三方 npm 依赖需用户确认；`TECH_DESIGN.md` D5 已主动标注。 | 选型合理（手写 MCP Streamable HTTP/SSE 规范风险与维护成本远高于引入官方 SDK），建议在本次评审确认环节请负责人显式批准。 |
| **P2-3** | **`connector_auth_requests.tool_args` 终态脱敏清理** | `CODE_DESIGN.md:233` 持久化了待重放工具入参 `tool_args`。 | 挂起请求进入终态（`AUTHORIZED`/`DENIED`/`EXPIRED`）后建议同步将 `tool_args` 清空为 `{}`，避免业务敏感入参长期沉淀。 |

---

## 3. 架构合规、减法推演与 UI 门禁核查

- **必须补齐**：上述 P0-1 ~ P0-3、P1-1 ~ P1-4，以及将 `packages/model-runtime`（若采用 P0-2 方案 A）和 `packages/agent-runtime/src/core/{engine,context}.ts`、`adapters/db-hitl-gate.ts` 纳入任务分解。
- **可保持现状 / 无需过度设计**：
  - D1（独立 `@lingshu/capability-hub`）、D2（`PLATFORM_TENANT_ID` 双事务）、D4（复用 `connector_auth_requests` 承接无头通知）、D5（轻量纯 TS JSONPath 与 cURL/OpenAPI 解析器）、D6（`undici` 自定义 `lookup`）均经过真实代码核验，复杂度适中，建议保留；
  - 反向 MCP Server HTTP 端点、OAuth CIMD、`DESKTOP_BRIDGE` 实际通道与自动沉淀 Skill 向导保持二期延后，不纳入本期。
- **项目 UI 门禁（`lingshu-ui-ux`）核查**：
  - 969 不包含 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent` 实现（双端 UI 归属 968）；
  - 969 在 `packages/shared/src/a2ui-catalog.ts` 新增的 `connector_auth` 遵循 `lingshu.business` `server_only` 红线，严禁在 Props 中透出外部 `authorizeUrl`（防模型注入与钓鱼跳转），无紫粉色值，复用既有 `credit_insufficient` 并增量扩展 `hitl_approval`，合规通过。

---

## 4. 已确认决策与业务测试缺口

### 4.1 负责人已拍板口径（2026-12-10 确认，修订方案时直接落地）
1. **审计表保留出入参（新增 P1-5 修订要求）**：`connector_invocation_audits` 新增脱敏截断后的 `request_payload`（`JSONB NULL`，仅业务入参，不含认证头/凭证）、`response_preview`（`TEXT NULL`，上限 `16KB`）与 `response_truncated`（`BOOLEAN NOT NULL DEFAULT false`），经统一 `redactAuditPayload()` 脱敏落库，满足问题排查与 NFR-02 零明文凭证泄漏双要求。
2. **MCP 客户端依赖确认（D5 / P2-2）**：批准在 `packages/capability-hub` 中引入官方 `@modelcontextprotocol/sdk`（唯一新增第三方 npm 依赖，仍经自定义 `ssrfSafeFetch` 保障 SSRF 与 401 头解析）。
3. **P0-2 方案确认**：采用**方案 A**（扩展 `CoreToolDefinition` / `ChatToolDefinition` 透传 `rawJsonSchema` + 顶层 JSON Schema 归一化补齐 `type: "object"`/`properties: {}` + `vercel-driver` 原生 `jsonSchema()` + `openai-compat-driver` 直透 + `ToolPlane` 轻量 JSON Schema 校验）。

### 4.2 建议补充的集成测试场景（无需单独强推前置测试计划，直接纳入 T4/T5/T6 验证）
- **场景 1（覆盖 P0-1 & P0-3）**：动态挂载的官方付费 L2 工具 → 触发 `HITL_SUSPENDED` → 批准后走 `executeApprovedTool` 验证 985 实际预冻结与扣费、以及执行遇 401 时全额解冻退还并转 `AUTH_SUSPENDED`；
- **场景 2（覆盖 P1-3）**：`USER_PERSONAL` L2 工具发起审批后，同租户 `tenant_owner` 尝试代批返回 `403`；
- **场景 3（覆盖 P0-2）**：含嵌套 `object`、`array`、`enum`、`required` 的 MCP 工具在 `openai-compat` 与 `vercel` 双驱动下参数定义完整透传且入参校验生效。

---

## 5. 复评核验记录（2026-12-10）

已逐项复核修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)，全部历史发现均已闭合，无新增阻断风险：

| 编号 | 复核状态 | 复核依据（修订后位置） |
|---|---|---|
| **P0-1** | ✅ 已解决 | `TECH_DESIGN.md §2.3.3` & `CODE_DESIGN.md §4.1, §4.3`：`ToolPlane` 保持无状态单例并通过 `dynamicTools` 传参；`HitlEvaluateInput` 新增 `DynamicToolGovernanceSnapshot` 透传给 `db-hitl-gate.ts` 优先读取；`agent-hitl.service.ts` 凭 `checkpointRef` 校验动态工具免静态 `requireSpec`。 |
| **P0-2** | ✅ 已解决 | `TECH_DESIGN.md` D7/§2.3.3/T5 & `CODE_DESIGN.md §3.3, §4.2`：按负责人确认的方案 A 扩展 `CoreToolDefinition`/`ChatToolDefinition` 支持 `rawJsonSchema` 透传，`normalizeToolJsonSchema` 补齐顶层 `object`/`properties`，`openai-compat-driver` 直透、`vercel-driver` 用原生 `jsonSchema()`，`ToolPlane` 走 `validateArgsAgainstJsonSchema`。 |
| **P0-3** | ✅ 已解决 | `TECH_DESIGN.md` D3/§2.3.3 & `CODE_DESIGN.md §4.3, §4.4`：`executeTool` 与 `executeApprovedTool` 复用统一 `executeWithBillingAndResilience` 尾链；`prepareResumeTurn` 启动前 `resolveSingleTool` 预加载动态工具并支持 `earlySuspend` 早退收敛。 |
| **P1-1** | ✅ 已解决 | `TECH_DESIGN.md §2.1.3` 管理端绑定强校验 `freeOnFailure === true`；`CODE_DESIGN.md §4.3` 运行期 401 退费显式透传 `forceCancel: true`。 |
| **P1-2** | ✅ 已解决 | `TECH_DESIGN.md §2.3.3` & T5：补齐 `engine.ts`（`AUTH_SUSPENDED` → `COMPLETED` + `authRequestId`）、`step-loop-tools.ts`（`remainingRunCredits` + `guard.recordStepCredits`）、`types.ts`（2 个 session event 类型）及完整变更文件清单。 |
| **P1-3** | ✅ 已解决 | `TECH_DESIGN.md §2.1.3` & `CODE_DESIGN.md §4.4`：`agent-hitl.service.ts` `loadAndAuthorizeApproval` 对 `USER_PERSONAL` 强校验 `approval.requestedBy === ctx.userId` 禁他人代批。 |
| **P1-4** | ✅ 已解决 | `TECH_DESIGN.md §2.1.2` & `CODE_DESIGN.md §5.2`：明确 `connector_auth` 终态“实时 SSE 推送 + 会话回放按 DB 最新 `status` 合并”双通道同步，零 COS 写锁冲突。 |
| **P1-5** | ✅ 已解决 | `TECH_DESIGN.md §2.1.1` & `CODE_DESIGN.md §2, §3.4`：`connector_invocation_audits` 新增 `request_payload`、`response_preview`（≤16KB）、`response_truncated` 及 `redactAuditValue`/`buildAuditedResponsePreview` 递归脱敏纯函数。 |
| **P2-1 ~ P2-3** | ✅ 已解决 | `CODE_DESIGN.md §5.1` 跨 origin 重定向剥离敏感认证头且 303 转 GET；`TECH_DESIGN.md` D5/§2.3.2 固化 `@modelcontextprotocol/sdk` 四条隔离防线（单文件隔离、注入 `ssrfSafeFetch`、无状态短连接、静态禁 `stdio`）；`connector_auth_requests` 终态清空 `tool_args` 为 `{}`。 |

**复评最终结论**：**通过**。可按 T1 → T2 → T3 → T4 → T5 → T6 顺序进入编码实施阶段（注：`TECH_DESIGN.html` 尚未重新渲染，如需浏览器审阅可按需触发 `/my-render-design-html` 刷新）。
