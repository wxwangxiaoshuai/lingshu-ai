# 技术方案评审报告：944-lead-pool-and-handoff-bus

> 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [design/CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-17 二轮复评收口版） | 代码基线：`main@224c100` | 首轮评审：2026-12-17 | 二轮复评：2026-12-17

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看代码设计附录](../design/CODE_DESIGN.md)

---

## 0. 二轮复评结论（2026-12-17）

**复评结论：通过（建议进入编码实施）**

**复核依据**：
- 首轮 **3 项 P0（P0-1 ~ P0-3）、3 项 P1（P1-1 ~ P1-3）已 100% 实质性收口**，2 项 P2 建议（P2-1、P2-2）亦一并采纳，首轮提出的 4 个高风险验收用例已全部并入 `T3 / T4 / T5 / T7` 交付验收条件；
- 修订中顺势引入的 **D2 通用业务实体关联（`biz_entity_type` + `biz_entity_id`）**、**D3 `listVisible` 白名单（`USER_CHAT`）**、**D8 `TurnSettlementHook` 统一解耦**与 **`resolveBackgroundTenantContext`** 均经真实源码核验，与 946 / 954 / 960 既有实现无契约冲突，且具备良好的 Wave 4 复用价值；
- UI 门禁（零紫色、零 `Drawer`、零裸 ID、5 类 `LiquidActionKind` 与 `card/state_updated` 刷新回放闭环）已全部满足。

### 二轮逐项收口核对表

| 编号 | 级别 | 复评状态 | 收口位置与核验依据 |
| --- | --- | --- | --- |
| P0-1 | P0 阻断 | **已解决** | `TECH_DESIGN.md` D2 / §2.3.2 / T1 / T4 / T5、`CODE_DESIGN.md` §2 / §4（L408-439, L533-588）：① 泛化 `agent_handoffs(biz_entity_type, biz_entity_id)` + `HandoffOrigin`（`SESSION` / `BACKGROUND`）+ 声明式 `gatePolicy`（`runJevGate: false, hitlMode: 'AUTO'`）+ `sourceCardPolicy: 'NONE'`，根治 JEV 误拦与卡片双发；② 同步放宽 `HandoffPacketSchema` / `HandoffViewDto` / `AdminHandoffLineageItemDto` 可空性并在 `getHandoffView` 做空值保护；③ 新增 `resolveBackgroundTenantContext` 解决后台 `AUTO_CAPTURE` 操作人归属与 `entitlements_snapshot` 注入 |
| P0-2 | P0 阻断 | **已解决** | `TECH_DESIGN.md` §2.1.2 B / §2.1.3 (3)(4) / §2.3.2 (4) / §2.3.5 / T1 / T4 / T7、`CODE_DESIGN.md` §4 (L589-598) / §5 / §6：`CardStateEventKind` 新增 `'lead_handoff'` 与 `leadHandoffPatch`，卡片增加稳定 `cardRefId`；重派接口与 `turn-poller` 终态钩子均在 `sourceSessionId` 非空时同事务写 `card/state_updated` 并发布 SSE；同步改造 `session-format.ts` 与 `workbench-sse-reducer.ts`，满足 AC-05 ④ |
| P0-3 | P0 阻断 | **已解决** | `TECH_DESIGN.md` §2.1.3 (1) / T3、`CODE_DESIGN.md` §4 (L336, L524)：路由优先级已修正为 `显式入参 targetAgentCode > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置`，并纳入 `T3` 单元测试 |
| P1-1 | P1 重要 | **已解决** | `TECH_DESIGN.md` D8 / §2.1.2 B / §2.3.2 (4) / T5、`CODE_DESIGN.md` §4 (L476) / §5 (L661-662)：`agent-wait-deadline-sweep.handler.ts` 标记 `EXPIRED` 后复用同一 `'LEAD'` 处理器同步降级 `leads.handoff_state = 'DEGRADED'` 并记活动 |
| P1-2 | P1 重要 | **已解决** | `TECH_DESIGN.md` D7 / §2.3.4 / T5、`CODE_DESIGN.md` §4 (L589, L601)：新增 Redis 24h 降级播报去重键 `ls:{tenantId}:lead:degraded_alert:{leadId}:{code}`（重派成功清除）；`lead-sla-sweep.handler.ts` 接入 `withLock`；补齐两段查询、动态租户/门店 SLA 阈值与 `ProactiveBriefPropsSchema`（含 `timestampLabel`）校验 |
| P1-3 | P1 重要 | **已解决** | `TECH_DESIGN.md` D1 / §2.1.3 (4) / T1 / T3、`CODE_DESIGN.md` §4 (L407-439)：在 `packages/core-domains/src/lead/ports.ts` 声明 `LeadAgentHandoffExecutorPort` 实现依赖反转并补列 `packages/core-domains/package.json`（`"./lead"`）；在 `T1` 同步将 `crm_leads` 登记至 `MERCHANT_DEEP_LINK_REGISTRY` |
| P2-1 | P2 建议 | **已采纳** | `TECH_DESIGN.md` D5 / §1.2：`LeadIngestService` 事务外直调 `HandoffBusPort`，`LeadDomainEventBus` 仅做只读通知广播 |
| P2-2 | P2 建议 | **已采纳** | `TECH_DESIGN.md` §2.3.5：`WON` 快捷客单价胶囊取当前租户最近成交记录去重前 3，无历史成交时隐藏，不新增统计接口 |

### 实施阶段轻量注意事项（非阻断）

1. **`lead_handoff` 补丁双锚点匹配（T4 / T7）**：降级态卡片初始 `handoffId` 为 `null`、仅含 `cardRefId`；重派成功后首条 `card/state_updated` 以 `refId = cardRefId` 补齐 `handoffId`，后续终态回调则以 `refId = handoffId` 推送。实施 `session-format.ts` 与 `workbench-sse-reducer.ts` 时，请确保匹配条件同时支持 `comp.props.cardRefId === refId || comp.props.handoffId === refId`（与现有 `media_generation` 双锚点模式一致）。
2. **24h `EXPIRED` 扫表事务边界（T5）**：真实源码 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts:627` 当前使用 `withPlatformAdminTransaction`（`PlatformTx`），而 `HandoffBusPort.onHandoffSettledInTx` 签名为 `TenantTx`。实施 `T5` 时，在 `markExpiredPlatform` 成功后请为 `h.tenantId` 开启 `withTenantTransaction` 再调用 `'LEAD'` 处理器（严禁混传 `PlatformTx`）。
3. **文档措辞顺手同步（可选）**：`TECH_DESIGN.md` 尚有 3 处首轮旧措辞残影（L290 `initiateLeadHandoff`/`lead_id`、L444 旧锚点、L454 `spawnSource = 'HANDOFF'`、L465 `lead_id`），与正文 D2/D3 结论无实质冲突，编码前无需再跑一轮方案评审。

---

## 1. 首轮评审记录（历史存档）

**首轮评审结论：需要修改（存在 3 项 P0 阻断项与 3 项 P1 重要项；均已于二轮复评确认解决）**

**总体评价与依据**：
- **架构方向正确、MVP 克制得当**：核心线索域落位 `packages/core-domains/src/lead/`（D1）、身份去重采用 Redis 短锁 + PG 部分唯一索引兜底（D4）、防漏单 24h 冷却落库（D7）、复用 946 播报收件箱（`proactive_broadcast_items.routine_id` 经核实确实可空）与 960 交接底座，整体符合模块化单体与反 ERP 原则；UI 方案严格满足零紫色、零 `Drawer`、零裸 ID、5 类 `LiquidActionKind` 与 U4/U7/U8 门禁。
- **阻断原因（均经真实源码核实）**：
  1. **P0-1**：`agent_handoffs` 放宽 `source_*` / `root_session_id` 可空性与现有 960 强类型契约（`HandoffPacketSchema`、`HandoffViewDto`、`getHandoffView`、管理端聚合）、`LEAD_TRANSFER` 默认 JEV LLM 门禁及 `handoff_receipt` 卡片双发存在 4 处直接冲突；
  2. **P0-2**：工作台 `lead_handoff` 卡片缺少 `card/state_updated` 终态落盘、SSE 增量合入与历史回放补丁（`session-format.ts` 当前仅回放 `media_generation`），刷新页面会复活「重试交接」按钮或停在旧态，直接违反 **AC-05 ④**；
  3. **P0-3**：`CODE_DESIGN.md:483` 将交接路由优先级写反，把**显式入参 `targetAgentCode` 排在了最后**，会导致老板/店长手动或对话指定目标数字员工时被默认路由配置静默覆盖。

---

## 2. 关键发现汇总

| 编号 | 级别 | 类别 | 标题 | 核验状态 |
| --- | --- | --- | --- | --- |
| P0-1 | **P0 阻断** | 960 复用契约 | `agent_handoffs` 放宽可空性与 960 Schema/权限/JEV 门禁/双发卡片存在 4 处直接冲突 | 已证实（源码核验） |
| P0-2 | **P0 阻断** | 状态一致 / AC-05 | 工作台 `lead_handoff` 缺失 `card/state_updated` 同步与回放补丁，刷新页面将复活旧按钮 | 已证实（源码核验） |
| P0-3 | **P0 阻断** | 核心业务逻辑 | `resolveLeadAndRoute` 路由优先级写反，显式指定目标员工被默认配置静默覆盖 | 已证实（方案核验） |
| P1-1 | **P1 重要** | 异常与终态一致 | 960 交接单 24h 超时 `EXPIRED` 扫表未同步回写 `leads.handoff_state`，导致状态撕裂 | 已证实（源码核验） |
| P1-2 | **P1 重要** | 幂等与并发 | 后台降级播报缺少同线索同原因去重设计，`job-worker` SLA 巡检缺少分布式锁与多租户阈值查询说明 | 已证实（方案核验） |
| P1-3 | **P1 重要** | 依赖方向与注册 | `core-domains` 严禁反向依赖 `agent-runtime`（需 Port 反转 + `package.json` 导出）；`sys_nav` 深链注册表遗漏 `/crm` | 已证实（源码核验） |
| P2-1 | **P2 建议** | MVP 减法 | `lead/captured` 直接由 `LeadIngestService` 事务外调用 `HandoffBusPort`，`LeadDomainEventBus` 仅做只读通知广播防双触发 | 已证实（方案核验） |
| P2-2 | **P2 建议** | 交互细节 | `WON` 快捷客单价胶囊数据源需明确最小实现口径（取最近 3 笔成交额去重，无则隐藏） | 已证实（方案核验） |

---

## 3. 详细发现与可执行修正

### P0-1：`agent_handoffs` 放宽可空性与 960 既有契约、JEV 门禁及卡片双发冲突

- **优先级**：P0（阻断）
- **证据**：
  - 方案位置：`TECH_DESIGN.md §1.3 D2 / §2.1.1 / §2.3.2`、`CODE_DESIGN.md §2, §4`（第 517 行）。
  - 真实源码核查（4 处硬冲突）：
    1. **Zod Schema 强校验阻断**：`packages/shared/src/hitl-handoff.ts:235-238` 中 `HandoffPacketSchema.sessionId` 强制为非空 `SessionIdSchema`（`ses_*`）。后台 `AUTO_CAPTURE` 与 `/crm` 手动交接无 `sourceSessionId` 时会直接触发校验失败；
    2. **空值读取与 DTO 类型撕裂**：`packages/agent-runtime/src/adapters/agent-handoff.service.ts:645` 的 `getHandoffView` 直接将 `h.sourceSessionId as SessionId` 传入 `agentSessionRepository.findById`；`packages/shared/src/hitl-handoff.ts:353,355`（`HandoffViewDto`）与 `apps/api/src/modules/agent/agent-ops.service.ts:146`（`AdminHandoffLineageItemDto`）均将 `sourceSessionId` / `rootSessionId` 声明为非空字符串；`packages/db/src/repositories/agent-session-admin.repo.ts:136-139` 按 `sourceSessionId` 分组统计；
    3. **JEV LLM 门禁误拦截与意外扣费**：`packages/agent-runtime/src/adapters/agent-handoff.service.ts:274-288` 对 `handoffType === 'LEAD_TRANSFER'` 默认调用 `runJevBoundaryGateWithFallback`（额外消耗 LLM 且可能返回 `SKIPPED_BY_JEV`）。`TECH_DESIGN.md §2.3.2` 仅顺带提及 `skipJevGate?: boolean`，`CODE_DESIGN.md:517` 未传参也未明确跳过规则；
    4. **工作台卡片双发**：`agent-handoff.service.ts:503-519` 在 `initiateHandoff` 成功后会直接向 `sourceSessionId` 写入 960 的 `handoff_receipt` 卡片；若 `sys_lead_handoff`（`AGENT_TOOL`）再渲染 944 的 `lead_handoff` 卡，将在总管家对话流同时出现两张重叠交接卡；
    5. **后台入池无登录用户上下文**：`agent-handoff.service.ts:171,209` 用 `ctx.userId` 写 `createdBy` / `triggeredBy`，而外部获客 `AUTO_CAPTURE` 场景下没有真实登录操作人，若未明确 `triggeredBy` 兜底（如租户老板或系统锚点）及 `visibilityScope` 规则，会导致创建目标会话失败或 `getHandoffView` 鉴权误拒。
- **触发条件与影响**：任意后台自动入池、`/crm` 手动交接或总管家 `sys_lead_handoff` 均会命中上述至少一处故障，导致交接必败、重复吐卡或详情弹窗报错。
- **可执行修正**：
  1. 在 `agent-handoff.service.ts` 新增独立的 `initiateLeadHandoff` 方法（明确与会话间 `initiateHandoff` 边界）：① 固定跳过 JEV 门禁与 HITL `PENDING_GATE`（权限与预检由 `HandoffBusPort` / `sys_lead` 承担）；② **不写 `handoff_receipt` 卡片**（工作台卡片由 `sys_lead_handoff` 统一发 `lead_handoff`）；③ 无 `sourceSessionId` 时防环链按 `agentHandoffRepository.listByLeadId` 查询；
  2. 同步将 `HandoffPacketSchema.sessionId`、`HandoffViewDto.sourceSessionId/rootSessionId`、`AdminHandoffLineageItemDto.sourceSessionId` 调整为可空，并在 `getHandoffView` 为 `sourceSessionId === null` 分支增加空值保护（查 `targetSession` 可见性或校验 `lead.view`）；
  3. 明确 `AUTO_CAPTURE` 下 `spawnTargetSessionForHandoffInTx` 的 `createdBy`/`triggeredBy` 取值策略（优先取线索 `assigneeUserId`，否则取租户在职 `tenant_owner` ID，`visibilityScope` 为门店共享或租户共享）。

---

### P0-2：工作台 `lead_handoff` 缺少 `card/state_updated` 同步与回放补丁（违反 AC-05 ④）

- **优先级**：P0（阻断）
- **证据**：
  - PRD 验收标准：`PRD.md §9 AC-05 ④` 要求「刷新页面后卡片回放终态一致，不复活已执行按钮」。
  - 方案位置：`TECH_DESIGN.md §2.3.2 / §2.3.5`、`CODE_DESIGN.md §5 / §6`。
  - 真实源码核查：
    - `packages/shared/src/agent-durable.ts:373-383` 的 `CardStateEventKind` 不包含 `'lead_handoff'`；
    - `packages/agent-runtime/src/core/session-format.ts:397-410` 的 `projectDisplayMessages` 在回放 `card/state_updated` 时**仅处理 `media_generation`**；
    - `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts:227-260` 的 `applyCardStateEvent` 尚未处理 `lead_handoff`；
    - 方案中 `POST /api/v1/merchant/leads/:leadId/handoff`（承接 `DIRECT_API: lead.retry_handoff`）与 `turn-poller.ts` 终态回调均未向原总管家 `sourceSessionId` 落盘 `card/state_updated` 事件。
- **触发条件与影响**：商家在工作台对降级态 `lead_handoff` 卡点击「重试交接」成功，或正常派发后目标数字员工执行完成，只要刷新页面（或另一端打开同会话），卡片都会回放为最初的 `DEGRADED`（复活「重试交接」按钮）或永久停留在 `DISPATCHED`。
- **可执行修正**：
  1. 在 `CardStateEventKind` 新增 `'lead_handoff'`，定义 `leadHandoffPatch`（含 `status`、`handoffId`、`degradedReasonZh`、`degradedCode`、`canRetry`、`summary`），卡片以 `cardRefId`（如 `lead_handoff:${leadId}:${surfaceId}` 或 `handoffId`）作为稳定 `refId`（降级态无 `handoffId` 时仍可精确定位）；
  2. `POST /api/v1/merchant/leads/:leadId/handoff` 接收可选 `sourceSessionId` / `cardRefId`，重试成功后同事务写入 `card/state_updated` 并发布 `agentSessionCommittedChannel`；`turn-poller.ts` 在 `handoffRow.sourceSessionId` 非空时同步写 `card/state_updated`；
  3. 同步在 `session-format.ts`（历史回放）与 `workbench-sse-reducer.ts`（实时 SSE）补齐 `lead_handoff` 原地合并逻辑，并补充刷新回放单测/集成测试。

---

### P0-3：`resolveLeadAndRoute` 交接路由优先级写反

- **优先级**：P0（阻断）
- **证据**：
  - 方案位置：`CODE_DESIGN.md:483`：
    `// 1. 读取线索 + 解析路由目标员工（归因规则默认员工 > 门店路由配置 > 租户默认路由配置 > 显式入参）`
  - 需求依据：`PRD.md FR-05 / FR-08 / AC-05`（支持用户在 `/crm` 或对话流中显式指定目标数字员工）。
- **触发条件与影响**：租户配置了默认承接数字员工后，老板/店长在 `/crm` 手动选择其他数字员工或在工作台要求「把李先生交接给某数字员工」时，显式入参会被默认配置静默覆盖。
- **可执行修正**：明确修正为 **`显式入参 input.targetAgentCode > 归因规则默认员工 > 门店路由配置 > 租户默认路由配置`**，并同步更新 `TECH_DESIGN.md §2.3.1` 与 `CODE_DESIGN.md §4`。

---

### P1-1：960 交接单 24h 超时 `EXPIRED` 未同步回写 `leads.handoff_state`

- **优先级**：P1（重要）
- **证据**：
  - 真实源码：`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts:621-635` 会周期扫描并将超期 24h 的 `agent_handoffs` 置为 `EXPIRED`。
  - 方案位置：`TECH_DESIGN.md §2.3.2 / §2.3.4` 仅处理了 `turn-poller.ts` 的终态回调，遗漏了超时扫表路径。
- **触发条件与影响**：目标数字员工后台会话因异常长时间未完成触发 24h 过期后，`agent_handoffs.status` 变为 `EXPIRED`，但 `leads.handoff_state` 永久卡在 `DISPATCHED`，一线无法触发一键重派。
- **可执行修正**：在 `agent-wait-deadline-sweep.handler.ts` 标记 `EXPIRED` 成功后，若 `h.handoffType === 'LEAD_TRANSFER' && h.leadId`，同事务将对应线索 `handoff_state` 置为 `DEGRADED`（`handoff_degraded_code = 'HANDOFF_FAILED'`，中文原因「交接超时未完成，请一键重试」），并追加 `HANDOFF_DEGRADED` 活动记录。

---

### P1-2：后台降级播报去重与防漏单巡检并发锁/多租户阈值细节缺失

- **优先级**：P1（重要）
- **证据**：
  - `PRD.md FR-09` 要求后台降级播报「同线索同原因去重」，但 `TECH_DESIGN.md §2.1.1 / §2.3.4` 仅设计了 `sla_alerted_at` 与 `followup_alerted_at`，未设计后台降级播报去重机制；
  - `TECH_DESIGN.md §2.3.4` 未说明 `lead-sla-sweep.handler.ts` 在多实例 `job-worker` 下的分布式锁防重入，也未说明按租户/门店动态 `high_intent_sla_minutes` / `normal_sla_minutes` 过滤的具体查询策略（避免对每个租户逐条全表扫或用硬编码常量代替租户配置）。
- **可执行修正**：
  1. 后台降级播报增加 Redis 24h 去重键 `ls:{tenantId}:lead:degraded_alert:{leadId}:{code}`（或在 `leads` 增加 `handoff_degraded_alerted_at` 并在重派成功时清零）；
  2. `lead-sla-sweep.handler.ts` 显式复用 `@lingshu/redis` 的 `withLock` 防多实例并发重扫；
  3. 明确扫表两段查询：先用 `idx_leads_sla_scan` 按全局最小 SLA 候选拉取待检 `tenantId` 集合（或批量拉取 `lead_routing_configs` 映射表），再逐租户在 `withTenantTransaction` 内按该租户/门店配置的精确分钟数判定并批量写 `proactive_broadcast_items`（确保通过 `ProactiveBriefPropsSchema` 校验，补齐必填 `timestampLabel`）。

---

### P1-3：包依赖方向反转未显式声明 & `sys_nav` 深链注册遗漏 `/crm`

- **优先级**：P1（重要）
- **证据**：
  - 真实源码 `packages/agent-runtime/package.json:22` 依赖 `@lingshu/core-domains`，而 `packages/core-domains/package.json` 不依赖 `@lingshu/agent-runtime`。`CODE_DESIGN.md:517` 直接调用 `deps.agentHandoffService.initiateLeadHandoff` 却未在 `packages/core-domains/src/lead/ports.ts` 定义反转 Port 接口，且 `T3` 变更文件清单漏列 `packages/core-domains/package.json`（需新增 `"./lead"` export）；
  - 真实源码 `packages/shared/src/system-capability-pack.ts:76-96` 维护了 `MERCHANT_DEEP_LINK_REGISTRY`（供总管家 `sys_nav` 深链直达卡片使用），`T1` 仅登记了 `ALLOWED_MERCHANT_ROUTE_PREFIXES` 的 `'/crm'`，未同步登记 `crm_leads` 深链项。
- **可执行修正**：
  1. 在 `packages/core-domains/src/lead/ports.ts` 定义 `LeadAgentHandoffExecutorPort`，由 `apps/api` 与 `apps/agent-worker` 在装配期注入 `AgentHandoffService` 实现，彻底避免 workspace 循环依赖；`T3` 补列 `packages/core-domains/package.json`；
  2. 在 `T1` 同步将 `crm_leads`（`routePath: '/crm'`、`requiredPermissions: ['lead.view']`、`allowedQueryKeys: ['leadId', 'status']`）登记至 `MERCHANT_DEEP_LINK_REGISTRY`。

---

### P2 建议与已核实决策

- **P2-1（MVP 减法）**：`TECH_DESIGN.md §1.3 D5` 引入 `LeadDomainEventBus` 同时承载 `lead/captured` 与 `lead/status_changed`。建议 `LeadIngestService` 事务提交后**直接调用** `HandoffBusPort.dispatchLeadHandoff`（避免绕经事件总线再触发交接导致结果回传链路绕远或双触发），`LeadDomainEventBus` 仅用于向外部订阅方广播 `lead/captured` 与 `lead/status_changed` 通知。
- **P2-2（UI 交互细节）**：PRD `UI-01` 要求推进 `WON` 时展示「3 个历史常见客单价快捷胶囊」，方案未说明数据来源。建议采用最小实现：列表/详情加载时附带或按需读取当前租户最近成交记录中去重后的 Top 3 金额（无历史成交时隐藏快捷胶囊），无需新增独立统计接口或表。
- **D3 决策核查（通过）**：已检索全仓 `agentSessionRepository.listVisible` 仅在 `apps/api/src/modules/agent/agent-session.service.ts:243` 被工作台日常会话列表调用，960 交接详情与管理端观测均不依赖 `listVisible`。默认过滤 `spawnSource = 'HANDOFF'` 安全可行，实施 `T2` 时跑全量 960 回归测试兜底即可。
- **迁移序号核查（通过）**：已核实 `packages/db/migrations/` 最新迁移为 `0043_proactive_routines_and_broadcasts.sql`，方案使用 `0044_lead_pool_and_handoff_bus.sql` 无冲突。
- **权限包与 946 表结构核查（通过）**：`packages/shared/src/permissions.ts` 已内置 `lead.view` / `lead.follow` / `lead.handoff` 且 `store_operator` 默认不含 `lead.handoff`；`packages/db/src/schema/proactive-routine.ts:119` 确认 `proactive_broadcast_items.routine_id` 可空且 `broadcastKind` 已含 `'THRESHOLD_ALERT'`，可直接复用。

---

## 4. UI 门禁核查（对照 `lingshu-ui-ux/SKILL.md`）

| 核查项 | 结论 | 说明 |
| --- | --- | --- |
| 零紫色 / 三层 Token / U4 仅布局类 | 通过 | 方案明确 `apps/web-merchant` 仅布局类、零原生 HTML 表单控件、白底表头与无灰块 `MetricCapsule` |
| 容器选型（零 `Drawer`） | 通过 | 线索详情、渠道复盘、录入/导入、归因与交接设置均采用固定视口居中 `Modal`，删除规则走 `AlertDialog` |
| 可读名称优先（无裸 ID） | 通过 | `leads` 冗余 `source_object_name`，列表与卡片均以客户称呼/渠道名/员工可读名为主展示 |
| A2UI 五类动作与 U5/U7/U8 | 通过（二轮收口） | `lead_handoff` 动作收口在 `INSPECT_NAV` / `DIRECT_API` / `LOCAL_UI` 并登记画廊 `registry.ts`；首轮 **P0-2** 的 `card/state_updated` 刷新回放闭环已于二轮复评确认补齐 |

---

## 5. 改动范围分级（本次必须补齐 / 可简化延后 / 保持现状）

- **本次必须补齐（修订方案后再进入编码）**：
  - 解决 **P0-1**（独立 `initiateLeadHandoff` + 可空契约同步 + 后台 `AUTO_CAPTURE` 上下文用户兜底）；
  - 解决 **P0-2**（`lead_handoff` 的 `card/state_updated` 落盘、SSE 与历史回放全链路）；
  - 解决 **P0-3**（修正交接路由优先级：显式入参最优先）；
  - 落定 **P1-1 ~ P1-3**（960 过期同步降级、降级播报去重与 SLA 巡检锁、依赖反转 Port 与 `sys_nav` 注册）。
- **可以简化或延后**：
  - `LeadDomainEventBus` 仅做进程内广播通知，不引入跨进程 MQ；`lead/captured` 由 `LeadIngestService` 直调 `HandoffBusPort`（P2-1）；
  - `WON` 快捷客单价胶囊复用已有成交记录去重取前 3，不新建统计聚合接口（P2-2）。
- **保持现状**：
  - 核心 5 表结构与部分唯一索引设计（D4）、`sla_alerted_at` / `followup_alerted_at` 落库冷却（D7）、`listVisible` 默认过滤 `HANDOFF`（D3）、复用 946 播报收件箱与 5 类 A2UI 动作框架。

---

## 6. 业务测试缺口提示

当前方案的真机集成测试计划（`T3`/`T4`/`T5`）需额外补充以下 4 个高风险验收用例（可在修订方案后同步纳入实施或业务测试计划）：
1. 后台 `AUTO_CAPTURE` 无 `sourceSessionId` 交接后，调用 `getHandoffView` 与管理端会话观测不报错；
2. 工作台 `sys_lead_handoff` 命中余额不足吐出降级卡 → 点击 `lead.retry_handoff` 成功后**刷新页面**，验证卡片终态收敛且不复活重试按钮（AC-05 ④）；
3. 显式指定目标员工（与租户默认路由不同）发起交接，验证命中显式目标而非默认路由；
4. 线索交接单触发 24h `EXPIRED` 扫表后，验证 `leads.handoff_state` 同步降级为 `DEGRADED` 并可一键重派。
