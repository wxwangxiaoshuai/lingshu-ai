# Feature 953 技术方案评审报告（Design Review）

> Feature：953（Agent Runtime Harness 配置与数字员工能力编排闭环）  
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md)  
> 有效需求真源：[PRD.md](../spec/PRD.md)（AC-01~AC-14，已确认定稿）  
> 代码基线核验：`packages/shared`、`packages/db`、`packages/agent-runtime`、`packages/ui`、`apps/api`、`apps/agent-worker`  
> 评审日期：2026-12-15（初评 → 修订复评）

## 总体结论

**复评结论：通过（初评 3 项 P0、3 项 P1 及 2 项 P2 建议已全部闭环核验，当前 0 项 P0 阻断、0 项 P1 遗留）**

### 复评核验摘要（2026-12-15）

| 编号 | 级别 | 复评状态 | 修订落点与复核依据 |
|---|---|---|---|
| **P0-1** | **P0** | **已解决** | `CODE_DESIGN.md §5` 已移除 `TenantContext` 不存在的 `permissions` 字段；`TECH_DESIGN.md §1.3 D4 / §2.1.2(2) / §2.3.4 / T4` 与 `CODE_DESIGN.md §5` 明确 `agentHitlService.decideApproval(..., { platformTestMode: true })` 二次断言 `PLATFORM_TENANT_ID + admin.agent.manage + approval.requestedBy === ctx.userId` 并跳过商家权限检查与渐进授权/自动放行写回；`db-hitl-gate.ts`（`CODE_DESIGN.md §3.3`）对 `PLATFORM_TENANT_ID` 跳过 `progressiveTrust` 查询与降级，彻底消除 403 与状态污染。 |
| **P0-2** | **P0** | **已解决** | `TECH_DESIGN.md §2.3.1 / §2.3.3 / §2.3.5 / T1 / T3 / T5` 与 `CODE_DESIGN.md §1.2 / §3.3` 已补全全链路契约：`packages/shared/src/a2ui-catalog.ts` 的 `.strict()` `hitl_approval` Schema 增加可选 `hitlMatchSource` / `hitlMatchedKey`；`hitl-handoff.ts` 导出 `HitlOverrideMatchSourceSchema` 与中文展示字典；`buildHitlApprovalA2uiCard`、`a2ui-business-cards.tsx` 与 `HitlApprovalCard` 同步透传展示且向后兼容商家端。 |
| **P0-3** | **P0** | **已解决** | `TECH_DESIGN.md §2.3.3 / T3` 与 `CODE_DESIGN.md §3.2` 已打通 3 处断层：`pg-delegation-handoff.adapter.ts` 与 `agent-handoff.service.ts` 对 `PLATFORM_TENANT_ID` 跳过积分余额预检；`collaboration-call.ts` 透传 `parentAgentCode`、`delegateTargetCodes`、`handoffTargetCodes`、`hitlActionOverrides` 并清理过时协同工具强注入；`agent-handoff.service.ts` 接入 4 步协同校验与 `resolveHitlActionOverride('agent.handoff', ...)`。 |
| **P1-1** | **P1** | **已解决** | `TECH_DESIGN.md §1.3 D5 / §2.3.3` 与 `CODE_DESIGN.md §3.3` 已在 `AgentToolGovernanceSpec` 与 `DynamicToolGovernanceSnapshot` 正式新增可选 `isHardRedline?: boolean`，并定义统一判定函数 `isToolHardRedline` 绑定既有 `L3_STRONG_APPROVAL` 与 `allowAutoApproveOverride === false` 语义，BR-06 硬红线防降级具备明确真源。 |
| **P1-2** | **P1** | **已解决** | `TECH_DESIGN.md §2.1.2(1)` 与 `§2.1.3` 已统一使用 `POST /api/v1/admin/agent/presets/:agentCode/versions`（统一 `cloneFromVersion`、`createIdempotencyKey`）；`canary` 接口明确沿用带 `:version` 路径与 `{ preset, clonedDraftVersion? }` 返回体；`AgentPresetVersionDto` 唯一落点明确为 `packages/shared/src/agent.ts`。 |
| **P1-3** | **P1** | **已解决** | `TECH_DESIGN.md §2.1.3 / §2.3.4 / T4 / T6` 新增由 `admin.agent.read` 守卫的 `GET /api/v1/admin/agent/chat-routing-profiles`（内部经 `modelRoutingQueryPort` 聚合），彻底消除只读审计员无 `admin.model_gateway.read` 时拉取中文路由名触发 403 的风险。 |
| **P2-1** | **P2** | **已吸收** | `TECH_DESIGN.md §2.3.3` 明确 `turn-poller.ts` 不重复调用 `presetResolver.resolve`，由 `engine.ts` 已解析的 `scope.policy` 在 `persistRunMetrics` 同步记录生效护栏指标。 |
| **P2-2** | **P2** | **已吸收** | `TECH_DESIGN.md §1.3 D6 / T6` 已补充侧栏导航 `/agents/` 前缀匹配高亮单测与面包屑返回 `/agent-templates` 说明。 |

- **复评风险检查**：修订后未引入新表、新中间件或过度抽象，与 `packages/shared`、`packages/db`、`packages/agent-runtime`、`packages/ui`、`apps/api`、`apps/agent-worker` 真实代码契约一致；`TECH_DESIGN.html` 已同步刷新。**建议通过，可进入业务测试规划或编码实施阶段。**

---

## 历史初评记录（2026-12-15，已全部解决保留归档）

> 初评结论：需要修改（存在 3 项 P0 阻断缺陷、3 项 P1 重要缺口、2 项 P2 建议）

### 初评结论依据

- **正面评价（符合 MVP 与工程约束）**：
  - 方案整体架构克制，复用现有 `agent_presets` / `agent_preset_versions`、`agent_sessions`、双轨 SSE 与 `agentHitlService`，未自建独立假沙箱，数据库迁移（`0028_agent_preset_closure.sql`）紧贴当前最新迁移 `0027`，零物理外键且部分唯一索引设计合理。
  - UI 方案严格遵循 `lingshu-ui-ux` v4 规范，方案声称复用的 `@lingshu/ui` 组件（`Accordion`、`VersionDiffTable`、`SplitCompareLayout`、`WorkbenchMessageStream`、`AiChatComposer`、`HitlApprovalCard`、`AgentMechaIconPicker` 等）经核对 `packages/ui/src/index.tsx` **全部真实存在**，仅增量补充 1 个 `TextLineDiff` 并登记画廊（符合 U4/U5）。
- **阻断原因（为何不能直接进入实施）**：
  - 沿真实代码调用链核验发现，**平台试跑原位 HITL 审批会 100% 触发 403 Forbidden 且存在 `TenantContext` 类型编译错误（P0-1）**；
  - **`hitl_approval` A2UI 卡片 Props Schema 为 `.strict()`，写入 `hitlMatchSource` / `hitlMatchedKey` 却未规划更新 `a2ui-catalog.ts` 与前端卡片（P0-2）**；
  - **协同工具（`delegate_to_agent` / `handoff_to_agent`）在平台试跑存在积分预检拦截、`agent.handoff` 未接入 `hitlActionOverrides`、协同白名单未打通至调用点（P0-3）**。

---

## 关键发现汇总表

| 编号 | 级别 | 模块 | 问题摘要 | 触发条件与影响 | 建议动作 |
|---|---|---|---|---|---|
| **P0-1** | **P0** | `apps/api` / `packages/agent-runtime` | 平台试跑 HITL 审批复调 `agentHitlService.decideApproval` 必报 403，且 `TenantContext` 无 `permissions` 字段、并可能污染平台渐进授权 | 管理员在 Tab 2 批准任意 HITL 卡片时编译失败或 403 阻断（违背 AC-03），且渐进授权会污染后续试跑（违背 AC-11/AC-13） | 为平台试跑增加显式内部鉴权与无副作用分支（跳过商家权限与渐进授权写回），移除虚假的 `permissions` 字段 |
| **P0-2** | **P0** | `packages/shared` / `packages/ui` | `A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval` 为 `.strict()`，方案遗漏扩展 Schema 与卡片组件 | 写入 `hitlMatchSource` / `hitlMatchedKey` 触发严格校验异常，HITL 卡片无法下发或无法展示命中来源（违背 AC-13） | T1 补充修改 `a2ui-catalog.ts`；T5/T6 补充更新 `buildHitlApprovalA2uiCard`、`a2ui-business-cards.tsx` 与 `HitlApprovalCard` |
| **P0-3** | **P0** | `packages/agent-runtime` / `apps/agent-worker` | 协同调用链 3 处断层：平台试跑未跳过积分预检、白名单未从 `collaboration-call.ts` 透传、`agent.handoff` 硬编码审批未接入 `hitlActionOverrides` | 平台试跑触发协同被 402/积分预检拦截；白名单无法在真实调用点生效；`agent.handoff` 的 HITL 覆写完全不生效（违背 FR-02/FR-04/BR-09） | 平台试跑跳过协同积分预检；扩展 `collaboration-call.ts` 透传白名单与覆写；`agent-handoff.service.ts` 接入 `resolveHitlActionOverride` |
| **P1-1** | **P1** | `packages/agent-runtime` / `packages/shared` | 方案引用的 `isHardRedline` 字段在全仓不存在 | `dynGov?.isHardRedline \|\| staticSpec?.isHardRedline` 恒为 falsy，BR-06 硬红线防降级成为空壳 | 明确硬红线字段真源（正式补充 `isHardRedline` 契约或绑定现有 `hitlLevel === 'L3_STRONG_APPROVAL' && allowAutoApproveOverride === false`） |
| **P1-2** | **P1** | `apps/api` | 派生草稿接口路径与字段前后不一致（`POST .../versions/draft` vs `POST .../versions`），灰度关闭/克隆契约未对齐现有路由 | 前后端联调契约歧义，可能导致重复建路由或参数不匹配 | 统一使用 `POST /api/v1/admin/agent/presets/:agentCode/versions`，明确灰度关闭与克隆的准确路径和返回结构 |
| **P1-3** | **P1** | `apps/api` / `apps/web-admin` | 只读审计员（仅具 `admin.agent.read`）进入详情页直调模型网关接口可能触发 403 | 无 `admin.model_gateway.read` 时中文路由名与描述退化为裸 `profileKey`（违背 US-05 / FR-03） | 经 `modelRoutingQueryPort` 在 `admin.agent.read` 权限下提供只读 `CHAT` 路由摘要接口或随详情返回 |
| **P2-1** | **P2** | `apps/agent-worker` | `turn-poller.ts` 创建 `agent_runs` 时未解析 `preset.harnessPolicy`，需避免重复查库 | 若在 poller 与 engine 重复查 `presetResolver.resolve` 会增加额外 DB 开销 | 明确 `policy` 合并时机（入队透传或终态指标回写） |
| **P2-2** | **P2** | `apps/web-admin` | 列表页路径（`/agent-templates`）与详情页路径（`/agents/:agentCode`）不一致的侧栏高亮风险 | 进入详情页可能丢失侧栏「数字员工」选中态 | 补充侧栏前缀匹配单测，并在文档中同步说明 |

---

## 详细发现与证据

### P0-1：平台试跑原位 HITL 审批存在 403 阻断、类型不匹配与渐进授权污染

- **状态**：已证实问题
- **方案位置**：[TECH_DESIGN.md §1.1(4)、§2.1.2(2)、§2.3.4](../design/TECH_DESIGN.md)；[CODE_DESIGN.md §5](../design/CODE_DESIGN.md#L439-L447)
- **代码证据**：
  1. `CODE_DESIGN.md:439-447` 在 `buildPlatformTestContext` 中写入 `permissions: ['admin.agent.manage', 'workspace.chat']`，但真实契约 `packages/shared/src/tenant.ts:30-38` 的 `TenantContext` 接口**不包含 `permissions` 字段**（仅含 `traceId / traceparent / tenantId / storeId / userId / role / entitlements`）。
  2. `packages/shared/src/permissions.ts:54-71` 中 `ROLE_PERMISSIONS.platform_admin` 仅含 `admin.*` 权限，不含 `workspace.chat`、`content.publish`、`lead.handoff` 等任何商家业务权限；`assertPermission(ctx, permission)`（`packages/shared/src/permissions.ts:145-153`）严格按 `ROLE_PERMISSION_SETS[ctx.role]` 校验。
  3. `apps/api/src/modules/agent/agent-hitl.service.ts:102` 执行 `assertPermission(ctx, approval.requiredPermission, ...)`，第 `279-281` 行对 `agent.handoff` 再次执行 `assertPermission(ctx, 'lead.handoff')`。
  4. `apps/api/src/modules/agent/agent-hitl.service.ts:376` 无条件执行 `updateProgressiveTrustInTx`，第 `390-420` 行处理 `autoApproveFuture`；而 `packages/agent-runtime/src/adapters/db-hitl-gate.ts:147-157` 在 `effectiveLevel === 'L2_INLINE_CONFIRM' && trustState?.upgradedToAuto` 时会自动降级为 `ALLOW`。
- **触发条件与影响**：平台管理员在 Tab 2 发起试跑并点击任意 HITL 审批卡的「批准/拒绝」时，必然被 `assertPermission` 抛出 `403 Forbidden`（直接违背 AC-03 与 FR-06）。且若不隔离渐进授权逻辑，平台试跑多次批准后会污染 `PLATFORM_TENANT_ID` 的 `tenant_agent_memories`，导致后续试跑跳过本应触发的 L2 审批（违背 AC-11、AC-13）。
- **可执行修正**：
  1. 移除 `buildPlatformTestContext` 中不存在的 `permissions` 字段，保持 `TenantContext` 与 `ROLE_PERMISSIONS.platform_admin` 纯净（不向 `platform_admin` 注入商家权限）。
  2. 在 `agentHitlService.decideApproval` 增加仅限内部调用的平台试跑模式（例如 `platformTestMode?: boolean`，并强制二次断言 `ctx.tenantId === PLATFORM_TENANT_ID && hasPermission(ctx.role, 'admin.agent.manage') && approval.requestedBy === ctx.userId`）：
     - 跳过商家侧 `approval.requiredPermission` 与 `lead.handoff` 校验；
     - 跳过 `updateProgressiveTrustInTx`、`writeHitlPreferenceMemoryInTx` 与 `autoApproveFuture` 写回。
  3. 在 `packages/agent-runtime/src/adapters/db-hitl-gate.ts:147-157` 中，当 `input.ctx.tenantId === PLATFORM_TENANT_ID` 时跳过 `progressiveTrust` 查询与自动降级，确保试跑 100% 忠实于当前版本的 `hitlActionOverrides` 配置。

---

### P0-2：`hitl_approval` A2UI 严格 Schema 与前端卡片未同步扩展

- **状态**：已证实问题
- **方案位置**：[TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md#L247)、[§5 任务分解 T1/T5/T6](../design/TECH_DESIGN.md#L328-L333)
- **代码证据**：
  1. `packages/shared/src/a2ui-catalog.ts:211-228` 中 `A2UI_BUSINESS_COMPONENT_SCHEMAS.hitl_approval` 使用 `.strict()`，当前不含 `hitlMatchSource`、`hitlMatchedKey` 字段。
  2. `packages/agent-runtime/src/adapters/db-hitl-gate.ts:28-67` 的 `buildHitlApprovalA2uiCard` 当前也不接受这两个字段。
  3. `TECH_DESIGN.md §5` 任务表中 T1 未列入 `packages/shared/src/a2ui-catalog.ts`，T5/T6 未列入 `packages/ui/src/ai/a2ui-business-cards.tsx` 与 `packages/ui/src/ai/hitl-approval-card.tsx`。
- **触发条件与影响**：运行态一旦将 `hitlMatchSource` / `hitlMatchedKey` 写入 `hitl_approval` 卡片 `props`，A2UI 校验将报未知字段错误；即使绕过校验，前端 `HitlApprovalCard` 也无法渲染 AC-13 要求的“命中来源（精确规则 / 连接器范围 / 全局范围 / 工具默认）”与实际等级。
- **可执行修正**：
  1. T1 补充修改 `packages/shared/src/a2ui-catalog.ts`，为 `hitl_approval` 增加可选字段 `hitlMatchSource?: HitlOverrideMatchSource`、`hitlMatchedKey?: string | null`。
  2. T3 同步更新 `buildHitlApprovalA2uiCard` 透传上述字段。
  3. T5/T6 同步更新 `packages/ui/src/ai/a2ui-business-cards.tsx` 与 `hitl-approval-card.tsx`，在审批卡上清晰展示中文命中来源标签与命中规则键（保持向后兼容可选，不影响商家端既有卡片）。

---

### P0-3：协同工具（`delegate_to_agent` / `handoff_to_agent`）在平台试跑与配置生效链路存在 3 处断层

- **状态**：已证实问题
- **方案位置**：[TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md#L248-L254)；[CODE_DESIGN.md §3.2](../design/CODE_DESIGN.md#L321-L354)
- **代码证据**：
  1. **平台试跑积分预检未跳过**：`apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts:117-127` 与 `packages/agent-runtime/src/adapters/agent-handoff.service.ts:233-242` 均无条件调用 `deps.creditQueryPort.getAccountSummary(ctx)`，当可用积分不足 `MIN_CHILD_ESTIMATE_CREDITS` 时直接返回 `INSUFFICIENT_CREDITS` 或抛 `402 BILLING_INSUFFICIENT_CREDITS`。平台租户走 `COST_ONLY` 归因，触发协同必被拦截（违背 BR-09）。
  2. **白名单与父员工标识未透传**：`packages/agent-runtime/src/core/collaboration-call.ts:18-32` 调用 `delegation.dispatchBatch` 与 `handoff.initiateHandoff` 时未传入 `parentAgentCode`、`delegateTargetCodes` / `handoffTargetCodes` 及 `hitlActionOverrides`；且 `pg-delegation-handoff.adapter.ts:188-193` 仍保留过时逻辑——强行把父员工的 `delegate_to_agent` / `handoff_to_agent` 塞进子任务的 `narrowedTools`（注释仍写着“子预设的普通工具列表不含它们”）。
  3. **`agent.handoff` 未接入 `hitlActionOverrides`**：`packages/agent-runtime/src/adapters/agent-handoff.service.ts:358-378` 硬编码 `const needsGate = !input.isAutoRuleTriggered && !hasPermission(ctx.role, 'lead.handoff')` 与 `level: 'L2_INLINE_CONFIRM'`，完全未调用 `resolveHitlActionOverride('agent.handoff', ...)`。导致在管理端为 `agent.handoff` 配置 `L1_AUTO` 或 `L3_STRONG_APPROVAL` 彻底无效（违背 FR-04）。
- **可执行修正**：
  1. 在 `pg-delegation-handoff.adapter.ts:117` 与 `agent-handoff.service.ts:233` 中，对 `ctx.tenantId === PLATFORM_TENANT_ID` 跳过 `creditQueryPort.getAccountSummary` 余额预检。
  2. 扩展 `DelegationDispatchInput`、`InitiateHandoffInput` 与 `collaboration-call.ts`，将 `preset` 中的 `agentCode`、`delegateTargetCodes`、`handoffTargetCodes`、`hitlActionOverrides` 经 `pluginCtx.state` 透传给协同适配器；清理 `pg-delegation-handoff.adapter.ts:190-193` 过时的协同工具强注入逻辑（改为按子预设真实 `allowedTools` 交集）。
  3. 在 `agent-handoff.service.ts:358-378` 接入 `resolveHitlActionOverride('agent.handoff', input.hitlActionOverrides, { defaultLevel })`：明确当覆写为 `L1_AUTO`（非硬红线时）跳过审批、覆写为 `L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL` 时按覆写等级落库审批单并写入 `hitlMatchSource` / `hitlMatchedKey`。

---

### P1-1：`isHardRedline` 在代码库中不存在，BR-06 硬红线防降级缺少真源

- **状态**：已证实问题
- **方案位置**：[TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md#L246)；[CODE_DESIGN.md §1.2](../design/CODE_DESIGN.md#L102)
- **代码证据**：全仓检索 `isHardRedline` 为 0 条命中；`packages/agent-runtime/src/core/tool-governance-registry.ts:22-36`、`packages/agent-runtime/src/core/hitl-types.ts:64-70` 与 `packages/shared/src/capability.ts` 均无该属性。当前仓库中代表“不可降级”的真实语义为 `hitlLevel === 'L3_STRONG_APPROVAL'`（`db-hitl-gate.ts:154`、`agent-hitl.service.ts:389`）及动态工具的 `allowAutoApproveOverride === false`。
- **影响**：若实现照搬 `dynGov?.isHardRedline || staticSpec?.isHardRedline`，该分支永不触发，硬红线保护失效。
- **可执行修正**：在方案中明确硬红线的真实判定契约——例如在 `AgentToolGovernanceSpec` 与 `DynamicConnectorToolGovernance` 中正式新增可选 `isHardRedline?: boolean` 并说明默认值策略（如 `hitlLevel === 'L3_STRONG_APPROVAL' && allowAutoApproveOverride === false` 视同硬红线），并要求单测覆盖防降级分支。

---

### P1-2：草稿派生与灰度关闭的接口契约在方案内部存在不一致

- **状态**：已证实问题
- **方案位置**：[TECH_DESIGN.md §2.1.2](../design/TECH_DESIGN.md#L127) vs [§2.1.3](../design/TECH_DESIGN.md#L173-L177)
- **证据**：
  1. `§2.1.2` 时序图使用 `POST /presets/:code/versions/draft { baseVersion, patch, idempotencyKey }`，但 `§2.1.3` 接口表使用 `POST /api/v1/admin/agent/presets/:agentCode/versions { createIdempotencyKey?, cloneFromVersion?, ... }`。
  2. `§2.1.3 L177` 写 `POST /api/v1/admin/agent/presets/:agentCode/versions/:version/canary` 接收 `disable?: boolean, cloneToDraft?: boolean`，而现有 `agent-preset.service.ts:339-380` 是以 `version: number | null` 表示关闭灰度，需明确是统一收口到带 `:version` 的路径（传 `disable: true`）还是保留原路径并扩展 `cloneToDraft`，同时明确返回体是否携带新克隆的 `draftVersion`。
  3. `§2.3.1 L212` 写“`asset-icon.ts`（或 `agent.ts`）更新 `AgentPresetVersionDto`”，应明确唯一落点为 `packages/shared/src/agent.ts`，避免前后端各自手写 DTO。
- **可执行修正**：统一以 `POST /api/v1/admin/agent/presets/:agentCode/versions` 作为新建/克隆/正式版首次修改自动派生草稿的唯一端点（统一字段名 `createIdempotencyKey`、`cloneFromVersion`），并在 `§2.1.3` 明确灰度关闭+可选克隆的精确响应体 `{ preset, clonedDraftVersion?: AgentPresetVersionDto }`。

---

### P1-3：只读审计员（仅具 `admin.agent.read`）访问详情页时，拉取模型路由中文摘要存在跨权限 403 风险

- **状态**：潜在风险（需核实 `model-gateway` 路由权限守卫）
- **方案位置**：[TECH_DESIGN.md 需求依据与验收](../design/TECH_DESIGN.md#L13)、[§2.1.3](../design/TECH_DESIGN.md#L178)；[PRD US-05 / AC-05](../spec/PRD.md#L29)
- **依据**：只读审计员仅拥有 `admin.agent.read` 权限，而详情页 Tab 1 / Tab 3 需展示路由策略的 `displayName`、`description` 与能力摘要（FR-03）。若前端直接请求 `GET /api/v1/admin/model-gateway/profiles`（通常守卫 `admin.model_gateway.read`），仅具 `admin.agent.read` 的账号会收到 403，导致中文路由名降级丢失。
- **可执行修正**：在 `apps/api/src/modules/agent/admin-agent.routes.ts` 下新增由 `admin.agent.read` 守卫的只读接口（如 `GET /api/v1/admin/agent/chat-routing-profiles`，内部经 `modelRoutingQueryPort` 调用 `modelGatewayService` 并仅返回 `CHAT` 策略摘要），或在 `GET /api/v1/admin/agent/presets/:agentCode` 中内嵌关联路由摘要。

---

### P2-1：`turn-poller.ts` 合并 `preset.harnessPolicy` 的查询时机建议

- **状态**：建议优化
- **方案位置**：[TECH_DESIGN.md §2.3.3](../design/TECH_DESIGN.md#L254)
- **证据**：`apps/agent-worker/src/turn-poller.ts:180-187, 257-273` 在调用 `engine.executeRun` 前即写入 `agent_runs.max_steps` / `max_run_credits`，而 `engine.ts:107-108` 才执行 `presetResolver.resolve`。
- **建议**：避免在 `turn-poller.ts` 与 `engine.ts` 中对同一轮执行两次 `presetResolver.resolve`；推荐在 `persistRunMetrics` 终态或 `agent_runs` 首次执行时以已解析的 `scope.policy` 同步更新 `maxSteps` / `maxRunCredits`（或在 `intakeMessage` 侧将版本 `harnessPolicy` 写入 `executionOptionsJson.policy`）。

---

### P2-2：列表路由 `/agent-templates` 与详情路由 `/agents/:agentCode` 侧栏高亮与文案对齐

- **状态**：建议优化
- **方案位置**：[TECH_DESIGN.md §1.3 D6](../design/TECH_DESIGN.md#L86)
- **建议**：保留 `/agent-templates` 不做破坏性改动的决策合理（符合 MVP），建议在 T6 中为侧栏导航的 `/agents/` 前缀高亮补齐单测，并在面包屑与文档中统一说明返回路径。

---

## 必须补齐 / 可删除或延后 / 保持现状

- **本次必须补齐（实施前修订进 `TECH_DESIGN.md` 与 `CODE_DESIGN.md`）**：
  - P0-1：平台试跑原位 HITL 审批的独立鉴权与无渐进授权副作用方案；
  - P0-2：`a2ui-catalog.ts`、`buildHitlApprovalA2uiCard` 与 `HitlApprovalCard` 对 `hitlMatchSource` / `hitlMatchedKey` 的全链路契约扩展；
  - P0-3：平台试跑协同跳过积分预检、`collaboration-call.ts` 透传白名单与覆写、`agent-handoff.service.ts` 接入 `resolveHitlActionOverride`；
  - P1-1 ~ P1-3：硬红线真源定义、草稿派生/灰度关闭接口口径统一、只读审计员获取中文路由摘要的权限闭环。
- **可以删除或延后**：
  - 方案本身已较克制，无明显过度设计或多余中间件/表结构，无需大面积删减；仅需在实现时删去 `pg-delegation-handoff.adapter.ts:190-193` 过时的协同工具强制注入代码。
- **保持现状**：
  - 商家端零变动、960 历史回放 Fork 正交不变、列表页 `/agent-templates` 路由不变、复用 `@lingshu/ui` 现有全套组件与单份迁移 `0028`。

---

## 业务测试缺口回传

- 当前 `mai-specs/953-agent-harness-config-and-preset-closure/` 尚无独立业务测试计划（`test/TEST_PLAN.md`）。
- 鉴于本 Feature 涵盖 14 项 AC、跨 3 Tab 状态机与并发/越权高风险边界（单草稿跨账号竞争、409 冲突保留输入、修改草稿后旧试跑会话只读与待审批自动失效、3 级 HITL 覆写与硬红线防降级、灰度 0% 白名单与关闭归档），建议在修复上述 P0/P1 并复评通过后，由编排者评估安排 `my-create-test-plan` 补齐端到端业务验收用例，重点覆盖真机 PG + Redis 下的跨租户/跨操作者拒绝与测试数据零残留。
