# PRD：Session 级双轨 SSE 实时流网关与商家端工作台升级（L4）

> 状态：已对齐待评审 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md`
> 有效需求来源：[BRIEF.md](../BRIEF.md)、[durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md)、Feature 962 L3 契约（`packages/shared/src/agent-durable.ts` / `a2ui-catalog.ts` / `a2ui-actions.ts`）、2026-12-13 Stage 0 需求确认

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **短命 `runId` 流容易 410 过期且依赖脆弱的 `nextRunId` 串流**：现有 `/api/v1/merchant/agent/runs/:runId/stream` 基于 900s TTL 的 Redis Stream，长时间审批、休眠重连或切换设备后即触发 410 过期；每次排队接力或审批续跑都要靠 `nextRunId` / `resumeRunId` 重新建连，容易漏帧与状态错位。
  2. **多端/多标签页无法实时一致**：老板在 PC 端与手机端、或多位同店同事同时打开一个共享会话时，另一端发消息、操作审批、暂停或撤回排队，当前页面无法实时感知，必须手动刷新。
  3. **962（L3）运行中控制面与异常核实契约缺少商家端承接**：962 已在后端与 `@lingshu/shared` 落地 `Steer`（句中纠偏）、`Pause / Resume`（暂停/继续）、`Cancel / CANCELLING`（在途写工具安全取消）、排队 `PATCH` 编辑 / `DELETE` 撤回及 `manual_reconcile` 异常核实卡契约，但商家端 `/workbench` 与 `@lingshu/ui` 尚未承接。
  4. **大长会话一次性拉取影响首屏体验**：旧 `getSessionDetail` 一次性投影全部历史消息，随着多轮/跨天 Durable 会话增长，首屏进入与断线恢复时的传输与渲染压力持续增大。
- **目标**：
  - 承接 Feature 963（L1+L2）与 Feature 962（L3），按「**零历史兼容包袱，直接做到最新目标态**」原则，彻底删除旧 `/runs/:runId/stream` 与 `nextRunId` 串流路径，交付 **Session 级双轨 SSE 实时流网关**（PG `seq` 事实轨道 + Redis Pub/Sub 预览轨道），并同步升级 `@lingshu/ui` 与商家端 `/workbench`，实现永不过期追平、多端 100% 画面一致、运行中精细控制、排队原位编辑撤回及六类等待态/异常核实卡原位闭环。
- **成功指标**：
  - 旧 `/runs/:runId/stream`、旧 `/runs/:runId/cancel`、`consumeAgentRunSse`、`nextRunId` / `resumeRunId` 清理率 **100%**；Session 级长连接断线重连零 410 过期。
  - 短暂断线（`lastEventSeq - lastSeq <= 200`）100% 通过 PG `agent_events` 按 `seq` 精确补齐；长断线（缺口 `> 200`）或首次建连 100% 由一帧 `snapshot.reset` 对齐，首屏仅投影最近 50 条消息并支持按 `beforeSeq` 向上无感加载。
  - 双端同时打开同一会话时，发消息、排队编辑/撤回、暂停/继续/取消、审批/授权/核实裁决终态实时同步延迟 **≤ 1s**，零手动刷新。
  - 新增 `@lingshu/ui` 组件 100% 通过 `pnpm check:constraints`（U1–U5 / U7 工作台零抽屉 / U8 A2UI 禁直调网络）与 `web-design-guidelines` 离线逐行审计（0 P0 / 0 P1）。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家老板 / 店长 / 运营 | 在 PC 与手机或双标签页同时打开同一会话，或中途断网/休眠后回到工作台 | 作为商家用户，我希望切回或刷新工作台时永远自动对齐最新对话、流式进度与卡片终态，不再出现流过期报错或双端画面不一致 | FR-01, FR-02, FR-03, CHG-01 |
| US-02 | 商家工作台用户 | 当前 AI 正在执行长任务或等待审批时，顺手交代下一件事，随后想修改或取消这条排队消息 | 作为老板，我希望直接回车把新指令排到下一条队列，并在 AI 开始处理前原地修改文字或一键撤回，无需等当前任务结束 | FR-04, FR-05 |
| US-03 | 商家工作台用户 | AI 正在执行长任务时发现方向需要微调，或临时需要暂停/终止任务 | 作为商家运营，我希望在不打断重来的前提下对当前任务发起「插入纠偏」、或一键「暂停/继续」与安全「停止」，并看清执行端取消确认进度 | FR-04, FR-06, CHG-01 |
| US-04 | 商家老板 / 店长 / 发起人 | 不可逆外部写工具在崩溃或失联后进入 L4 `NEEDS_RECONCILE` 异常核实 | 作为授权人，我希望在对话流原地看到清晰的「异常核实卡」（含动作名称、冻结积分与截止时间），一键选择「确认已生效」「未生效，重试」或「放弃任务」并立即收敛终态 | FR-06, FR-07 |
| US-05 | 商家运营 | AI 派发异步生图/视频生成、桌面端 RPA 发布或定时等待任务 | 作为商家运营，我希望在对话流里清晰看到当前外部执行/等待状态且知道离开页面也会继续，完成后自动汇报结果，界面不堆砌后台任务栏 | FR-06, FR-07 |
| US-06 | 高频重度用户 | 打开包含数百条历史对话的跨天长会话 | 作为高频用户，我希望点开老会话时秒开最近消息并立即可继续对话，向上滚到顶部时再按需加载更早记录 | FR-02, CHG-02 |

---

## 3. 总体业务流程

### BF-01：Session 级双轨 SSE 建连、PG `seq` 追平 / `snapshot.reset` 与预览轨道协同

**参与者与起止**：商家端 `/workbench` ↔ `apps/api`（`AgentSseStreamHub` + 双轨 SSE 网关）↔ PG（`agent_sessions` / `agent_events` / `agent_turns` / `agent_ledger_entries`）& Redis Pub/Sub；起于用户进入会话或断线重连，止于离开会话、切店或会话被删除。

```mermaid
flowchart TD
    A[前端打开会话或断线重连<br/>GET /sessions/:sessionId/stream<br/>带 Last-Event-ID: seq] --> B[权限校验 workspace.chat + 租户/门店归属<br/>申请 Hub 连接配额 超 1000 返 503]
    B --> C[先订阅 Session 级 Redis 频道<br/>事实唤醒 + 预览频道 防追平窗口漏帧]
    C --> D[读 PG agent_sessions.last_event_seq]
    D --> E{无 lastSeq 或<br/>lastEventSeq - lastSeq > 200?}
    E -->|是| F[投影最近 50 条消息 + 活跃/排队 Turn<br/>+ 未决等待项 + hasEarlier/oldestSeq<br/>推 1 帧 snapshot.reset id=snapshotSeq]
    E -->|否| G[从 PG agent_events 分批补读<br/>seq > lastSeq 顺序下发事实事件 id=seq]
    F --> H[进入稳态双轨监听循环]
    G --> H
    H --> I{唤醒来源}
    I -->|事实轨唤醒 PG 新提交| J[按 seq > cursor 读 PG agent_events<br/>单调递增下发 id=seq 永不乱序]
    I -->|预览轨 Redis Pub/Sub| K[直接转发 text.delta / thinking.delta / tool.progress<br/>不带 PG seq 断线不补]
    I -->|15s 无消息| L[下发 : keepalive 心跳]
    J --> H
    K --> H
    L --> H
```

**流程说明**：先订阅 Redis 频道再读 PG 快照/补帧，消除追平与实时切换窗口的漏事件竞态；所有事实事件以 PG `seq` 作为标准 SSE `id:` 字段，预览增量事件不推进 `lastEventSeq` 游标，重连永远以 PG 已提交事实为唯一真源（FR-01、FR-02、FR-03）。

### BF-02：工作台运行中控制面、排队队列与多端实时同步

**参与者与起止**：用户 A（主操作端）与用户 B（同会话另一端/同事端）↔ `apps/api` ↔ PG `agent_turns` ↔ `apps/agent-worker`；起于发消息或点击控制动作，止于 Turn 收敛为终态。

```mermaid
flowchart LR
    A[用户 A 在运行中发送框输入] --> B{当前输入模式}
    B -->|默认: 排入下一条| C[POST /sessions/:id/messages<br/>生成新 QUEUED Turn]
    B -->|切换: 插入纠偏 Steer| D[POST /turns/:turnId/steer<br/>写入 pending_steers_json]
    C --> E[PG 落库并广播会话事实事件]
    D --> E
    F[用户 A 点击排队项编辑/撤回] --> G{PATCH / DELETE 未认领 QUEUED?}
    G -->|200 成功| E
    G -->|409 已被 Worker 认领| H[前端自动收起编辑态 + 轻提示<br/>由 SSE 最新状态对齐]
    I[用户 A 点击暂停/继续/停止] --> J[POST /turns/:turnId/pause or resume or cancel]
    J --> E
    E --> K[A 端与 B 端经 Session SSE<br/>同步更新运行态条、排队条与消息流]
```

**流程说明**：控制面所有写操作均以 PG 状态提交后触发 Session 事实广播，保证多端无需刷新即可同步看到排队队列变化、暂停态、取消核实中（`CANCELLING`）与流式输出（FR-03、FR-04、FR-05）。

### BF-03：异常核实卡（`ManualReconcileCard`）原位三态裁决与冲突收敛

**参与者与起止**：授权人（发起人本人，或同门店老板/店长；`personalOnly=true` 时仅本人）↔ `ManualReconcileCard`（`@lingshu/ui`）↔ 宿主 `LiquidActionDispatcher`（`DIRECT_API: turn.reconcile_decide`）↔ `apps/api`（`POST /turns/:turnId/reconcile/:entryId`）。

```mermaid
flowchart TD
    A[Turn 进入 NEEDS_RECONCILE<br/>对话流原位渲染异常核实卡] --> B{当前用户是否有核实权限?}
    B -->|无权 如 personalOnly 且非本人| B1[按钮禁用 只读展示「仅发起人本人可核实」]
    B -->|有权| C[展示动作名、摘要、冻结积分、截止时间<br/>与可选备注/外部单号折叠区]
    C --> D{用户选择}
    D -->|确认已生效 / 未生效，重试| E[单步触发 DIRECT_API turn.reconcile_decide<br/>附带幂等键]
    D -->|放弃任务| F[弹出轻量 AlertDialog 确认影响<br/>将终止任务并退还冻结积分]
    F -->|确认放弃| E
    F -->|取消| C
    E --> G{接口响应}
    G -->|200 成功| H[卡片原地收敛为终态摘要<br/>其他端同步经 SSE 收敛]
    G -->|409 已被他人处理或已过期| I[不报报错弹窗 自动以最新终态原地收敛<br/>轻提示「该异常核实已由其他端处理」]
    G -->|4xx/5xx 其他异常| J[卡片内原位展示错误原因与重试入口]
```

**流程说明**：`ManualReconcileCard` 严格遵守五类前端动作防漂移契约，不直调网络、不弹 Drawer、不污染审批中心与渐进授权；刷新或重连后通过 PG `resolvedState` 回放保持终态收敛，绝不复活按钮（FR-06、FR-07、BR-05）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 用户打开/切换至某个工作台会话或网络断线重连 | 路径参数 `sessionId`、可选查询参数 `threadId`、请求头 `Last-Event-ID: <seq>`（或查询兜底 `lastEventId`） | 校验登录态、`workspace.chat`（允许冻结租户只读）及租户/门店归属；经 `AgentSseStreamHub` 申请连接槽（超 1000 返 503）；先订阅该 Session 的事实唤醒频道与预览频道，再执行 PG 追平或快照，随后进入双轨转发循环：事实轨严格按 PG `agent_events.seq` 递增下发（`id: <seq>`），预览轨直接转发 `text.delta` / `thinking.delta` / `tool.progress`（不写 PG、不带 PG `seq`）；每 15s 无消息发送 `: keepalive`。 | 建立会话级长连接 SSE；短暂断线无损续传，长连接跨多轮 Turn 持续有效，不再因单轮结束或 900s TTL 断开 | FR-02, FR-03, CHG-01, CHG-03 |
| FR-02 | SSE 首次建连（无 `Last-Event-ID`）、`lastEventSeq - lastSeq > 200`、或前端主动向上滚动到历史顶部 | `sessionId`、`lastSeq`（可选）；向上翻页时传入 `beforeSeq` 与 `limit`（默认 30，上限 50） | 建连时若无 `lastSeq` 或缺口 `> 200`，由网关直接从 PG 投影最新快照并下发 1 帧 `snapshot.reset`（`id: <snapshotSeq>`），包含最近 **50 条**已提交消息投影、当前 Thread 的全部非终态/排队 `turns`、未决等待项（含已合并的 `resolvedState`）、`snapshotSeq`、`oldestSeq` 与 `hasEarlier`；前端向上滚到顶部且 `hasEarlier=true` 时，调用会话消息历史分页接口按 `beforeSeq` 加载更早消息并保持滚动锚点不跳动。 | 大长会话首屏秒开，超长断线一帧无感对齐，历史消息按需上翻 | FR-01, CHG-02 |
| FR-03 | 同一会话在多个浏览器标签页、PC/移动端或多位同店同事端同时打开 | 任一端触发发消息、排队编辑/撤回、Steer/Pause/Resume/Cancel、审批/授权/核实裁决或 Worker 产生预览/提交事件 | 所有已订阅该 `sessionId` 的 SSE 连接均收到一致的事实事件与预览帧；前端控制器统一由 SSE 事件流驱动状态机更新（会话消息、排队条、运行态条、审批/授权/核实卡片终态与侧栏待办角标），彻底消除本地乐观状态与服务端事实分叉。 | 多端画面 100% 实时一致，无需手动刷新；单端断线重连后立即追平 | FR-01, FR-02, FR-04, FR-05, FR-06 |
| FR-04 | 当前会话主 Thread 存在活跃 Turn（`RUNNING` / `WAITING` / `PAUSED` / `CANCELLING`） | 用户操作「暂停」「继续」「停止」按钮，或在发送框切换「排入下一条 / 插入纠偏」模式并提交文本 | 在发送框正上方平滑浮现极轻单行「运行态控制条」（空闲时完全隐藏），展示当前人类可读状态及对应合法动作（`RUNNING`/`WAITING` 展示「暂停」「停止」；`PAUSED` 展示「继续」「停止」；`CANCELLING` 展示「正在确认取消…」且禁用重复停止）。发送框默认回车 = **排入下一条队列**（`POST /sessions/:id/messages`）；点击输入框旁轻量模式切换可切为 **插入纠偏（Steer）**（`POST /turns/:turnId/steer`，带幂等 `steerId`），提交后自动切回默认模式并在运行条下方轻量回显已提交纠偏。 | 用户在不打断重来的前提下可控节奏、可随时纠偏、可安全暂停或取消 | FR-03, FR-05, FR-06 |
| FR-05 | 当前会话主 Thread 存在 1 条及以上未认领的排队 Turn（`status === 'QUEUED'` 且 `SEPARATE_QUEUE`） | 用户点击某排队项的「编辑」（修改文本后保存）或「撤回」 | 在运行态控制条与输入框之间展示紧凑可折叠「排队队列条」（如 `排队中 · 2 条`，展开显示每条首行摘要、附件数及「编辑」「撤回」轻按钮）。点击「编辑」原地切为行内输入框，保存调用 `PATCH /turns/:turnId`；点击「撤回」直接调用 `DELETE /turns/:turnId` 移出队列。若提交瞬间该 Turn 已被 Worker 认领返回 `409`，前端自动退出编辑态并轻提示「该消息已开始处理，如需调整请使用插入纠偏或停止」。 | 老板可快速批量交代后续任务并随时修改/撤回未开始项，零弹窗零打断 | FR-03, FR-04, BR-03 |
| FR-06 | 对话流出现 `MANUAL_RECONCILE`、`ASYNC_TOOL_HANDS`、`SUBAGENT`、`TIMER` 或 `CANCELLING` 状态 | 服务端推送的 `a2ui.surface(manual_reconcile)` 或 Turn/Step 等待态事实事件；用户点击异常核实卡三态按钮 | 1. **异常核实卡（`ManualReconcileCard`）**：在对话流原位渲染动作名称（`toolDisplayName`，禁英文工具名）、事件说明、冻结积分（若有）、截止时间与可折叠「补充说明 / 外部回执号」区；提供三态按钮「确认已生效」「未生效，重试」「放弃任务」，其中「放弃任务」先弹轻量 `AlertDialog` 确认将终止任务并退还冻结积分；提交经 `LiquidActionDispatcher` 走白名单 `DIRECT_API: turn.reconcile_decide`，成功后原地收敛为终态摘要；`personalOnly=true` 且非本人时按钮禁用并提示「仅发起人本人可核实」。<br>2. **非人工等待态与取消核实中**：`ASYNC_TOOL_HANDS` / `SUBAGENT` / `TIMER` 复用竖向步骤轨（`StepRail`）+ 原位轻状态胶囊（如「外部执行中 · 离开页面也会继续」）；`CANCELLING` 原位展示「正在向执行端确认取消状态，最多等待 30 秒…」。 | 6 类等待态与异常核实在对话流内原位闭环，零 ERP 抽屉，刷新不复活 | FR-03, FR-07, BR-05, BR-06 |
| FR-07 | 交付 961 前端共享原语与业务卡片 | `packages/ui/src/ai/` 新增组件与状态矩阵 | 在 `@lingshu/ui` 沉淀并导出 `ManualReconcileCard`（基于 `LiquidSurfaceFrame` + `LiquidActionButton`，登记 `registerA2UIBusinessCard('manual_reconcile', ...)`）、`WorkbenchTurnControlBar`（运行态单行控制条）与 `WorkbenchQueueStrip`（排队原位编辑/撤回条），同步登记至管理端组件画廊 `apps/web-admin/src/gallery/registry.ts` 并补齐单测与键盘可访问性测试。 | 双端统一复用、画廊可实时预览、满足门禁 U1–U5 / U7 / U8 | FR-04, FR-05, FR-06, NFR-05 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 清理旧短命 Run 级 SSE 与串流路径 | 后端路由、SSE 网关、前端 SSE 客户端与工作台控制器 | **原行为**：后端暴露 `GET /api/v1/merchant/agent/runs/:runId/stream`（读 Redis Stream，900s 过期返 410）与 `POST /api/v1/merchant/agent/runs/:runId/cancel`；前端通过 `consumeAgentRunSse` 订阅单次 `runId`，并在 `done.nextRunId` / 审批返回 `resumeRunId` 时重新建连。<br>**本次行为**：彻底删除后端 `/runs/:runId/stream`、旧 Redis Stream 写入/读取网关逻辑与 `/runs/:runId/cancel`，以及前端 `consumeAgentRunSse`、`nextRunId`、`resumeRunId` 与旧 Run 取消调用；全面切换至 Session 级双轨 SSE 与 Turn 级控制面接口。 | 零双轨历史包袱，全链路统一为 Session SSE + Turn 控制面 | FR-01, FR-04 |
| CHG-02 | 会话详情拉取与大长会话向上分页 | `GET /api/v1/merchant/agent/sessions/:sessionId`（及消息分页查询参数 `beforeSeq` / `limit`） | **原行为**：一次性返回整段历史消息与单个 `activeRunId`，不支持向上分页，也不返回排队 `turns`、运行态与异常核实状态。<br>**本次行为**：默认返回最近 50 条投影消息、`hasEarlier` / `oldestSeq` / `lastEventSeq`、当前主 Thread ID、活跃 Turn 摘要（含 `status` / `waitKind` / `pendingSteersCount`）与排队 `queuedTurns` 列表，并支持按 `beforeSeq` 向上分页；移除废弃字段 `activeRunId`。 | 详情快照与 `snapshot.reset` 共享同一套投影结构，支撑长会话流畅加载 | FR-02, FR-04, FR-05 |
| CHG-03 | `apps/agent-worker` 推送流式预览与唤醒网关 | Worker 生成 `thinking.delta` / `text.delta` / `tool.progress` 或向 PG 提交事实事件 | **原行为**：Worker 将每个增量帧与完成帧写入 `ls:{tenantId}:agent:run:{runId}:stream`（Redis Stream，900s TTL）并向 run 级频道发唤醒。<br>**本次行为**：Worker 将预览帧发布到 Session 级 Redis Pub/Sub 频道 `ls:{tenantId}:agent:session:{sessionId}:live`（纯内存广播、不写 PG/Stream）；每当 PG 事务提交新的 `agent_events`（含用户消息、Turn 状态变更、工具步骤、完整回复、A2UI 卡片、审批/授权/核实终态）时，向 `ls:{tenantId}:agent:session:{sessionId}:committed` 发布轻量唤醒信号触发网关按 `seq` 读取 PG 推送。 | 彻底解除 Redis Stream 内存与 TTL 限制，事实轨与预览轨职责彻底解耦 | FR-01, FR-03, CHG-01 |

---

## 5. UI 视觉与交互

### UI-01：商家端工作台双轨实时流、运行态控制条、排队条与异常核实卡

**设计依据与原型**：
- 高保真静态交互原型：[交互原型（workbench）](prototype/index.html)（复用 `mai-specs/_ui/base.css`，支持一键切换 7 种业务与异常状态）
- 宿主视觉真源：`docs/design/lingshu-design-v4.html`、`packages/ui/src/tokens.css`、`.agents/skills/lingshu-ui-ux/SKILL.md`、`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`
- 未核验项：原型使用系统字体栈与示意侧栏，实际落地严格复用 `apps/web-merchant` 既有 `AppShell` 与 `@lingshu/ui` 语义原语。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| **对话流顶部·历史分页锚点** | 新增 | 仅当 `hasEarlier === true` 时在消息流最顶部显示轻量「加载更早消息」/ 滚顶自动触发指示器，加载完成后保持当前可见消息位置不跳动 | FR-02, CHG-02 |
| **对话流内·异常核实卡（`ManualReconcileCard`）** | 新增 | 白底 + `1px outline` + `rounded-lg` + `p-5`（包裹于 `LiquidSurfaceFrame`），顶部暖橙状态胶囊「需人工核实」+ 截止时间（等宽数字）；主体展示业务动作名、核实说明、冻结积分（若有）及可折叠「填写备注或外部单号」；底部唯一操作栏放置「放弃任务」（危险次按钮，点后弹 `AlertDialog`）、「未生效，重试」（次按钮）、「确认已生效」（`variant="primary"` 主按钮）；提交后原地收敛为单行结果摘要 | FR-06, FR-07 |
| **对话流内·非人工等待态与取消确认中** | 变更 | 复用现有 `StepRail` + 轻量原位状态胶囊（如「外部执行中 · 离开页面也会继续」「定时等待中 · 预计 14:30 自动继续」「正在向执行端确认取消，最多 30 秒…」），不增加重型大卡片 | FR-06 |
| **输入框上方·运行态控制条（`WorkbenchTurnControlBar`）** | 新增 | 仅在活跃 Turn 为 `RUNNING` / `WAITING` / `PAUSED` / `CANCELLING` 时平滑浮现（≤ 200ms），空闲时完全隐身；左侧显示极轻呼吸状态点 + 中文状态说明（及已提交纠偏数），右侧提供对应动作按钮（「暂停」/「继续」与「停止」）；网络重连时在左侧平滑切换为「连接已断开，正在自动追平…」 | FR-01, FR-04, FR-07 |
| **输入框上方·排队队列条（`WorkbenchQueueStrip`）** | 新增 | 仅当 `queuedTurns.length > 0` 时展示在控制条与输入框之间，默认紧凑展示首行摘要（超过 2 条可折叠为 `排队中 · N 条`）；每条右侧提供「编辑」「撤回」轻按钮，点「编辑」原地切换行内输入框 + 「保存」「取消」，无弹窗 | FR-05, FR-07 |
| **底部输入框·双模式发送切换** | 变更 | 空闲时与现网完全一致；存在活跃 Turn 时，输入框底部工具栏右侧出现轻量模式切换胶囊「排入下一条（默认） / 插入纠偏」，切至「插入纠偏」后占位符变为「补充要求给当前执行中的任务…」、主按钮文案变为「发送纠偏」，提交一次后自动复位为「排入下一条」 | FR-04 |
| **「放弃任务」二次确认弹窗（`AlertDialog`）** | 新增 | 仅在异常核实卡点击「放弃任务」时弹出居中 `AlertDialog`（严禁 `Drawer`），说明将终止本次任务并退还已冻结的 X 积分，主确认按钮为危险态「确认放弃任务」 | FR-06 |

**状态与反馈**：
- **空闲态**：运行态控制条与排队条均不渲染，画布纯净无额外控件。
- **流式预览与提交态**：预览轨平滑吐字，事实轨落定后自动无缝替换预览缓冲，不出现内容重复或闪烁。
- **断线重连态**：自动指数退避重连（`800ms / 1500ms / 2500ms / 5000ms`），运行条或顶栏极轻提示「连接已断开，正在自动追平…」；若遇 503 或多次失败，展示原因与「重新连接」手动按钮。
- **409 并发冲突态**：排队编辑/撤回 409 自动收起编辑态并轻提示；异常核实卡 409 自动以最新终态收敛并轻提示「该异常核实已由其他端处理」。
- **无权/冻结只读态**：`personalOnly=true` 且非本人时异常核实卡按钮禁用并显示「仅发起人本人可核实」；租户冻结或会话只读时禁止发消息/控制面操作，但 SSE 只读追平与历史浏览保持可用。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **双轨严格边界**：事实轨事件（用户消息、Turn 状态流转、工具步骤完成、完整回复、A2UI 卡片、审批/授权/核实终态、错误终态）100% 写入 PG `agent_events` 并以会话单调递增 `seq` 作为 SSE `id`；预览轨事件（`text.delta`、`thinking.delta`、`tool.progress`）仅走 Redis Pub/Sub 内存广播，严禁写 PG，严禁携带 PG `seq` 污染重连游标。 | FR-01, CHG-03 |
| BR-02 | **`snapshot.reset` 触发阈值与单调去重**：当建连未携带 `Last-Event-ID` 或 `lastEventSeq - lastSeq > 200` 时，网关必须先下发 1 帧 `snapshot.reset`（含最近 50 条投影消息与 `snapshotSeq`），再继续推送 `seq > snapshotSeq` 的增量事实；前端维护 `lastCommittedSeq`，任何 `seq <= lastCommittedSeq` 的重复事实事件必须幂等忽略。 | FR-01, FR-02 |
| BR-03 | **排队编辑与撤回强约束**：仅当 Thread 策略为 `SEPARATE_QUEUE` 且目标 Turn 处于未认领 `QUEUED` 时允许 `PATCH` 编辑；撤回（`DELETE`）同样仅限未认领 `QUEUED`；已被 Worker 认领返回 `409` 时前端必须优雅收敛，禁止弹窗报错或覆盖运行中内容。 | FR-05 |
| BR-04 | **Steer 与排队模式边界**：`Steer` 仅在活跃 Turn 处于 `RUNNING` / `WAITING` / `PAUSED` 时可用，每次提交携带唯一 `steerId` 保证幂等；`WAITING` 下发 `Steer` 仅暂存并在唤醒后下个 Step 消费，不提前打断等待；`CANCELLING` 与终态禁止 `Steer`。 | FR-04 |
| BR-05 | **异常核实卡权限与五类动作防漂移**：`ManualReconcileCard` 归属 `lingshu.business`，动作严格收口于 `DIRECT_API` 白名单键 `turn.reconcile_decide`，不扩展 `HITL_DECISION`，不进入审批中心也不触发渐进授权计数；`personalOnly=true` 时仅发起人本人可提交裁决，其他成员只读；刷新或重连后按 `resolvedState` 保持收敛态，绝不复活按钮。 | FR-06, FR-07 |
| BR-06 | **严禁暴露内部英文枚举与裸 ID**：所有 Turn 状态、Wait 类型、工具步骤名、异常核实动作名在工作台界面必须以人类可读中文展示（复用 `@lingshu/shared` 标签字典与 `toolDisplayName`），严禁展示 `NEEDS_RECONCILE`、`ASYNC_TOOL_HANDS`、`CANCELLING` 或裸 `turnId`/`entryId` 替代业务名称。 | FR-04, FR-06 |
| BR-07 | **多店隔离与防串流**：切换当前门店（`X-Store-Id` 变更）或切换会话时，前端必须立即 `AbortController.abort()` 终止旧 Session SSE 连接并清空预览缓冲，绝不允许旧会话或旧门店的事件串入当前画布。 | FR-01, FR-03 |
| BR-08 | **零历史兼容包袱**：本 Feature 合并后，仓库中严禁保留 `/runs/:runId/stream`、`/runs/:runId/cancel`、`consumeAgentRunSse`、`nextRunId` 与 `resumeRunId` 相关代码或契约字段。 | CHG-01 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **连接保护与单连接复用**：`AgentSseStreamHub` 全进程仅占用 1 条共享 Redis Pub/Sub 连接，单实例活跃 SSE 连接硬上限 `1000`，超限返回 HTTP `503 AGENT_SSE_CAPACITY_EXCEEDED` 且 `retryable: true`。 | 后端单测与真机 Redis 集成测试验证 |
| NFR-02 | **多租户绝对隔离**：Session SSE 订阅、PG `agent_events` 追平、历史分页及 Redis 频道（`ls:{tenantId}:agent:session:{sessionId}:*`）全链路强制校验 `tenantId`（必填显式传参，禁止跨租户订阅或窃听）。 | 后端跨租户隔离集成测试验证 + `pnpm check:constraints`（T1/T2） |
| NFR-03 | **长会话与流式渲染性能**：预览轨 `text.delta` / `thinking.delta` 使用 `requestAnimationFrame` 批合并，历史消息项 `React.memo` 隔离，首屏投影上限 50 条，确保 60fps 流畅滚动不卡顿。 | 前端单测与浏览器走查验证 |
| NFR-04 | **跨端同步时效**：同一会话双端连接时，A 端提交事实事件后 B 端在本地真机环境下 ≤ 1 秒内收到并完成 UI 更新。 | 真机 PG + Redis 集成测试 / 双标签页实操验证 |
| NFR-05 | **UI 工程与可访问性门禁**：全仓通过 `pnpm check:constraints`（零紫色 U1–U3、业务层仅布局类 U4、画廊登记 U5、工作台零抽屉 U7、A2UI 禁直调网络 U8），并通过 `web-design-guidelines` 离线逐行审计（0 P0 / 0 P1，含键盘焦点管理、`aria-live` 状态播报、语义按钮与对比度）。 | `pnpm check:constraints` + `web-design-guidelines` 离线审计报告 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - `@lingshu/shared`：Session 双轨 SSE 事件契约（`snapshot.reset`、事实事件与预览事件类型）、会话详情与历史分页 DTO、Turn/Wait 中文可读标签扩展（FR-01, FR-02, CHG-02）。
  - `apps/api` + `apps/agent-worker`：Session 级双轨 SSE 网关、升级 `AgentSseStreamHub` 支持载荷消息透传与双频道复用、Worker 切换至 Session 级 Redis Pub/Sub 预览与事实唤醒、会话历史按 `beforeSeq` 分页、彻底删除旧 `/runs/:runId/stream` 与 `/runs/:runId/cancel`（FR-01, FR-02, FR-03, CHG-01, CHG-02, CHG-03）。
  - `@lingshu/ui`：新增 `ManualReconcileCard`、`WorkbenchTurnControlBar`、`WorkbenchQueueStrip` 并登记管理端画廊 `/ui-preview`（FR-04, FR-05, FR-06, FR-07）。
  - `apps/web-merchant`：新建 Session 级 SSE 客户端替换 `consumeAgentRunSse`，升级 `useWorkbenchController`、`WorkbenchMessageFeed`、`WorkbenchComposer` 承接双轨流、大长会话上翻、多端同步、运行态控制面、排队原位编辑/撤回、异常核实卡与非人工等待态展示（FR-01 ~ FR-06, CHG-01）。
- **不包含**：
  - Multi-Agent 主/子 Thread 委派（`delegate_to_agent`）、跨会话 Handoff 与 Turn 级 `TaskGraph` 视图（归 Feature 960 L5）。
  - `apps/desktop-agent` 桌面端本地 SQLite 账本与 WSS 客户端实现（独立端交付）。
  - 私域客服端（企微/私信）独立 UI 工作台改造。
  - 管理端回放/观测大盘改版（沿用 963/962 既有数据兼容性）。
- **依赖**：
  - Feature 963（L1+L2：PG 5 新表与 2 表升级、`agent_events.seq`、`agent_turns` 调度底座，已合入 `main`）。
  - Feature 962（L3：统一 Wait/Signal、运行中控制面接口 `steer/pause/resume/cancel/PATCH/DELETE/reconcile`、`ManualReconcileCardPropsSchema` 与 `turn.reconcile_decide` 白名单，须在 961 编码合入前落地）。

---

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态交互原型 | [spec/prototype/index.html](prototype/index.html) | 商家端工作台双轨态、运行控制条、排队编辑撤回、异常核实卡与二次确认交互评审（UI-01） | 已生成，静态演示未接真实接口 |
| RES-02 | 顶层架构基准 | [context/durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md) | L4 双轨 SSE 架构约束与零技术债清理清单 | 已核验 |
| RES-03 | UI 设计真源 | `docs/design/lingshu-design-v4.html`、`packages/ui/src/tokens.css` | 色板、圆角、阴影、零紫色与组件视觉基准 | 已核验 |
| RES-04 | A2UI 防漂移规范 | `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` | 五类动作契约、单卡单态单操作栏、U7/U8 门禁 | 已核验 |
| RES-05 | 962 L3 契约源码 | `packages/shared/src/agent-durable.ts`、`a2ui-catalog.ts`、`a2ui-actions.ts` | `AgentTurnStatus`、`WaitKind`、`ManualReconcileCardProps`、`turn.reconcile_decide` | 已核验 |

### 最终文案（单一真源，与原型逐字一致）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 对话流顶部·有更早历史 | `加载更早消息` / `正在加载更早消息…` | 仅 `hasEarlier === true` 展示 |
| COPY-02 | 运行态控制条·处理中 | `总管家处理中` | 可替换为当前数字员工可读名称 `{agentName}处理中` |
| COPY-03 | 运行态控制条·等待外部执行 | `外部执行中 · 离开页面也会继续` | 适用于 `ASYNC_TOOL_HANDS` / `SUBAGENT` |
| COPY-04 | 运行态控制条·定时等待 | `定时等待中 · 预计 {time} 自动继续` | `{time}` 为东八区 `HH:mm` 等宽数字 |
| COPY-05 | 运行态控制条·等待人工处理 | `等待确认后继续` | 适用于 `HITL_APPROVAL` / `OAUTH_AUTH` / `MANUAL_RECONCILE` |
| COPY-06 | 运行态控制条·已暂停 | `已暂停` | 旁置「继续」「停止」按钮 |
| COPY-07 | 运行态控制条·取消核实中 | `正在向执行端确认取消，最多等待 30 秒…` | 期间禁用重复「停止」按钮 |
| COPY-08 | 运行态控制条·断线自动重连 | `连接已断开，正在自动追平…` | 失败超限后展示 `连接中断，请重新连接` + 「重新连接」按钮 |
| COPY-09 | 运行态控制条·动作按钮 | `暂停` / `继续` / `停止` | 动词简洁明确 |
| COPY-10 | 排队队列条·标题与动作 | `排队中 · {count} 条` / `编辑` / `撤回` / `保存` / `取消` | `{count}` 等宽数字 |
| COPY-11 | 排队编辑/撤回 409 轻提示 | `该消息已开始处理，如需调整请使用插入纠偏或停止` | Toast 轻提示，同步退出编辑态 |
| COPY-12 | 输入框·模式切换胶囊 | `排入下一条` / `插入纠偏` | 仅存在活跃 Turn 时展示；切至纠偏后占位符为 `补充要求给当前执行中的任务…`，提交按钮为 `发送纠偏` |
| COPY-13 | 异常核实卡·标题状态与按钮 | 状态：`需人工核实`；动作：`确认已生效` / `未生效，重试` / `放弃任务` | 截止时间格式：`截止 {MM-DD HH:mm}`（等宽数字）；冻结积分：`冻结 {points} 点`（仅 `> 0` 展示） |
| COPY-14 | 异常核实卡·折叠备注与权限提示 | 折叠入口：`补充说明或外部单号（可选）`；无权提示：`仅发起人本人可核实` | `personalOnly === true` 且非本人时展示无权提示并禁用按钮 |
| COPY-15 | 异常核实卡·放弃任务二次确认 | 标题：`确认放弃本次任务？`；说明：`放弃后将终止当前执行步骤，并退还已冻结的 {points} 点积分（若无冻结则不涉及退还）。该操作不可撤销。`；按钮：`取消` / `确认放弃任务` | `{points}` 为 `heldCreditPoints ?? 0` |
| COPY-16 | 异常核实卡·原地收敛终态 | `已确认生效` / `已安排重试` / `已放弃任务` / `已超时自动放弃` | 后缀可选展示 ` · {decidedByName} · {HH:mm}` |
| COPY-17 | 异常核实卡·409 冲突轻提示 | `该异常核实已由其他端处理` | 同步原地收敛为最新终态 |

### 业务枚举与界面展示映射

| 枚举/字段 | 值 | 显示名/含义 | 展示位置与规则 |
|---|---|---|---|
| `AgentTurnStatus` | `QUEUED` | 排队中 | 排队队列条展示；支持编辑/撤回（限 `SEPARATE_QUEUE`） |
| `AgentTurnStatus` | `RUNNING` | 处理中 | 运行态控制条展示「暂停」「停止」 |
| `AgentTurnStatus` | `WAITING` | 等待中 | 按 `waitKind` 细化展示（COPY-03 / COPY-04 / COPY-05） |
| `AgentTurnStatus` | `PAUSED` | 已暂停 | 运行态控制条展示「继续」「停止」 |
| `AgentTurnStatus` | `CANCELLING` | 正在确认取消 | 运行态控制条展示 COPY-07，禁用重复停止与 Steer |
| `AgentTurnStatus` | `COMPLETED` / `CANCELLED` / `FAILED` | 终态 | 运行态控制条自动收起，结果落入对话流 |
| `ReconcileDecision` | `CONFIRMED_DONE` / `RETRY` / `ABORT` / `EXPIRED` | `已确认生效` / `已安排重试` / `已放弃任务` / `已超时自动放弃` | `ManualReconcileCard` 收敛态展示 |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：Session 级双轨 SSE 建连与短断线 PG `seq` 精确追平
**关联**：FR-01, BR-01, BR-02
- **Given**：会话已存在若干已提交 `agent_events`（最新 `seq = 25`），客户端携带 `Last-Event-ID: 18` 重新订阅 `GET /api/v1/merchant/agent/sessions/:sessionId/stream`。
- **When**：网关受理连接期间，Worker 又向 PG 提交 `seq = 26` 的事实事件并向预览频道广播 `text.delta`。
- **Then**：网关按序补发 `id: 19` 至 `id: 26` 的事实事件（零漏帧、零重复、零 410），并正常透传预览帧（预览帧不带 PG `seq`）；期间 15s 无消息时发送 `: keepalive`。
- **验证方式**：真机 PG 16 + Redis 7 集成测试。

### AC-02：长断线 / 首次建连 `snapshot.reset` 与大长会话向上分页
**关联**：FR-02, CHG-02, BR-02
- **Given**：某会话已累计 260 条已提交消息事件（`lastEventSeq = 320`）。
- **When**：客户端首次建连（无 `Last-Event-ID`）或携带 `Last-Event-ID: 50`（缺口 `270 > 200`）重连；随后用户向上滚到顶部点击/触发加载更早消息。
- **Then**：网关先推送 1 帧 `snapshot.reset`（含最近 50 条投影消息、活跃/排队 Turn、未决等待项、`snapshotSeq = 320`、`hasEarlier = true`、`oldestSeq`），不再逐条回放 270 条历史；用户上翻时按 `beforeSeq = oldestSeq` 分页返回更早消息且列表滚动锚点不跳动。
- **验证方式**：真机 PG + Redis 集成测试 + 前端单测。

### AC-03：双端/多标签页 100% 实时一致同步
**关联**：FR-03, NFR-04
- **Given**：客户端 A 与客户端 B 同时打开同一工作台会话并保持 Session SSE 连接。
- **When**：A 端依次执行发送消息、排队编辑、暂停、继续、以及完成审批或异常核实裁决。
- **Then**：B 端在 ≤ 1 秒内无需刷新页面即同步更新用户消息、排队列表、运行态控制条与卡片终态收敛；A/B 两端呈现完全一致。
- **验证方式**：真机 PG + Redis 双连接集成测试 + 本地双标签页浏览器实操走查。

### AC-04：运行中默认排队与切换「插入纠偏（Steer）」
**关联**：FR-04, BR-04
- **Given**：当前会话存在 `RUNNING` 状态的 Turn。
- **When**：① 用户在底部输入框直接输入文字按回车；② 用户将发送模式切为「插入纠偏」，输入补充要求并点击「发送纠偏」。
- **Then**：① 默认回车调用 `POST /sessions/:id/messages` 生成新的 `QUEUED` Turn 并出现在排队条；② 切为纠偏后占位符与按钮文案切换，提交调用 `POST /turns/:turnId/steer`（带 `steerId`），成功后自动切回默认「排入下一条」模式，Worker 在下个 Step 消费该纠偏。
- **验证方式**：前端单测 + 真机联调验证。

### AC-05：排队队列条原位编辑、撤回与 409 并发收敛
**关联**：FR-05, BR-03
- **Given**：当前会话存在 2 条未认领 `QUEUED` Turn（`SEPARATE_QUEUE`）。
- **When**：① 用户点击第 2 条的「编辑」，原地修改文本并保存；② 用户点击第 1 条的「撤回」；③ 在编辑保存瞬间该 Turn 已被 Worker 认领，后端返回 `409`。
- **Then**：① `PATCH` 成功后队列摘要原地更新且多端同步；② `DELETE` 成功后该项从队列移除；③ 遇 `409` 时前端自动退出编辑态并展示 COPY-11 轻提示，不报错弹窗。
- **验证方式**：前端单测 + 真机 PG 集成测试。

### AC-06：暂停、继续与在途写工具取消（`CANCELLING`）控制流
**关联**：FR-04, FR-06
- **Given**：当前会话存在 `RUNNING` Turn，且包含在途异步写工具。
- **When**：用户依次触发「暂停」「继续」「停止」。
- **Then**：点击「暂停」后运行条变为「已暂停」并展示「继续」；点击「继续」后恢复运行；点击「停止」后若存在在途写工具，运行条进入「正在向执行端确认取消，最多等待 30 秒…」并禁用重复停止，待执行端回报取消或超时降级后自动收敛。
- **验证方式**：前端单测 + 真机集成测试。

### AC-07：异常核实卡（`ManualReconcileCard`）三态裁决、权限隔离、409 与刷新不复活
**关联**：FR-06, FR-07, BR-05, BR-06
- **Given**：对话流收到 `manual_reconcile` A2UI 卡片（含 `toolDisplayName`、`heldCreditPoints`、`deadlineAt`、`personalOnly`）。
- **When**：① 非发起人查看 `personalOnly=true` 的卡片；② 授权人点击「放弃任务」并在 `AlertDialog` 确认；③ 授权人在另一端已处理后再次点击触发 `409`；④ 刷新页面重新进入会话。
- **Then**：① 非发起人按钮禁用且显示「仅发起人本人可核实」；② 确认放弃后走 `DIRECT_API: turn.reconcile_decide` 并原地收敛为「已放弃任务」；③ 遇 `409` 自动以最新终态收敛并轻提示 COPY-17；④ 刷新后卡片保持收敛态，绝不复活按钮，且全程不出现英文工具名或裸 ID。
- **验证方式**：`@lingshu/ui` 组件单测 + 前端工作台单测 + 浏览器走查。

### AC-08：非人工等待态原位感知（无 ERP 噪音）
**关联**：FR-06, BR-06
- **Given**：Turn 进入 `WAITING(ASYNC_TOOL_HANDS)` 或 `WAITING(TIMER)`。
- **When**：用户观察对话流与运行态控制条，并切走页面后再返回。
- **Then**：对话流内通过竖向步骤轨 + 轻状态胶囊展示可读中文进度（COPY-03 / COPY-04），空闲任务结束自动收起；切走再返回后经 Session SSE 自动呈现最新进度或完成结果。
- **验证方式**：前端单测 + 浏览器走查。

### AC-09：连接上限 503 保护、跨租户隔离与切店防串流
**关联**：FR-01, BR-07, NFR-01, NFR-02
- **Given**：`AgentSseStreamHub` 配置上限（如单测设 `maxConnections=2`）；另存在租户 B 会话与多门店会话。
- **When**：① 并发建立第 3 条 SSE 连接；② 租户 A 尝试订阅租户 B 的 `sessionId`；③ 商家在工作台切换门店（`X-Store-Id` 变更）。
- **Then**：① 第 3 条连接直接返回 HTTP `503 AGENT_SSE_CAPACITY_EXCEEDED`，前端展示重连提示与手动重试；② 跨租户订阅返回 `404` 拒绝；③ 切店瞬间旧 SSE 被 `abort`，清空画布并加载新门店会话，零串流。
- **验证方式**：后端真机集成测试 + 前端单测。

### AC-10：旧路径彻底清零验证
**关联**：CHG-01, BR-08
- **Given**：961 代码合入完成。
- **When**：全仓检索 `/runs/:runId/stream`、`/runs/:runId/cancel`、`consumeAgentRunSse`、`nextRunId`、`resumeRunId`。
- **Then**：业务代码（`packages/*`、`apps/*`）中上述旧路径与旧字段引用数为 **0**，且受影响包 `typecheck` / `build` 全绿。
- **验证方式**：静态检索 + 全仓 `typecheck` / `build`。

### AC-11：UI 工程门禁与 `web-design-guidelines` 离线逐行审计
**关联**：FR-07, NFR-05
- **Given**：`@lingshu/ui` 新增组件与 `apps/web-merchant` 工作台改造完成。
- **When**：执行 `pnpm check:constraints`、画廊 `/ui-preview` 渲染核验，并离线直读 `.agents/skills/web-design-guidelines/references/command.md` 对变更前端文件逐行审计。
- **Then**：U1–U5、U7（工作台零抽屉）、U8（A2UI 禁直调网络）及 T1/T2 全部通过；`web-design-guidelines` 审计报告 0 P0 / 0 P1。
- **验证方式**：自动化门禁命令 + 离线逐行审计记录。

---

## 待确认事项

无（Stage 0 五项核心交互与边界决策均已于 2026-12-13 对齐确认）。

---

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 初版定稿（基于 Durable Agent Runtime v2 L4 架构、962 L3 契约与 Stage 0 五项确认） | 全文 |
