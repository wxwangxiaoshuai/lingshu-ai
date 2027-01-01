# agent-runtime、Skill、系统能力与 A2UI 深度 Bug 与技术债分析

> 范围：`packages/agent-runtime/src/**`、`apps/agent-worker/src/**`、`apps/api/src/modules/{agent,capability}/**`、`packages/shared/src/{a2ui*,skill-*,capability*,agent-capability-catalog,hitl-handoff}.ts`、`packages/core-domains/src/agent-ops/agent-skill.service.ts`、`packages/ui/src/ai/**`、`apps/web-merchant/src/pages/{workbench,agents}/**`、`apps/web-admin/src/pages/connectors/PlatformSkill*.tsx`
> 基线：HEAD `27aa475eeb4e375b0a5f3b599ffdc0617c7f553c`（工作区仅含未跟踪 `apps/web-site/public/store*.webp`，与审计域零重叠；昨日 `89b3169` Feature 898 修复已在基线内）
> 日期：2027-01-01 · 请求：用户发起 `/my-analyze-debt` 审查 `agent-runtime`、Skill、系统能力与 A2UI 缺陷及技术债 · 模板：`.agents/skills/my-analyze-debt/assets/templates/DEBT_ANALYSIS.tmpl.md`
> 覆盖：上述四大域核心引擎、调度与耐久恢复、Skill 全链路（前后端与运行期）、19 个系统能力包与治理契约、A2UI 契约/流式解析/UI 组件库/工作台回放、L3 静态门禁
> 未覆盖：未运行本地 PG + Redis 真机集成测试（遵守分析阶段静态取证边界，不修改受审代码或操作共享库）；未逐行审计 `packages/core-domains/src/{geo,viral,legal}` 下游服务内部计费实现

---

## 一、结论与首要行动

本次在最新基线（`HEAD 27aa475`，已包含 Feature 898 修复）上，对 **agent-runtime、Skill、系统能力（System Capabilities / System Packs）与 A2UI** 四大域进行了四路并行深度审计，并由主审对全部 P0 级缺陷逐行源码复核。结论如下：

- **基线健康度**：
  - 全仓 `pnpm check:constraints`（SQL: 76, TS: 2334, UI: 970；30/30 约束测试 + UI 规范校验）全部通过；
  - 多租户显式 `tenantId` 隔离、Redis Key 前缀、PG 租约双验 Fencing、51 张 A2UI 业务卡与 40 个 `DIRECT_API` 白名单 1:1 对齐、U7/U8 红线（工作台零抽屉、A2UI 禁直调网络）均遵守良好；
  - 昨日报告 `docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md` 中的 Skill 后端缺陷（B-06 及 B-18 后端项）已在 `89b3169` 中修复。
- **但已证实存在 10 项 P0 级紧急 Bug（含安全护栏失效、必现崩溃、免费刷付费接口、状态机永久卡死）与 15 项 P1 级高优 Bug**，须立即止血：
  1. **A2UI 安全护栏失效与回放复活（2 项 P0）**：原始 LLM 文本流解析开启 `allowServerBusinessCatalog: true`，可被 Prompt 注入伪造 `lingshu.business` 强事务卡并绕过高危写域拦截；`desktop_execution` 缺失回放收敛，刷新页面后桌面发布审批按钮复活。
  2. **系统能力必现崩溃、免费刷口与 Dry-Run 穿透（3 项 P0）**：`sys_map` 两个核心工具返回 `__a2uiSurfaces` 缺少 `data` 字段，经 `ToolPlane` 必抛 `TypeError` 崩溃且已扣配额；`map_prospect_inspect_store` 直调付费博查搜索零计费零频控；6 个外部写工具在 `ToolSpec` 遗漏 `isWriteExternal: true` 与 `recoveryPolicy`，导致沙箱 Dry-Run 穿透真实外发、崩溃恢复默认重试。
  3. **Agent Runtime 状态机卡死与恢复上下文丢失（4 项 P0）**：取消主 Turn 漏清 `active_turn_id` 且级联取消 `RUNNING` 子 Turn 永久卡死 `CANCELLING`；恢复期无在途账本遇 `cancelRequestedAt` 仍置 `CANCELLING` 卡死；`LLM_STEP` 崩溃恢复写入无 `deadlineAt`/无核实卡的 `NEEDS_RECONCILE` 永久挂死 `WAITING`；任何恢复路径直接覆盖非 `system` 消息，丢失本轮 Layer 5 尾注、预载技能与多模态附件。
  4. **Skill 预载越权（1 项 P0）**：工作台首轮预载 `selectedSkillCodes` 调 `resolveConnectorTools` 而非 `resolveToolsForSkill`，绕过 `requiredTools` 工具级白名单，过度暴露连接器全量工具。
- **系统性技术债共确认 7 项（D-001 ~ D-007）**，核心根因为：治理元数据与执行契约多点手写漂移、Turn 终态/恢复状态机缺少统一收口原语、A2UI 护栏与回放分散维护、Skill 前后端契约未闭环、核心编排文件过度膨胀。
- **首要行动建议**：**推荐优先执行 B（MVP 紧急止血方案）**——立即集中修复全部 10 项 P0 与高危 P1 Bug，并补齐对应单测与真机 PG/Redis 集成回归测试；待核心止血上线稳定后，再按触发条件推进 A（全局最优结构收敛）。

---

## 二、紧急正确性、安全与数据风险 Bug 清单（须优先处置）

> 以下 P0 项均经主审逐行读取源码复核证实，无误报；P1 项附精确文件、符号与行号定位。

### 2.1 P0 级阻断 / 安全 / 崩溃 / 卡死 Bug（10 项）

| 编号 | 所属域 | 精确位置（文件 / 符号 / 行号） | 缺陷机制与真实后果 |
|---|---|---|---|
| **B-01** | **A2UI / 安全** | `packages/agent-runtime/src/adapters/dual-channel-output.ts:39` (`createDualChannelOutputPipeline`)；`packages/shared/src/a2ui-catalog.ts:1018,1031,1046` | 对**原始 LLM 文本流**初始化 `createA2UIMixedStreamParser({ allowServerBusinessCatalog: true })`，使 `validateA2UIMessage` 的 `lingshu.business` 轨道封锁、强事务组件拦截、8 个高危写域黑名单升轨三道闸门同时短路。Prompt 注入可诱导模型伪造 `hitl_approval` / `system_op_confirm` / `deep_link_nav` 等强事务卡并解锁前端 `DIRECT_API` / `HITL_DECISION` / `draft_chat`。 |
| **B-02** | **系统能力 / 崩溃** | `apps/agent-worker/src/system-packs/sys-map.pack.ts:120-128, 212-222` (`map_prospect_search`, `map_poi_competitor_radar`)；`packages/agent-runtime/src/core/tool-plane.ts:365,393`；`compaction.ts:59` | 两工具成功返回 `{ ok: true, ..., __a2uiSurfaces: [...] }` 却缺少 `data` 字段。`ToolPlane` 识别 `__a2uiSurfaces` 后取 `rawResult.data` 得 `undefined`，`JSON.stringify(undefined)` 返回 `undefined`，传入 `redactSensitiveText(undefined)` 必抛 `TypeError`，丢弃已生成卡片并报错，且下游配额已扣减（原单测直调 `tool.execute()` 绕过了 `ToolPlane`）。 |
| **B-03** | **系统能力 / 计费** | `apps/agent-worker/src/system-packs/sys-map.pack.ts:132-176` (`map_prospect_inspect_store`) | 直接调用付费 `deps.webSearchProvider.search(...)`，既未声明 `meterKey: 'tool.web_search.bocha'`，也未接入 `toolBillingGate` / 余额预检与 `maxCallsPerTurn` 频控。LITE 及以上租户可在零积分余额下无限刷爆三方付费搜索接口。 |
| **B-04** | **系统能力 / 安全** | `sys-viral.pack.ts:201-261` (`viral_submit_or_publish`)；`geo-approvals.ts:36-102` (`geo_publish_anchor`, `geo_publish_content`, `geo_batch_syndicate_dispatch`)；`sys-wecom.pack.ts:138-169, 214-249` (`sys_wecom_prepare_channel_code`, `sys_wecom_prepare_handback`) | 以上 6 个外部写工具在 `system-pack-governance.ts` 均标了 `isWriteExternal: true`，但运行时 `ToolSpec` 全部遗漏 `isWriteExternal: true` 与 `recoveryPolicy`。导致 Fork 沙箱 `dryRun` 穿透执行真实外部发布/企微写操作，且崩溃恢复默认按 `SAFE_RETRY` 重试引发重复外发。 |
| **B-05** | **Runtime / 状态机** | `apps/api/src/modules/agent/agent-turn-control.service.ts:411-415, 466` (`cancelTurn`) | ① 取消无在途 Hands 的主 Turn 时，`markCancelled` 后漏调 `agentThreadRepository.updateActiveTurn(tx, ctx.tenantId, threadId, null)`，致 `active_turn_id` 永久悬空，后续 `retryFailedTurn` 永久报 409 `THREAD_BUSY`；② 级联取消 `RUNNING` 的 `SYNC_WAIT` 子 Turn 调 `markCancelling` 清空租约并升 `fencingToken`，子 Worker 静默退出后若无在途 Hands 账本，无人扫超时也无人认领，子 Turn 永久卡死 `CANCELLING`。 |
| **B-06** | **Runtime / 恢复** | `packages/agent-runtime/src/core/turn-recovery.ts:601-608` (`runDeterministicTurnRecovery`)；`apps/agent-worker/src/turn-poller.ts:451-485` | 步骤 4 已确认 `stillWaiting === false`（无任何在途等待账本），遇 `turn.cancelRequestedAt` 仍返回 `{ action: 'SUSPEND_TURN', targetStatus: 'CANCELLING' }` 而非 `TERMINATE_TURN(CANCELLED)`；`turn-poller.ts` 将其落入 `else` 误记为 `HITL_SUSPENDED` + `COMPLETED` 并清空 `activeTurn`，致 Turn 永久卡死 `CANCELLING`。 |
| **B-07** | **Runtime / 恢复** | `packages/agent-runtime/src/core/turn-recovery.ts:522-546` (`runDeterministicTurnRecovery`) | `LLM_STEP` 已派发崩溃接管时，将账本置为 `NEEDS_RECONCILE` 并置 `hasBlockingWaitOrReconcile = true`，但既未写入 `waitKind`/`signalKey`/`deadlineAt`，也未追加 `manual_reconcile` 卡片事件。Turn 落入 `WAITING` 且占住 `activeTurnId`，无超时扫描也无用户裁决入口，会话永久卡死。 |
| **B-08** | **Runtime / 恢复** | `packages/agent-runtime/src/core/engine.ts:352-355` (`executeRun`)；`packages/agent-runtime/src/core/context.ts:88-126` | 任何恢复路径（HITL 审批/OAuth/委派返回/崩溃接管）中，`pluginCtx.loopMessages = [...systemPrefix, ...preRecovered.loopMessages]` 直接覆写全部非 `system` 消息。而 `assembleFiveLayerMessages` 将规划白板锚点、预载技能正文、多模态附件/图片 `nativeParts` 与 `a2uiAction` 全部拼在最后一条 `user` 消息中，恢复后模型瞬间丢失上述全部本轮上下文。 |
| **B-09** | **Skill / 权限** | `packages/agent-runtime/src/core/engine-prepare.ts:852` (`prepareRunContext`)；对照 `step-loop-tools.ts:221-244` | 首轮预载 `selectedSkillCodes` 挂载 `requiredConnectors` 时调用了 `capabilityProvider.resolveConnectorTools(...)` 而非 `resolveToolsForSkill(...)`，完全丢弃了技能配置的 `requiredTools` 工具级白名单，将连接器全量工具（含写/删工具）暴露给模型；同时丢弃了 `missingConnectors`/`blockedByPolicyConnectors` 降级提示。 |
| **B-10** | **A2UI / 回放** | `packages/shared/src/a2ui-catalog.ts:138-155`；`packages/agent-runtime/src/core/session-format.ts:555-600`；`apps/api/src/modules/agent/agent-session-snapshot.service.ts:125-330` | `HITL_CONVERGEABLE_CARD_COMPONENTS` 遗漏 `'desktop_execution'`，`projectDisplayMessages` 遗漏 `desktopPatch`/`desktopAssetSyncPatch`，`mergeReplayCardStates` 未合并 `desktop_execution` 审批与执行终态。刷新页面后已确认/已取消/已完成的桌面发布卡片退回 `AWAITING_CONFIRM`，审批按钮复活。 |

### 2.2 P1 级高优 Bug（15 项）

| 编号 | 所属域 | 精确位置 | 缺陷机制与后果 |
|---|---|---|---|
| **B-11** | **A2UI / 解析** | `packages/shared/src/a2ui-stream-parser.ts:163-173, 144-160` | `flush()` 未重置 `mode = 'TEXT'`，多步推理中若某步出现未闭合 `<a2ui>`，后续全部步骤的正常自然语言正文会被误当 JSONL 解析失败而丢失；且 `A2UI_JSONL` 缓冲无长度上限。 |
| **B-12** | **A2UI / 安全** | `packages/shared/src/a2ui-actions.ts:76-83, 152-154` | `isAllowedMerchantPath` 未拦截 `..` / `%2e%2e` / `\` 路径穿越（`/workbench/../admin` 放行），且 `LiquidActionSpecSchema` 未在 `routePath` 挂 `.refine(isAllowedMerchantPath)`。 |
| **B-13** | **A2UI / 安全** | `packages/shared/src/a2ui-catalog.ts:183-195, 846-862, 886-907` | `A2UI_FORBIDDEN_ACTION_DOMAIN_RE` 仅匹配前缀+分隔符，可被 `publishNow` / `do_publish` / `billingCharge` 绕过；`FORBIDDEN_PRIVILEGE_KEYS` 漏检 `amount_micros`/`hitl_level`/`canDecide`/`resolvedState` 等变体；深度 > 8 递归扫描为 Fail-Open（返回 `null`）。 |
| **B-14** | **A2UI / 体验** | `packages/ui/src/ai/a2ui-renderer.tsx:250-258`；`WorkbenchMessageFeed.tsx:314,329,687` | `A2UISurfaceRenderer` 未感知 `isStreaming`，流式中断/报错或仅收到 `createSurface` 未收到 `updateComponents` 时，卡片永久卡死在 `skeleton` 脉动加载态。 |
| **B-15** | **A2UI / 护栏** | `packages/ui/src/ai/a2ui-renderer.tsx:169-203, 271-288` | `registerA2UIBusinessCard` 声明的 `allowedActionKinds` 仅约束 `ctx.dispatch`，但 50/51 张业务卡直接用 `<LiquidActionButton>` / `useLiquidActionDispatch()` 从外层 `LiquidActionProvider` 取值，完全绕过 `allowedActionKinds` 校验。 |
| **B-16** | **Runtime / 计费** | `packages/agent-runtime/src/core/tool-plane.ts:441-471` (`executeWithBillingAndResilience`) | 工具执行抛异常后的 `catch` 块中，L443 先调用 `await verify()`，若执行期间租约丢失则直接抛 `LeaseError` 跳出 `catch`，跳过 L446-471 的 `releaseHold`，导致积分预冻结泄漏直到 TTL 过期。 |
| **B-17** | **Runtime / 防环** | `packages/agent-runtime/src/adapters/agent-handoff.service.ts:741-747, 775` | `initiateBackgroundOrSessionHandoff` 用 `Math.min(HANDOFF_MAX_HOPS, ...)` 钳制 `hopCount` 并 `.slice(0, 6)` 截断 `visitedAgents`，导致 `validateHandoffGuard` 的最大 5 跳与环路检测门禁形同虚设。 |
| **B-18** | **Runtime / 调度** | `apps/agent-worker/src/turn-poller.ts:646-705` (`executeClaimedTurn`) | ① 槽前异常（`!slotAcquired`）在 L646 直接静默 `return`（无日志、不退回 Turn，干等 30s 租约过期）；② 通用 `catch` 漏调 `agentRunRepository.completeRun`、`deliverChildOutcomeInTx`、`drainAsyncInboxOnParentTurnFinishInTx` 与 `settlementHooks`（致 `agent_runs` 卡 `RUNNING`、父任务干等超时、`agent_handoffs` 卡 `DISPATCHED`）。 |
| **B-19** | **Runtime / SSE** | `apps/api/src/modules/agent/agent-sse-hub.ts:57-77` (`addListener`) | 并发首订同一频道时，连接 A `await pubsub.subscribe` 失败后因 `set` 内已有连接 B 而未清理 `channelListeners` 也未重订阅，产生僵尸频道，导致该会话所有后续连接永久收不到实时推送。 |
| **B-20** | **系统能力 / 装配** | `apps/agent-worker/src/system-packs/index.ts:239` | `assembleWorkerSystemPacks` 装配 `createSysWecomCardBuilders` 时漏传 `assetSearchPort: deps.wecomPackDeps?.assetSearchPort`，导致企微群发/唤醒/朋友圈三张 L2 确认卡的门店实拍预览图恒为空。 |
| **B-21** | **系统能力 / 越权** | `sys-wecom.pack.ts:144-155` (`sys_wecom_prepare_channel_code`)；`geo-approvals.ts:79-102, 199-253` (`geo_batch_syndicate_dispatch`) | 缺少前置门店作用域校验（`storeId` / `isStoreAccessibleForGeo`），允许非老板角色跨门店构造/提交待审批卡。 |
| **B-22** | **系统能力 / 权限** | `sys-kb`/`sys-nav`/`sys-approval`/`sys-store-team`/`sys-agent-ops`/`sys-compliance`/`sys-memory`/`builtin-tools`/`read-attachment.tool`（共 21 个只读工具） | 遗漏 `isReadOnly: true`，在 `READ_ONLY` 岗位绑定与无人值守巡检模式中被 `filterToolsByBindingAccess` / `isAllowedInUnattendedReadOnlyMode` 误杀。 |
| **B-23** | **Skill / 死锁** | `packages/core-domains/src/agent-ops/agent-skill.service.ts:189-198` (`listTenantSkills`)；`TenantSkillModal.tsx:135-156` | ① 商家停用「覆写官方技能」的私有技能后，`listTenantSkills(includeOfficial: true)` 将其丢弃，前端彻底不可见且新建同 code 报 409 形成幽灵死锁；② `TenantSkillModal` 无 `enabled` 开关且编辑保存必传 `assignedAgentCodes: []`，命中后端 L419 校验必报 400 导致停用态私有技能“变砖”。 |
| **B-24** | **Skill / 前端** | `apps/web-merchant/src/pages/agents/SkillsLibraryTab.tsx:161-163`；`apps/web-admin/src/pages/connectors/PlatformSkillModal.tsx:103-118` | ① 商家端技能库计算 `firstConnectableMissing` 漏判 `!isConnectorReady(c)`，已连接器仍错显「去连接」按钮；② 管理端取消勾选连接器时未清理其下属 `requiredTools`，致孤儿工具名入库。 |
| **B-25** | **Skill / HITL** | `apps/agent-worker/src/system-packs/sys-agent-ops.pack.ts:250-303` (`beforeHitlGuard`) | 总管家 `sys_agent_upsert_private_skill` 前置门禁漏检 `locked: true` 平台技能、`enabled: false` 与绑定冲突及不存在的 `skillId`，挂起审批让用户确认后才抛 403/400/404（二次打断）。 |

---

## 三、范围、依据与验证

- **当前约束与决定**：
  - `AGENTS.md`（无状态服务、多租户显式 `tenantId`、逾额预检最前置、A2UI 五类动作防漂移、单文件 ≤ 300 行）
  - `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`（A2UI 双轨安全护栏、5 类动作契约、刷新回放终态收敛）
  - 既有报告 `docs/technical-debt/2026-12-31-model-runtime-connectors-skills-pricing.md`（其 B-06 与 B-18 后端项已由 `89b3169` 修复，本次仅保留残余项与新发现）。
- **代码与历史**：
  - 项目根：`d:\dev\lingshu-ai`，`HEAD 27aa475eeb4e375b0a5f3b599ffdc0617c7f553c`。
  - 工作区未跟踪文件：`apps/web-site/public/store-small.webp`、`apps/web-site/public/store.webp`（与本次分析无关）。
- **已执行检查**：
  - **静态门禁**：`pnpm check:constraints`（目录 `d:\dev\lingshu-ai`，退出码 `0`，30/30 约束测试 + UI 规范校验通过；提示 U6 192 个 UI 文件超 300 行）。
  - **静态取证**：四路并行深度源码审计 + 主审对全部 10 项 P0 缺陷精确代码行号逐一核实。
- **未执行 / 受阻**：
  - 本阶段未执行本地 PG + Redis 真机集成测试（遵守静态审计不改动代码、不操作共享库的边界）；实施修复时须按 `AGENTS.md` 铁律 #3 注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 运行受影响模块测试并补齐负例回归。

---

## 四、已确认技术债（按独立根因合并）

| ID | 根因 / 类别 | 证据定位 | 持续成本与后续变化 | 建议及排序理由 |
|---|---|---|---|---|
| **D-001** | 工具治理元数据与运行时 `ToolSpec` 双点手写漂移（TD-02 / TD-06） | `system-pack-governance.ts` vs `apps/agent-worker/src/system-packs/*.pack.ts`；`tool-plane.ts` `executeTool` vs `executeApprovedTool` (L630-996)；`sys-map.pack.ts` 未标注 `ToolA2uiResultMarker` | 每次新增或调整系统工具（写属性、只读标记、恢复策略、动态报价、A2UI 返回结构）都要人工同步两处以上且无单测断言，已直接引发 B-02/B-04/B-22 与 `executeApprovedTool` 校验缺失 | **立即治理（最高优先）**：加编译期类型约束与全量一致性单测即可彻底阻断漂移 |
| **D-002** | Turn 取消/恢复/异常终态收口分散在多分支，缺少统一状态机收口原语（TD-09） | `agent-turn-control.service.ts:395-475`、`turn-recovery.ts:515-610`、`turn-poller.ts:263-280, 445-490, 560-600, 646-705` | 每次新增等待类型、终态钩子或控制信号，需同步改写 4 处平行收口逻辑，遗漏即产生永久 `CANCELLING`/`WAITING` 死锁或孤儿 `agent_runs`/`agent_handoffs`（直接引发 B-05/B-06/B-07/B-18） | **立即治理（最高优先）**：直接关乎线上会话可用性与死锁恢复 |
| **D-003** | A2UI 安全护栏、增量流约束与回放合并分散在 4 处未共享单一真源（TD-05 / TD-06） | `dual-channel-output.ts:39`、`a2ui-catalog.ts:138-195, 1007`、`session-format.ts:555-600`、`agent-session-snapshot.service.ts:125-330`、`a2ui-renderer.tsx:78-288` | 每次新增 HITL 审批卡或流式动作都要同步更新 4 个文件；前端 `LiquidActionProvider` 绕过 `allowedActionKinds`、多按钮审批卡共享态缺失、`applyPointerValue` 未防原型污染（直接引发 B-01/B-10/B-11/B-12/B-13/B-14/B-15） | **立即治理（最高优先）**：含 P0 安全绕过与 P0 审批复活 |
| **D-004** | Skill 前后端 DTO/校验/展示脱节与运行期重复查库（TD-02 / TD-11） | `engine-prepare.ts:645,779,852`、`agent-skill.service.ts:189-198,260,532`、`merchant-agent-governance.routes.ts:71,86`、`TenantSkillModal.tsx`、`PlatformSkillModal.tsx`、`agent-preset.repo.ts:558-580` | 后端已升级 `locked`/`requiredSystemPacks`/`targetAgentCodes` 与停用规则，但管理端 UI 缺失 3 个字段、商家端表单缺启停开关与字数限制、路由 `10_000` vs Service `8_000`、`removeSkillCodeFromVersionsPlatform` 误改 `ARCHIVED` 版本（直接引发 B-09/B-23/B-24/B-25） | **近期治理（高优先）**：影响商家与运营日常配置技能闭环 |
| **D-005** | `agent-hitl.service.ts` 在 PG 事务内高频异步调 `lease.checkpoint('remote')`（TD-11） | `apps/api/src/modules/agent/agent-hitl.service.ts:781-1091`（单事务内 10+ 次 Redis/PG 远程往返） | 持有 `hitl_approvals`/`agent_turns` 行锁期间做多次网络 I/O，违背 `turn-lease.ts` 事务内仅同步校验原则，高并发或 Redis 抖动时放大 PG 连接池耗尽与锁超时风险 | **中期治理（中优先）**：改为事务外远程检查 + 事务内同步资格校验 |
| **D-006** | `system-packs` 错误返回契约与卡片拼装风格分裂（TD-07） | `apps/agent-worker/src/system-packs/*.pack.ts`（混用抛 `AppError` / `{ok:false,error}` / `{ok:false,output}` / `{ok:false,message}`）；`specialist-pack-bindings.test.ts:40` 漏装 `sys_legal` | 新增系统能力包时无统一工具返回工厂，易再次出现缺字段或失败误扣问题 | **随迭代治理（中优先）**：沉淀 `wrapToolA2uiResult` 辅助函数与统一错误规范 |
| **D-007** | 核心编排与审批服务文件严重膨胀（TD-08） | `worker-app.ts` (1926 行)、`agent-session-snapshot.service.ts` (1448 行)、`agent-hitl.service.ts` (1180 行)、`tool-plane.ts` (1013 行)、`engine-prepare.ts` (1000 行)、`agent-handoff.service.ts` (880 行)、`turn-poller.ts` (832 行)、`agent-skill.service.ts` (750 行) | 认知与代码评审负担极高，同一文件内相邻分支容易遗漏防护与收口（是 D-002 反复滋生的温床） | **随迭代渐进拆分**：结合修复按职责拆出子模块，不单开纯搬砖重构 |

---

## 五、待核验与已排除

| 候选 | 当前线索 | 缺失证据 / 排除依据 | 最小补验动作 / 适用边界 |
|---|---|---|---|
| `sys_legal` / `sys_geo` / `sys_viral` 下游 `DOWNSTREAM_SERVICE` 计费最前置性 | 对应 Pack 工具 `meterKey: null`，委托下游域服务计费 | 本次未逐行审计 `packages/core-domains/src/{legal,geo,viral}` 内部调用顺序 | 抽检下游服务确认余额预检早于外部 MCP/LLM 调用且失败 0 扣费 |
| `viral_submit_or_publish` 运营专员权限 | `sys-viral.pack.ts:206` 要求 `content.publish` 且未设 `delegatable: true` | 需产品确认是否允许 `store_operator` 在对话流发起追爆发布审批 | 与业务确认后决定是否加 `delegatable: true` |
| `circuit-breaker.ts:90-107` 非 JSON 兜底 | `assertNotCircuitOpen` 未包 `try/catch` | 仅运维手工写入非法 Redis 值时触发 | 顺手补充 `try/catch` 降级熔断 |
| 存量库旧非法 Skill 分类脏数据 | Feature 898 修复 B-06 前可能已写入旧分类 | 需查实际环境 DB | 查 `SELECT id, skill_code, category FROM agent_skills WHERE scope='TENANT' AND category NOT IN (...)` |
| `HitlApprovalCard` 409 冲突短暂闪红错 | `useWorkbenchController.ts:1233-1241` 409 后仍 `throw err` | 需确认 UX 预期是否改为中性同步提示 | 复现 409 冲突确认交互表现 |

---

## 六、解决方案比较

> 治理目标与关联发现：彻底消除 10 项 P0 + 15 项 P1 紧急 Bug，并根治或收口 D-001 ~ D-007 持续成本债务；保持现有对外 API 契约、多租户隔离、计费精度与 U1–U8 门禁 100% 兼容。

| 比较项 | A · 全局最优方案（根治 + 架构收敛） | B · MVP 方案（立即止血 + 关键防回归门禁） |
|---|---|---|
| **设计与关键动作** | 在完成全部 P0/P1 修复的基础上：① 将 `system-pack-governance` 与 `ToolSpec` 合并为单一定义源或编译期强制绑定；② 抽离统一的 `TurnLifecycleFinalizer` 收口 `cancelTurn`/`turn-recovery`/`turn-poller` 全部终态；③ 重构 A2UI 增量校验与回放管道（统一卡片回放注册表 + `LiquidActionProvider` 作用域拦截 + 原型污染防御）；④ 补全管理端/商家端 Skill 完整表单并拆分 `worker-app`/`agent-hitl`/`agent-session-snapshot` 等超大文件，同时消除 `agent-hitl` 事务内远程 checkpoint。 | **聚焦立即修复全部 10 项 P0 + 高危 P1 Bug，补齐防回归单测与真机集成测试**：① A2UI 关掉 `allowServerBusinessCatalog`、补 `desktop_execution` 回放、修 `flush()`/白名单/黑名单/骨架态/`allowedActionKinds`；② 系统能力修 `sys_map` `data` 包装与 `inspect_store` 计费、补 6 个写工具 `isWriteExternal`/`recoveryPolicy`、补 `assetSearchPort`/门店校验/21 个 `isReadOnly`、增一条全量治理一致性单测；③ Runtime 修 4 处状态机与恢复上下文覆写、修 `tool-plane` catch 退费顺序与 `handoff` 防环与 `sse-hub` 竞态；④ Skill 预载改走 `resolveToolsForSkill`、修停用态覆写技能可见性与编辑变砖、修前端两处 Bug 与 `beforeHitlGuard`。 |
| **改动与影响面** | 触及 40+ 核心文件与前后端多项结构重构；需全面验证所有 Agent 回归流与多模块接口。非目标：不改 DB 表结构、不改计价算法。 | 精准触及 ~25 个直接缺陷文件 + 对应单测/集成测试；零破坏性 API 变更，不拆大文件、不动 `agent-hitl` 事务重构。 |
| **收益、代价与风险** | 长期彻底消除 D-001~D-007；但周期长、单次改动面过大、在 P0 未止血前引入较高回归风险。 | 极快清零全部 10 项 P0 + 15 项 P1 生产隐患，同时用全量一致性单测兜底 D-001；改动聚焦、回归风险低、可分 4 个独立模块并行验证交付。 |
| **实施、验证与回滚** | 须拆为 2 阶段（先跑 B 的全部止血任务 T1–T4，再做 T5–T7 结构重构与拆分）；按阶段跑 `pnpm check:constraints` + 受影响包单测 + 真机 PG/Redis 集成测试。 | 按 4 个模块（T1 A2UI、T2 系统能力、T3 Runtime、T4 Skill）直接实施修复，逐模块运行单元测试 + 真机 PG/Redis 集成测试 + `pnpm check:constraints`；无危险回滚点（安全/状态机修复仅前滚）。 |
| **剩余债务与演进** | 剩余仅下游 `core-domains/{legal,geo,viral}` 计费抽检。 | 保留 D-005（`agent-hitl` 事务内远程 checkpoint）、D-006（错误格式统一）、D-007（超大文件拆分）及管理端 Skill 3 个缺失配置字段（TD-S1）；**演进到 A 的触发条件**：下次修改 `agent-hitl` / `worker-app` 核心编排或运营提出后台维护 `locked`/`requiredSystemPacks`/`targetAgentCodes` 需求时立项收敛。 |

**推荐**：**强烈推荐 B（MVP 紧急止血 + 关键防回归门禁）**。理由：当前存在 10 项确凿的 P0 级安全绕过、必现崩溃、免费刷口与状态机死锁，必须以最短路径、最低回归风险立即修复并跑通真机验证；用自动化一致性单测即可先锁住最致命的元数据漂移，避免在止血窗口混入大面积文件拆分拉长交付周期。

---

## 七、有限偿债任务

### T1：A2UI 安全护栏、流式解析与回放终态修复（共用 / B 必选）
- **关联发现**：B-01、B-10、B-11、B-12、B-13、B-14、B-15、D-003
- **范围与非目标**：`dual-channel-output.ts`、`a2ui-stream-parser.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`、`session-format.ts`、`agent-session-snapshot.service.ts`、`a2ui-renderer.tsx`、`WorkbenchMessageFeed.tsx` 及对应单测；不重写全部 51 张业务卡内部 UI。
- **动作与依赖**：① `dual-channel-output.ts:39` 改为 `allowServerBusinessCatalog: false`；② `HITL_CONVERGEABLE_CARD_COMPONENTS`、`session-format.ts`、`agent-session-snapshot.service.ts` 补齐 `desktop_execution` 与 `desktop_asset_sync_card` 回放收敛；③ `a2ui-stream-parser.ts` `flush()` 重置 `mode = 'TEXT'` 并加 JSONL 缓冲上限；④ 加固 `isAllowedMerchantPath` 路径规范化与 `evaluateA2UIActionGuard` 词边界/蛇形键/深度 Fail-Closed；⑤ `A2UISurfaceRenderer` 支持 `isStreaming` 退出永久骨架、`BusinessCardHost` 嵌套受控 `LiquidActionProvider` 强制执行 `allowedActionKinds`；⑥ `applyPointerValue`/`resolveJsonPointer` 拦截原型污染键。
- **验证与退出**：新增各缺陷负例单测，通过 `packages/shared`、`packages/ui`、`packages/agent-runtime` 单测与 `pnpm check:constraints`。

### T2：系统能力崩溃、计费漏洞、Dry-Run 穿透与权限修复（共用 / B 必选）
- **关联发现**：B-02、B-03、B-04、B-20、B-21、B-22、D-001
- **范围与非目标**：`sys-map.pack.ts`、`sys-viral.pack.ts`、`geo-approvals.ts`、`sys-wecom.pack.ts`、`system-packs/index.ts`、21 个只读工具文件及一致性单测；不重写下游 `core-domains` 服务。
- **动作与依赖**：① 封装/补齐 `sys-map.pack.ts` 两工具返回结构 `{ data: ..., __a2uiSurfaces: [...] } satisfies ToolA2uiResultMarker`（并顺修 `sys-geo.pack.ts` `summary` 进 `data`）；② `map_prospect_inspect_store` 补 `meterKey: 'tool.web_search.bocha'`、`freeOnFailure: true`、`maxCallsPerTurn: 3`；③ 为 6 个外部写工具补 `isWriteExternal: true` 与 `recoveryPolicy: 'MANUAL_RECONCILE'`；④ `system-packs/index.ts:239` 补传 `assetSearchPort`；⑤ `sys_wecom_prepare_channel_code` 与 `geo_batch_syndicate_dispatch` 补门店作用域校验；⑥ 为 21 个只读工具补 `isReadOnly: true`；⑦ 新增全量 `ALL_SYSTEM_PACK_GOVERNANCE_SPECS` vs 实际 `ToolSpec` 一致性断言测试，并把 `sys_legal` 纳入 `specialist-pack-bindings.test.ts`。
- **验证与退出**：新增经过 `ToolPlane.executeTool` 的 `sys_map` 回归测试与治理一致性测试，全部通过。

### T3：Agent Runtime 状态机死锁、恢复上下文丢失与计费退费修复（共用 / B 必选）
- **关联发现**：B-05、B-06、B-07、B-08、B-16、B-17、B-18、B-19、D-002
- **范围与非目标**：`agent-turn-control.service.ts`、`turn-recovery.ts`、`turn-poller.ts`、`engine.ts`、`tool-plane.ts`、`agent-handoff.service.ts`、`agent-sse-hub.ts` 及真机 PG/Redis 集成测试；不拆分超大文件、不改 `agent-hitl.service.ts` 事务结构。
- **动作与依赖**：① `cancelTurn` 取消主 Turn 时补 `updateActiveTurn(..., null)`，级联取消 `RUNNING` 子 Turn 时区分无在途账本直接 `markCancelled` 或统一补 `cancel_verify` 兜底 deadline；② `turn-recovery.ts` 无在途账本遇 `cancelRequestedAt` 返回 `TERMINATE_TURN(CANCELLED)`；③ `LLM_STEP` 崩溃进入 `NEEDS_RECONCILE` 时补齐 `waitKind`/`signalKey`/`deadlineAt` 并落盘 `manual_reconcile` 核实卡片；④ `engine.ts` 恢复合并消息时保留本轮 Layer 5 尾注、预载技能与多模态 `nativeParts`；⑤ `tool-plane.ts` `catch` 块先尽力幂等 `releaseHold` 再判租约，并对齐 `executeApprovedTool` 动态报价/合规/动态连接器校验；⑥ `agent-handoff.service.ts` 移除 `hopCount` 钳制与 `visitedAgents` 截断；⑦ `turn-poller.ts` 修复槽前异常日志/退回及 `catch` 块补全 `completeRun`/`deliverChildOutcome`/`drainAsyncInbox`/`settlementHooks`；⑧ `agent-sse-hub.ts` 串行化首订 Promise 防止僵尸频道。
- **验证与退出**：运行 `packages/agent-runtime`、`apps/agent-worker`、`apps/api` 单测及真机 PG + Redis 集成测试（覆盖取消、恢复、重试、并发 SSE），确认测试数据零残留。

### T4：Skill 预载越权、停用态死锁与前后端缺陷修复（共用 / B 必选）
- **关联发现**：B-09、B-23、B-24、B-25、D-004
- **范围与非目标**：`engine-prepare.ts`、`agent-skill.service.ts`、`merchant-agent-governance.routes.ts`、`sys-agent-ops.pack.ts`、`SkillsLibraryTab.tsx`、`TenantSkillModal.tsx`、`PlatformSkillModal.tsx`、`agent-preset.repo.ts`；暂不新增管理端 3 个缺失配置字段（归入 T6）。
- **动作与依赖**：① `engine-prepare.ts:852` 区分用户显式勾选连接器与技能 `requiredConnectors`，技能维度改走 `resolveToolsForSkill` 并注入缺失/受限降级提示；② `listTenantSkills` 返回独立私有技能列表或保留停用态 `TENANT` 覆写记录避免消失，并在 `TenantSkillModal` 增加 `enabled` 开关、未变更绑定时不误传空数组触发 400；③ 修 `SkillsLibraryTab` `firstConnectableMissing` 漏判 `!isConnectorReady`；④ 修 `PlatformSkillModal` 取消勾选连接器时同步清理下属 `requiredTools`；⑤ `sys-agent-ops.pack.ts` `beforeHitlGuard` 前置校验 `locked`/停用绑定冲突/`skillId` 存在性；⑥ 对齐商家路由正文上限 `8_000`、`agent-preset.repo.ts` 排除 `ARCHIVED` 版本。
- **验证与退出**：运行相关前后端单测与类型检查、`pnpm check:constraints`。

### T5–T7（仅 A 方案扩展任务）
- **T5（仅 A）**：抽离 `TurnLifecycleFinalizer` 统一终态收口并重构 `agent-hitl.service.ts` 消除事务内远程 `lease.checkpoint('remote')`（D-002 / D-005）。
- **T6（仅 A）**：管理端 `AdminSkillDto` 与 `PlatformSkillModal` 补全 `locked` / `requiredSystemPacks` / `targetAgentCodes` 编辑能力，清理 `agentPresetVersionCache` 孤儿键并合并同轮 `resolveForTenant` 重复查库（D-004）。
- **T7（仅 A）**：按职责渐进拆分 `worker-app.ts`、`agent-session-snapshot.service.ts`、`agent-hitl.service.ts`、`tool-plane.ts`（D-007）。

---

## 八、下一步选择

- **A（全局最优）**：执行全部 T1–T7（先完成 10 项 P0 + 15 项 P1 紧急修复，再做结构收敛、事务重构、管理端 Skill 字段补全与核心大文件拆分）。
- **B（MVP 紧急止血，推荐）**：立即执行 T1–T4，优先修复全部 10 项 P0 与 15 项 P1 缺陷并补齐单测、治理一致性断言与真机 PG/Redis 集成测试；结构拆分与管理端增量字段留待后续按触发条件推进。
- **C（暂缓治理 / 先补证）**：暂不改代码，先核验待核验项（`core-domains/{legal,geo,viral}` 下游计费最前置性、存量库旧分类脏数据、运营专员追爆权限）。

选择状态：已选择 A（全局最优，2027-01-01）并已实施结项 · 交付范围：全部 10 项 P0 + 15 项 P1 缺陷修复、终态统一收口（`turn-settlement.helper.ts`）、`agent-hitl.service.ts` 事务去远程 checkpoint、管理端 Skill 完整治理字段补全，已通过 8 包 typecheck、L3 门禁与真机 PG/Redis 集成测试。

---

## 九、复查与知识回流

- **复查触发**：完成 T1–T4 修复并提交后复查；下次修改 `ToolPlane`、`turn-recovery`、A2UI 契约或新增系统能力包时触发复查。
- **授权后回流建议**：
  - 将 `ALL_SYSTEM_PACK_GOVERNANCE_SPECS` vs `ToolSpec` 一致性断言纳入 `apps/agent-worker/src/system-packs/` 常驻单测；
  - 将 `dual-channel-output` 禁用 `allowServerBusinessCatalog` 与 `sys_map` 经 `ToolPlane` 回归测试纳入 CI 必跑单测；
  - 若推进 A 方案，将 `agent-hitl.service.ts` 事务内禁远程 checkpoint 纳入静态检查规则。
- **剩余问题**：下游 `core-domains/{legal,geo,viral}` 计费最前置性与存量库 Skill 旧分类脏数据待后续按需补验。
