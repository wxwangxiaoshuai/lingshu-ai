# Feature 961 技术方案评审报告（Design Review）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[PRD.md](../spec/PRD.md)（2026-12-13 定稿） | 评审日期：2026-12-13 | 评审模式：MVP + 真实代码核验 + 灵枢 UI 门禁

---

## 1. 总体结论

- **评审结论**：**需要修改**（存在 **3 项 P0 阻断**、**4 项 P1 重要缺口**、**2 项 P2 建议**，均为对照真实代码核实的契约/投影/清理缺口；架构主方向合理，修订上述缺口后即可进入实施）。
- **核心依据**：
  1. **架构方向正确且克制**：零 DDL 迁移、复用 963/962 既有表与索引、事实轨（PG `seq` 带 `id:`）与预览轨（Redis Pub/Sub `:live` 无 `id:`）彻底解耦、网关「先订后追平 + `liveReady` 放行 + 15s keepalive 兜底扫 PG」、共享 50 条窗口投影器及 `@lingshu/ui` 三组件沉淀，均以最小必要复杂度精准覆盖 PRD FR-01 ~ FR-07、BR-01 ~ BR-08 与 UI 门禁（U1–U5 / U7 / U8）。
  2. **三项 P0 缺口会直接导致验收失败**：对照真实源码核验发现，`projectDisplayMessages` 尚未支持 `a2ui/surface` 投影且事件名与实码不符、`ManualReconcileCard` 的 `personalOnly` 权限缺少发起人维度、`LiquidActionProvider` 执行 `DIRECT_API` 时会丢弃 `idempotencyKey`。这三项必须在编码前于方案中修正。
- **本次审查重点与未覆盖范围**：
  - **已核验**：`packages/shared`（A2UI 目录/动作契约、`agent-durable.ts`）、`packages/db`（`agent-durable.ts`、`agent-event.repo.ts`）、`packages/agent-runtime`（`session-format.ts`、`pg-durable-store.adapter.ts`、`executor-facade.ts`、`turn-recovery-signals.ts`）、`apps/api`（`agent-sse-hub.ts`、`agent-session.service.ts`、`agent-turn-control.service.ts`、`agent-reconcile.service.ts`、`agent-hitl.service.ts`、`merchant-agent.routes.ts`）、`apps/agent-worker`（`turn-poller.ts`）、`apps/job-worker`（`agent-wait-deadline-sweep.handler.ts`）、`packages/ui`（`liquid-action-button.tsx`、`a2ui-renderer.tsx`、`a2ui-business-cards.tsx`、`tag.tsx`）、`apps/web-merchant`（`useWorkbenchController.ts`）及全仓旧 `runId`/`resumeRunId` 引用检索。
  - **未覆盖（留待实施/代码评审阶段）**：静态原型 `spec/prototype/index.html` 逐像素对比、`web-design-guidelines` 离线逐行代码审计（待前端代码落地后执行）。

---

## 2. 需求—设计—验证映射核查（摘要）

| 需求 / AC | 方案覆盖位置 | 核验状态 | 备注 |
|---|---|---|---|
| FR-01 / AC-01（Session 双轨 SSE 与短断线追平） | `TECH_DESIGN` §2.3.2, `CODE_DESIGN` §1–§2 | 基本就绪（见 P2-2） | 先订后追平 + `liveReady` + 15s 兜底设计扎实 |
| FR-02 / CHG-02 / AC-02（`snapshot.reset` 与 50 条上翻分页） | `TECH_DESIGN` §2.1.1 / §2.3.1, `CODE_DESIGN` §3 | **有缺口（P1-1）** | 逆序截断边界可能切出无主附属事件 |
| FR-03 / AC-03（多端 100% 实时同步） | `TECH_DESIGN` §2.1.2 / §2.3.3 | **有缺口（P1-3）** | Worker/Job-Worker/Cancel 存在 4 处漏发状态事件 |
| FR-04 / FR-05 / AC-04 ~ AC-06（控制面与排队编辑撤回） | `TECH_DESIGN` §2.3.4 / §2.3.5 | 基本就绪（见 P1-3） | 复用 962 控制面与 409 收敛策略清晰 |
| FR-06 / FR-07 / AC-07（`ManualReconcileCard` 三态、权限与回放） | `TECH_DESIGN` §2.3.2 / §2.3.4, `CODE_DESIGN` §4 | **阻断（P0-1, P0-2, P0-3, P1-2）** | 投影缺失+双卡风险、`personalOnly` 权限失准、`idempotencyKey` 丢失 |
| CHG-01 / BR-08 / AC-10（旧 `runId` 路径彻底清零） | `TECH_DESIGN` §4 / §5 | **有缺口（P1-4）** | 清单漏列多处真实源码与测试引用 |
| NFR-05 / AC-11（UI 门禁 U1–U5 / U7 / U8） | `TECH_DESIGN` §2.3.4, `CODE_DESIGN` §4 | 基本就绪（见 P0-3, P2-1） | 零紫色、零抽屉、禁直调 fetch 与画廊登记均到位 |

---

## 3. 关键发现与改进要求

### P0（阻断：必须在编码前修订方案）

| 编号 | 问题与实码证据 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|
| **P0-1** | **`projectDisplayMessages` 未处理 `a2ui/surface` 事件，且裁决/超时追加新 `surfaceId` 会产生双卡；合规事件名与实码不符**<br>证据：<br>1. `packages/agent-runtime/src/core/session-format.ts#L155-L229` 仅处理 `user/message`、`assistant/message`、`tool/result`、`plugin:lingshu/compliance-annotate`、`plugin:lingshu/hitl-suspended`、`plugin:lingshu/auth-suspended`，**完全忽略 `a2ui/surface`**。<br>2. `packages/agent-runtime/src/core/turn-recovery.ts#L171`、`apps/api/src/modules/agent/agent-reconcile.service.ts#L197`、`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L132,L223` 均以 `eventType: 'a2ui/surface'` 写入 `manual_reconcile` 卡片，且每次调用 `buildManualReconcileA2uiCard`（`turn-recovery-signals.ts#L38`）生成全新 `surfaceId = IdFactory.surface()`。<br>3. `packages/agent-runtime/src/core/types.ts#L180` 与 `engine-helpers.ts#L261` 证实合规事件名为 `plugin:lingshu/compliance-annotate`，而非 `TECH_DESIGN` §2.1.1/§2.1.2/§2.3.1/§2.3.2 写的 `compliance/annotate`。 | 1. 刷新或 `snapshot.reset` 回放时，`manual_reconcile` 卡片完全不渲染（AC-07 直接失败）。<br>2. 若仅简单追加 `a2ui/surface`，裁决或超时后刷新会因不同 `surfaceId` 渲染出两张重复核实卡（一张未决 + 一张已决）。<br>3. 网关若按 `compliance/annotate` 映射将漏发合规批注事件。 | 1. 在 T3（`packages/agent-runtime/src/core/session-format.ts`）明确升级 `projectDisplayMessages`：支持 `a2ui/surface` 挂载至最近一条 `assistant` 消息（无前置消息时独立建占位消息），并对 `manual_reconcile` 按组件 `id`（`reconcile_${entryId}`）做同卡覆盖去重，避免渲染双卡。<br>2. 将方案与网关映射中的 `compliance/annotate` 统一修正为真实事件名 `plugin:lingshu/compliance-annotate`。 |
| **P0-2** | **`ManualReconcileCard` 的 `personalOnly` 权限判定缺少「发起人归属」维度**<br>证据：<br>1. 后端真实守卫 `apps/api/src/modules/agent/agent-turn-control.service.ts#L48-L53`：`personalOnly === true` 时仅允许 `ctx.userId === turn.triggeredBy`。<br>2. `packages/shared/src/a2ui-catalog.ts#L116-L135` 的 `ManualReconcileCardPropsSchema` 未包含 `triggeredBy` 或单卡 `canDecide`。<br>3. `CODE_DESIGN.md#L394` 用 `props.personalOnly && props.canDecide === false`，而 `TECH_DESIGN` §2.3.4 计划由全局 `LiquidActionHostAdapter` 透传 `canDecide`。 | 1. 共享会话中老板查看他人发起的 `personalOnly=true` 卡片时，全局 `canDecide` 为 `true`，按钮未被禁用，点后才被后端 403 拒（违反 AC-07 ①）。<br>2. 运营本人发起 `personalOnly=true` 任务，其全局审批 `canDecide` 为 `false`，自己反而被前端禁用无法核实。 | 在 `ManualReconcileCardPropsSchema` 增加可选 `canDecide?: boolean`（或 `triggeredByUserId?: UserId`），由后端在 `mergeReplayCardStates` 与 SSE `a2ui.surface` 投影阶段按当前请求 `ctx` 与 `turn.triggeredBy` 精确计算（或透传 `triggeredByUserId` 与前端 `currentUserId` 比对），杜绝用全局审批权限替代单卡核实权限。 |
| **P0-3** | **`LiquidActionProvider` 执行 `DIRECT_API` 时丢弃 `idempotencyKey`，且示例绕过 `BusinessCardHost` 的 `allowedActionKinds` 校验**<br>证据：<br>1. `packages/shared/src/agent-durable.ts#L207-L212`：`AgentTurnReconcileBodySchema` 要求 `idempotencyKey` 必填。<br>2. `packages/ui/src/ai/liquid-action-button.tsx#L93-L101`：`case 'DIRECT_API'` 仅调用 `handler(action.payload)`，未透传 `action.idempotencyKey`。<br>3. `CODE_DESIGN.md#L400-L411` 将 `idempotencyKey` 放在顶层而非 `payload`，且直接调 `useLiquidActionDispatch().dispatch`，跳过了 `a2ui-renderer.tsx#L196-L200` 对 `spec.allowedActionKinds` 的检查。 | 宿主 `directApiHandlers['turn.reconcile_decide']` 拿不到卡片生成的 `reconcile_${entryId}_${decision}` 幂等键，将导致接口 400 或破坏重试幂等；绕过 `ctx.dispatch` 会弱化 `allowedActionKinds` 护栏。 | 1. 在 T5 升级 `LiquidActionHostAdapter.directApiHandlers`（`liquid-action-button.tsx#L22,L101`），将 `action.idempotencyKey` 作为第二参数 `{ idempotencyKey }` 透传给 handler（向后兼容现有 handler）。<br>2. `ManualReconcileCard` 接收 `onDispatch`（或直接使用 `ctx.dispatch` / `LiquidActionButton`）确保经过 `allowedActionKinds` 护栏。 |

### P1（重要：须在方案中补齐规则与任务清单）

| 编号 | 问题与实码证据 | 触发条件与影响 | 可执行修正动作 |
|---|---|---|---|
| **P1-1** | **逆序窗口分页 `listRecentWindowBySession` 会在截断边界切出「孤立附属事件」**<br>证据：`CODE_DESIGN.md#L319-L333` 逆序扫描遇第 `targetMessages + 1` 条展示消息即截断返回。但 `plugin:lingshu/compliance-annotate`、`hitl-suspended`、`auth-suspended`、`a2ui/surface` 的 `seq` 均大于所属 `assistant/message`，会先被收入 `collectedDesc`。 | 当第 51 条 `assistant/message(seq=10)` 后紧跟附属事件 `seq=11` 时，当前页首条成为无主事件：`projectDisplayMessages` 会丢弃合规批注或为卡片造出空助手消息，上翻后与原消息拆散（违反 AC-02 / R3）。 | 截断并 `reverse()` 后，弹出头部位于**第一条展示消息之前**的全部附属事件，使 `oldestSeq` 严格对齐到当前窗口第一条展示消息的 `seq`，让这些附属事件随 `beforeSeq = oldestSeq` 上翻与所属消息完整加载。 |
| **P1-2** | **`agent_ledger_entries` 缺 `decidedBy` 列且 `RETRY` 状态复归 `DISPATCHED`，仅凭 ledger 状态无法准确回放核实终态**<br>证据：`packages/db/src/schema/agent-durable.ts#L82-L108` 无 `decidedBy` 字段；`apps/api/src/modules/agent/agent-reconcile.service.ts#L133-L157` 中 `RETRY` 将 `status` 改回 `DISPATCHED`，且 `CONFIRMED_DONE` / `ABORT` 未在 `resultJson` 记录 `decidedBy` 与统一裁决字段。 | 刷新后 `decidedByName` 丢失；且 `RETRY` 后再次执行成功变成 `COMPLETED` 时，单凭 `status` 无法区分原核实决定是 `RETRY` 还是 `CONFIRMED_DONE`。 | 零 DDL：在 `agent-reconcile.service.ts` 与 `agent-wait-deadline-sweep.handler.ts` 写入 `resultJson` 时统一落盘 `reconcileDecision` 与 `reconcileDecidedBy`；`mergeReplayCardStates` 优先以 `resultJson.reconcileDecision`（或最新 `card/state_updated`）+ `userNames` 还原 `resolvedState`。 |
| **P1-3** | **Worker / Job-Worker / Cancel 异步回调存在 4 处状态跃迁漏写 `turn/state_changed` 与 `:committed`**<br>证据：<br>1. `apps/agent-worker/src/turn-poller.ts#L286-L322`（恢复直接挂起/终结）、`#L386-L396`（异常 catch 标 `FAILED`）、`#L422-L433`（`POISON_FAILED`）；且 `RUNNING` 事件应在拿并发槽之后（L198 事务内）写入，避免槽满退回 `QUEUED` 引发抖动。<br>2. `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L76-L138`（`CANCELLING` 30s 超时降级 `NEEDS_RECONCILE` 未将 Turn 置 `WAITING` 且未发 `:committed`）、`#L141-L257`（人工等待超时未发 `turn/state_changed` / `card/state_updated` / `:committed`）、`#L314-L347`（异步/定时到期未发 `:committed`）。<br>3. `apps/api/src/modules/agent/agent-turn-control.service.ts#L281-L324`（`cancelTurn` 异步收到 Hands `CANCELLED`/`ALREADY_COMPLETED` 回执后未发 `turn/state_changed` / `:committed`）。 | 上述异常、超时或取消回执路径下，在线工作台运行条会卡在旧状态（如一直停在 `CANCELLING` 或 `RUNNING`）直至手动刷新（违反 AC-03 / AC-06）。 | 在 T3 与 T4 明确补齐上述 4 处状态跃迁的 `turn/state_changed`（及必要 `card/state_updated`）落库与 `:committed` 发布；同时在 `downgradeHandsEntryToReconcileInTx` 中将 Turn 状态从 `CANCELLING` 明确转为 `WAITING`。 |
| **P1-4** | **旧 `runId` / `resumeRunId` / `activeRunId` 清零任务清单遗漏多处真实文件**<br>证据：全仓检索发现 `TECH_DESIGN` §5 漏列：<br>- `apps/web-merchant/src/api/agent-api.ts#L67`（残留 `activeRunId`）；<br>- `packages/ui/src/ai/a2ui-renderer.test.tsx#L63,L221`、`connector-auth-card.test.tsx#L80`（残留 `resumeRunId`）；<br>- `apps/web-merchant/src/api/sse-stream.test.ts`、`pages/agents/oauth-popup.test.ts`、`pages/agents/ConnectorOAuthCallbackPage.test.tsx`；<br>- `apps/api/test/` 下 3 个集成测试直接引用 `RedisKeys.agentRunStream` / `activeRunId`（删键后必编译失败，T7 不应写「视需要更新」）。<br>另注：`apps/api/src/modules/agent/merchant-agent.routes.ts` 中 `/runs/:runId/cancel` 在 962 已不存在，只需清理前端 `agent-api.ts#cancelRun`。 | 若按原清单实施，将导致单测/集成测试编译失败或 AC-10 全仓检索清零不通过。 | 补全 T5 / T6 / T7 变更文件清单，并修正 §2.1.3 路由表中 `/runs/:runId/cancel` 的现状描述（标注后端已于 962 清理，本次清理前端残留调用）。 |

### P2（建议：低成本收益明确）

| 编号 | 建议与依据 | 收益 |
|---|---|---|
| **P2-1** | **`StatusBadge` 合法 `tone` 不包含 `"amber"`**：`packages/ui/src/tag.tsx#L9-L18` 仅定义 `blue / wathet / turquoise / green / yellow / orange / red / gray`，`CODE_DESIGN.md#L428` 写了 `tone="amber"`。 | 改为 `tone="orange"`，与 PRD UI-01 暖橙语义和真实组件类型一致，避免编译报错。 |
| **P2-2** | **`flushCommittedFromPg` 推进游标应与过滤后的 SSE 帧解耦**：`CODE_DESIGN.md#L255-L263` 仅在映射后的 `batch` 循环内更新 `cursor`，若一批 50 行 PG 事件恰好全被过滤为无外发帧（如内部审计/忽略事件），会提前 `break` 导致后续事件延迟到下一次唤醒。 | 让 `loadEventsAfterSeq` 返回 `{ frames, nextCursor, hasMore }`，按原始 PG 行最大 `seq` 单调推进 `cursor`。 |

---

## 4. 处置划分（必须补齐 / 可删减延后 / 保持现状）

- **本次必须补齐**：P0-1 ~ P0-3（修订 `TECH_DESIGN.md` 与 `CODE_DESIGN.md`）、P1-1 ~ P1-4（补齐窗口截断规则、ledger 回放字段、4 处状态事件发射点与全仓清零清单）。
- **可以删除或延后**：无多余过度设计项（方案已严格遵循 MVP 与零 DDL，无推测性扩展）。
- **保持现状**：双轨 SSE 协议（`id: seq` vs 预览无 `id:`）、`AgentSseStreamHub` 单连接 1000 槽位保护、网关先订后追平 + `liveReady` + 15s keepalive 兜底扫 PG、50 条窗口共享快照投影架构、`@lingshu/ui` 三组件拆分与画廊登记、零历史兼容一次清零策略。

---

## 5. 测试规划与验证缺口

- 现有任务分解已规划真机 PG 16 + Redis 7 集成测试（T4/T7）与前端单测（T5/T6），**无需额外增设独立测试框架**；
- 建议在修订方案后，于 T4/T6 验收用例中显式覆盖本次评审发现的 3 个高危边界：
  1. `manual_reconcile` 生成 → 裁决/超时 → 刷新页面，验证**仅渲染 1 张已收敛卡**且展示操作人姓名（覆盖 P0-1, P1-2）；
  2. 共享会话中老板查看他人 `personalOnly=true` 卡（按钮禁用）与运营查看自己 `personalOnly=true` 卡（可提交且带 `reconcile_${entryId}_${decision}` 幂等键）（覆盖 P0-2, P0-3）；
  3. 逆序分页截断恰好落在 `assistant/message` 与其紧邻 `hitl-suspended`/`compliance-annotate` 之间时，验证两页消息与卡片/批注 100% 完整无分裂（覆盖 P1-1）。
