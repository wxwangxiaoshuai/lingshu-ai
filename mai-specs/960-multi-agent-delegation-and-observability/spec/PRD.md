# PRD：Multi-Agent 异步委派、事件 Handoff 与 TaskGraph/OTel 观测飞轮（L5）

> 状态：草稿（待评审） | 负责人：wangxing | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md)、[durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md) 及 2026-12-13 产品讨论确认结论

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. Feature 963 / 962 / 961 已完成 Durable Agent Runtime v2 的 L1~L4 底座（PG 五层身份模型、统一执行账本、Wait/Signal 统一挂起、Brain–Hands 物理分离、Session 级双轨 SSE 与工作台升级），但当前仍是单 Thread 串行执行，尚未释放「总管家 + 11 位数字员工」并行协同与跨会话业务移交（如获客官 → 私域销售）能力。
  2. 现有管理端后端（`admin-agent.routes.ts` / `agent-ops.service.ts`）虽已有早期 v1 版 `observability`、`replay`、`fork`、`kill`、`circuit-breaker` 接口雏形，但缺少面向多员工委派树的 TaskGraph 投影、缺少证据固定（Evidence Pinning）导致客诉问题难以零副作用复现、缺少按租户/门店/员工检索会话的入口，且管理端前端尚未接入任何 Agent 观测与回放界面。
  3. 跨 `api → agent-worker → model-runtime → capability-hub → job-worker / desktop-agent` 链路缺少统一的 W3C `traceparent` 与 OTel GenAI 观测打标，难以精确对账 `model_invocation_logs`（955/956）与定位耗时瓶颈；同时也缺少脱敏只读样本导出底座以承接后续评测与 Skill 进化飞轮。
- **目标**：
  1. **商家端多员工协同闭环**：总管家可根据任务特征自动通过 `delegate_to_agent` 发起同步（`SYNC_WAIT`）或异步（`ASYNC_DELEGATE`）子 Thread 委派，在工作台对话流内原位生长「协同任务卡」，子员工触发审批原位浮出、异步回报不打断当前审批。
  2. **跨会话防环交接闭环**：落地 9 态防环跨会话 Handoff（`agent_handoffs`），支持数字员工携带结构化交接单移交目标员工新开会话跟进，商家在对话流内通过「交接回执卡」查阅详情或跳转目标会话（反 ERP 轻量化，不新增商家端交接后台表）。
  3. **管理端观测与确定性排障闭环**：复用并升级已有管理端后端，在 `web-admin`「运营与风控」下交付「Agent 观测与回放」双 Tab 页面（Tab 1 运行监控与熔断、Tab 2 会话回放与沙箱），打通「列表检索 → Turn 级 TaskGraph → 冻结证据快照 → 零副作用 Dry-Run Fork 复现对比 → 导出脱敏样本 / 跳转模型网关 Trace」。
  4. **全链路追踪与进化飞轮底座**：贯通 W3C `traceparent` / OTel GenAI 标准追踪与 `agentTrace` 精确对账；交付强制脱敏的只读 `SessionDatasetExportPort`，并将本期暂缓的高阶 UI 纳入正式演进登记清单。
- **成功指标**：
  - 商家端主/子 Thread 并行委派成功率 ≥ 98%（排除外部第三方与余额不足拦截），单子任务超时/失败不拖垮父 Turn 汇总；
  - 异步委派回报命中父 Thread 审批等待态时，打断审批率为 0%；
  - 管理端 Dry-Run Fork 沙箱 100% 拦截外部写工具与真实计费扣减（零写副作用、零扣费），冻结证据模式下复现输入一致率 100%；
  - 脱敏样本导出对手机号、身份证号、营业执照号、密钥/Token 的掩码覆盖率 100%。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家（老板/店长/运营） | 在工作台下达跨岗位复合指令（如“拆解竞品、出 3 篇小红书图文并安排私域跟进”） | 作为商家，我希望总管家自动调度多位数字员工并行干活，并在对话流一张卡片里看清谁在做什么、结果如何，以便无需自己来回切员工。 | FR-01, FR-02, FR-06, UI-01 |
| US-02 | 商家（老板/店长/运营） | 总管家将耗时任务放后台异步执行，而我当前正在处理审批或继续聊新话题 | 作为商家，我希望后台数字员工做完后自动汇报，但绝不在我审批时突然打断界面，以便安心完成当前确认。 | FR-02, UI-01 |
| US-03 | 商家（老板/店长/运营） | 某位子员工在协同任务中触发对外发布/外呼等 L2/L3 审批 | 作为商家，我希望审批卡直接原位出现在当前主对话流，并在协同卡片对应步骤高亮待确认，以便就地审完继续推进。 | FR-03, UI-01 |
| US-04 | 商家（老板/店长/运营） | 获客数字员工识别出高意向线索，需移交私域销售持续跟进 | 作为商家，我希望系统自动生成结构化交接单并开启跟进会话，我只需在原对话流里点开查看交接详情或一键跳转，以便线索不遗漏且不增加后台操作负担。 | FR-04, FR-05, UI-02 |
| US-05 | 平台运维/研发/运营 | 商家反馈“AI 答错了 / 协同任务卡住 / 扣费异常” | 作为平台运维，我希望按租户、门店、数字员工搜出会话，在同屏看到主/子员工 TaskGraph 任务树、各段耗时与积分、冻结证据快照，并一键在零副作用沙箱里复现对比，以便分钟级定位根因。 | FR-06, FR-07, FR-08, FR-09, FR-10, UI-03 |
| US-06 | 平台运维/值班负责人 | 每日巡检平台 Agent 运行健康度，或某数字员工异常飙升需止血 | 作为平台运维，我希望在监控视图看到核心耗时/成功率/积分浪费率与异常排行，支持一键熔断或强杀卡死运行，并直接下钻到会话回放，以便快速止血。 | FR-11, UI-03 |
| US-07 | AI 产品/算法调优人员 | 收集线上典型 Good/Bad Case（含老板改稿 Diff）做后续评测或 Skill 提炼 | 作为产品/调优人员，我希望从会话回放页一键导出强制脱敏的结构化 JSONL 样本，以便安全复用线上真实案例。 | FR-12, UI-03 |

## 3. 总体业务流程

### BF-01：Session 内主/子 Thread 同步与异步委派闭环

**参与者与起止**：商家（工作台）、总管家（主 Thread）、受托数字员工（子 Thread）、系统 Runtime；从总管家决定调用 `delegate_to_agent` 开始，到父 Thread 完成汇总或异常收敛结束。

```mermaid
flowchart TD
    A["商家下达复合指令"] --> B["总管家决策调用 delegate_to_agent"]
    B --> C{"前置门禁检查：积分余额、套餐并发权益、深度<=2、并发<=5"}
    C -->|不通过| D["快速拦截并返回原位引导（如补充算力积分）"]
    C -->|通过| E["单事务写入 DELEGATION 账本 + 建子 Thread/Turn"]
    E --> F{"委派模式"}
    F -->|SYNC_WAIT 同步等待| G["父 Turn 挂起 WAITING(SUBAGENT)，释放推理槽"]
    G --> H["子 Thread 并行执行（权限严格收窄）"]
    H --> I{"子任务结果（含 JEV 质量快检）"}
    I -->|触发 L2/L3 HITL| J["审批卡原位浮出主对话流，审批后子 Thread 续跑"]
    J --> H
    I -->|全部终态/部分失败或超时| K["唤醒父 Turn 原位汇总；失败子项支持单点重试"]
    F -->|ASYNC_DELEGATE 异步委派| L["父 Turn 先回复商家已安排后台执行"]
    L --> M["子 Thread 后台运行并产出结论与证据"]
    M --> N{"检查父 Thread 当前状态"}
    N -->|空闲| O["幂等投递结论并自动唤醒总管家原位汇总"]
    N -->|WAITING 审批中 / PAUSED| P["静默暂存待汇总收件箱 + 轻胶囊提示，绝不打断审批"]
    P --> Q["父 Turn 离开等待/暂停态后自动取出汇总"]
```

**流程说明**：对应 FR-01、FR-02、FR-03、BR-01~BR-05。所有委派优先过积分与权益只读预检（铁律 8），子 Thread 权限严格收窄，绝不提权。

### BF-02：跨会话 9 态防环业务事件 Handoff

**参与者与起止**：源数字员工（会话 1）、JEV 轻裁决（可选边界快检）、目标数字员工（会话 2）、商家；从源员工发起移交开始，到目标会话受理/完成或拦截降级结束。

```mermaid
flowchart LR
    A["源员工识别移交场景"] --> B["JEV 边界快检（可选，如高意向判定）"]
    B -->|未达移交条件| C["留在原会话继续处理"]
    B -->|达标| D["校验防环与跳数<=5 + 租户权限/积分预检"]
    D -->|成环或超5跳| E["落 REJECTED，原会话降级提示人工接手"]
    D -->|通过| F["写入 agent_handoffs(CREATED/DISPATCHED)"]
    F --> G["目标员工建新会话并写入初始 ThreadState（含交接单）"]
    G --> H["原会话渲染「交接回执卡」；目标会话首轮 Turn 启动"]
    H --> I["商家可原位居中弹窗查交接单或一键跳转目标会话"]
```

**流程说明**：对应 FR-04、FR-05、BR-06、BR-07。复用意图与 9 态状态机遵循 `@lingshu/shared` 既有 `HANDOFF_STATUSES` 与 `HANDOFF_MAX_HOPS = 5`。

### BF-03：管理端运行监控 → TaskGraph 回放 → 证据固定与 Dry-Run Fork 排障闭环

**参与者与起止**：平台运维/研发、管理端（`web-admin`）、后端观测服务与无副作用沙箱；从巡检发现异常或客诉检索会话开始，到定位根因/止血/导出脱敏样本结束。

```mermaid
flowchart LR
    A["Tab1 运行监控与熔断 / Tab2 会话检索"] --> B["定位异常会话，进入 TaskGraph 回放详情"]
    B --> C["查看主/子 Thread 树、耗时、积分、Handoff 血缘、TraceId"]
    C --> D{"排障动作"}
    D -->|运行中卡死| E["强杀当前 Run 或开启熔断止血"]
    D -->|查底层模型| F["一键跳转模型网关调用明细（带 TraceId）"]
    D -->|复现验证| G["查看冻结证据快照 → 启动 Dry-Run Fork 沙箱"]
    G --> H{"选择证据模式"}
    H -->|冻结证据确定性复现| I["复现模型/Preset 改动效果（零写/零扣费）"]
    H -->|实时重查对比| J["验证知识库/数据修复是否生效（零写/零扣费）"]
    D -->|沉淀案例| K["一键导出脱敏 JSONL 样本（记审计日志）"]
```

**流程说明**：对应 FR-06~FR-12、BR-08~BR-11。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 总管家在推理过程中需要调度其他数字员工协作 | 目标数字员工标识（`agentCode`）、任务目标、上下文摘要、委派模式（`SYNC_WAIT` / `ASYNC_DELEGATE`）、可选预算上限 | 执行 `delegate_to_agent`：先做租户积分余额与套餐并发权益只读预检，再校验嵌套深度 `<= 2` 与单 Turn 并发 `<= 5`；通过后单事务写入 `DELEGATION` 账本并创建子 Thread 与首轮子 Turn，子 Thread 工具集按 `子 Preset ∩ 租户套餐权益 ∩ 父权限` 严格收窄。 | 子 Thread/Turn 成功派生并进入租约调度；若触达护栏返回结构化拒绝原因供总管家降级处理。 | BR-01, BR-02, BR-03 |
| FR-02 | `delegate_to_agent` 按 `SYNC_WAIT` 或 `ASYNC_DELEGATE` 委派执行，或商家在卡片上触发单个子任务取消/重试 | `delegationId`、模式枚举、子任务终态结果（含结论、产物引用、`evidenceRefs`）、或商家取消/重试指令 | `SYNC_WAIT` 时父 Turn 挂起 `WAITING(SUBAGENT)` 并释放推理槽，全部子项终态（含部分失败/超时）后唤醒父 Turn 原位汇总；`ASYNC_DELEGATE` 时父 Turn 先回复，子项完工后按幂等键投递——父空闲则自动唤醒汇总，父处于 `WAITING` 或 `PAUSED` 则暂存「待汇总收件箱」不打断审批；子项完工前可由 JEV 执行轻量质量/跑题快检。对已终态汇总后的失败/超时子项点击「重试此项」时，派生关联原 `delegationId` 的补跑子 Turn，完工后自动在父 Thread 发起轻量补充汇总 Turn（绝不篡改已完结父 Turn 终态）；对运行中子任务支持单点取消。 | 同步任务统一汇总；异步任务零打断入箱并在父 Turn 空闲后自动汇总；支持部分成功降级、补跑自动补充汇总与单子项取消。 | FR-01, BR-04, BR-05, BR-12, UI-01 |
| FR-03 | 子 Thread 执行写工具时触发 L2/L3 HITL 审批或 OAuth 授权 | 子 Thread 审批单/授权单、`parentThreadId`、`delegationId` | 子 Thread 按 L3 Wait/Signal 挂起等待，同时父 Turn 对该子项的 `SUBAGENT` 15 分钟超时计时自动顺延对齐至审批/授权单 `expiresAt`（24h），避免等审批期间误判超时；审批卡通过双轨 SSE 原位投影到主对话流，并在所属「协同任务卡」对应子步骤标记橙色「待确认」与锚点；审批同意后子 Thread 续跑，审批拒绝则以结构化「已拒绝」结果回传父 Turn 调整方案；若发起人无审批权（如 `store_operator` 触发发布审批），原位展示只读「已提交店长/主理人审批」态。 | 商家在主对话流零跳转完成子员工审批，审批等待绝不与 15 分钟子任务超时死锁，拒绝与无权态优雅收敛。 | FR-01, FR-02, BR-05, UI-01 |
| FR-04 | 数字员工识别出需跨会话移交的业务场景（如获客官沉淀高意向线索移交私域销售） | 源会话信息、目标 `agentCode`、`handoffType`（`DELEGATION / LEAD_TRANSFER / ESCALATION / RESULT_RETURN`）、结构化交接单载荷（客户摘要、背景、已做动作、建议下一步） | 可选先经 JEV 轻量边界快检确认是否满足移交条件；随后校验 9 态状态机跃迁、`handoffHop <= 5` 与 `rootSessionId` 无环，校验积分/权限后落库 `agent_handoffs`，创建目标新会话并将交接单写入目标首 Thread 的 `agent_thread_states` 及首轮 Turn，沿用 `rootSessionId` 与 `handoffId` 血缘。 | 目标会话自动启动跟进；源会话对话流渲染「交接回执卡」；若成环或超跳数则落 `REJECTED` 并在源会话降级提示人工接手。 | BR-06, BR-07, UI-02 |
| FR-05 | 商家在工作台对话流点击「交接回执卡」上的查看或跳转按钮 | `handoffId`、目标 `sessionId` | 点击「查看交接单」通过 `INSPECT_NAV` 打开居中 `Modal` 展示结构化交接单（可读名称为主：发起员工、接收员工、交接状态、客户/任务摘要、时间与状态流转）；点击「进入跟进对话」校验目标会话权限与白名单路由后切换至目标会话。 | 商家在工作台内零抽屉查看完整交接信息或一键直达目标会话。 | FR-04, UI-02 |
| FR-06 | 商家端工作台或管理端请求查看某 Turn 的执行结构 | `tenantId`、`sessionId`、`turnId`（及视角：`merchant` / `admin`） | 实时从 PG `agent_turns` / `agent_runs` / `agent_ledger_entries` / 子 `agent_threads` / `agent_handoffs` 投影生成 Turn 级 `TaskGraph`（零额外图数据库存储）。商家视角仅返回脱敏可读步骤、数字员工名、耗时、消耗积分与产物摘要；管理端视角额外返回 `runId`、`stepSeq`、`entryKind`、错误码、证据固定计数、`traceId` 与各段耗时。 | 双端共用同一底层投影模型，数据结构一致且敏感技术字段严格按视角隔离。 | FR-01, FR-07, UI-01, UI-03 |
| FR-07 | 任意查询类工具（`kb_search`、画像/单据查询、外部只读连接器）执行完成 | 工具入参、查询命中条目与原始返回摘要 | 在 `agent_ledger_entries.evidence_refs_json` 中固定不可变证据快照：`{ sourceType, sourceId, sourceTitle, versionOrHash, snippetDigest, capturedAt }`；大内容超阈值按现有 Spill 机制落 COS 留引用。 | 崩溃恢复与管理端 Dry-Run Fork 可精确读取原始证据版本与摘要，避免“次日数据变更无法复现”。 | FR-08, BR-08 |
| FR-08 | 平台运维在管理端会话回放页发起「沙箱复现（Dry-Run Fork）」 | `tenantId`、`sessionId`、`turnId`、目标 `threadId`（主或子）、`fromStepSeq`、证据模式（`PINNED_EVIDENCE` 冻结证据 / `LIVE_REQUERY` 实时重查）、可选覆盖参数（`presetVersion` / `thinkingMode` / `overrideUserText`） | 基于选定单分支 Thread 历史与所选证据模式在隔离沙箱执行单次模拟推演（强制 `maxSteps` 上限与 60s 超时保护；父 Thread 复现遇到 `delegate_to_agent` 时默认复用历史子任务结果，防止多子员工递归放大与超时）：`PINNED_EVIDENCE` 模式下查询工具直接回放冻结证据快照，`LIVE_REQUERY` 模式下实时重查并标注与原证据差异；沙箱强制拦截所有写工具与外部副作用，跳过真实计费扣减，全程写入平台审计日志。 | 返回模拟回复、拟触发写工具拦截清单、证据差异标记、模拟耗时与预估积分，在对照工作区与原执行结果并列对比。 | FR-07, BR-09, UI-03 |
| FR-09 | 请求进入 `apps/api` 并流经 `agent-worker` → `model-runtime` → `capability-hub` → `job-worker` / `desktop-agent` | HTTP/WSS/BullMQ/PG 租约上下文、W3C `traceparent` 头 | 全链路解析并透传 W3C `traceparent`，按 OTel GenAI 语义约定打标（`tenant_id`、`session_id`、`thread_id`、`turn_id`、`run_id`、`step_seq`、`entry_kind`、`agent_code`、`consumed_credits`），并对齐 955/956 `agentTrace` 契约写入 `model_invocation_logs` 实现模型调用精确对账；无外部 OTel Collector 时本地零报错降级为结构化日志。 | 任一 Turn 可通过 `traceId` 串联全进程日志与模型网关调用明细，精确核对 Token 与积分。 | BR-10, NFR-02 |
| FR-10 | 平台运维在管理端「Agent 观测与回放 → 会话回放与沙箱」检索会话列表 | 筛选条件：租户（按名称/ID 检索）、门店、数字员工、Turn 状态、是否含失败/委派/交接、时间窗（≤ 30 天）、`traceId` / `sessionId` | 跨租户只读分页查询会话及最近 Turn 摘要，批量补齐租户名、门店名、发起人名、数字员工名（严禁前端裸展示内部 ID），返回子任务数、Handoff 数、总消耗积分与异常状态标记。 | 管理端可按人类可读维度快速定位目标会话并进入 TaskGraph 详情。 | FR-06, BR-11, UI-03 |
| FR-12 | 平台运维/调优人员在会话回放详情页点击「导出脱敏样本」，或下游只读服务调用 `SessionDatasetExportPort` | `tenantId`、`sessionId`（或限定时间窗/标签过滤）、导出格式（JSONL） | 通过只读端口 `SessionDatasetExportPort` 从 PG 聚合事件流、执行账本、TaskGraph 委派树、冻结证据引用及 HITL 改稿 Diff，强制执行全字段脱敏管线（掩码手机号、身份证号、银行卡、密钥/Token、客户真实姓名等），自动标记 Good/Bad Case 候选标签（如一次通过 / 人工改稿 / 工具失败），记录平台审计日志后返回 JSONL 下载流。 | 输出可直接用于后续评测集与 Skill 候选提炼的安全脱敏 JSONL 数据，零敏感原文泄露。 | BR-11, NFR-03, UI-03 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-11（变更既有管理端观测与回放接口） | 管理端访问 `GET /agent/sessions/:sessionId/replay`、`POST /agent/sessions/:sessionId/fork`、`GET /agent/observability` | 既有路径参数与筛选参数，新增 `evidenceMode`（`PINNED_EVIDENCE` / `LIVE_REQUERY`）、`turnId`、`fromStepSeq` | 原行为：旧版 `replay` 仅返回单线程线性时间线、旧版 `fork` 无冻结证据机制、且管理端前端无对应 UI 入口 → 本次行为：`replay` 升级为基于 PG 实表的 Turn 级 `TaskGraph` + Handoff 血缘 + 证据快照 + `traceId`；`fork` 升级支持证据模式切换与差异对比；`observability` 与 `circuit-breaker`、`runs/:runId/kill` 接入管理端「Agent 观测与回放」双 Tab 页面，支持从异常指标一键下钻至对应会话回放。 | 既有管理端运维接口升级为 L5 完整态并与 `web-admin` 界面形成巡检 → 止血 → 排障 → 复现闭环。 | FR-06, FR-08, FR-10, UI-03 |

## 5. UI 视觉与交互（按需）

> **强制视觉与体验基线（Feature 957 已冻结 v1.0）**：960 的全部双端 UI 必须严格对齐 **Feature 957（`mai-specs/957-cross-portal-ui-refinement`）已冻结的整体风格与六类布局范式**——包括 [957 双端页面设计地图](../../957-cross-portal-ui-refinement/spec/PAGE_PATTERNS.md)、[957 AI 经营总管家任务画布规范](../../957-cross-portal-ui-refinement/spec/WORKBENCH_UI.md) 与 [957 设计系统总控台](../../957-cross-portal-ui-refinement/spec/prototype/design-system.html)，同时满足 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)。严禁另起视觉风格造成返工。
> - **957 风格硬对齐要点**：
>   1. 视觉调性：浅云冷灰底板（`#f4f7fb`）、极细冷灰描边（`#e2eaf3`）、深海蓝主标题（`#102d51`）、`14px/16px` 圆角白卡、零紫色、零 Emoji、等宽数字；
>   2. 工作台原生一体（任务画布）：正文、步骤、成果、审批、重试和回执共享 `760px` 阅读列、字阶、焦点样式与间距，默认紧凑操作钮高 `28px`/字号 `13px`（触屏命中区 ≥ `44px`），不叠放第二张确认卡、不用成功弹窗，并复用 `@lingshu/ui` 的 `WorkbenchLayout / WorkbenchMessageStream / StepRail` 等跨 Agent 共享原语；
>   3. 管理端范式：遵循 957「指标概览 + 状态清单 + 对照工作区」规范（零调用不显示虚假 `100%`，重点只给异常，破坏性操作降权并保留确认，宽表右侧操作列固定可见）。
> **高保真静态原型**：[prototype/index.html](./prototype/index.html)（已按 957 视觉风格刷新，覆盖商家端协同/depth=2轻附属行/审批浮出/异步收件箱/交接卡/历史会话交接标记与管理端双 Tab 观测与对照沙箱全状态；静态演示未接真实接口）。

### UI-01：商家端工作台「协同任务卡」与异步待汇总收件箱（`apps/web-merchant` + `packages/ui/src/ai`）

**设计依据与原型**：对齐 957 [WORKBENCH_UI.md](../../957-cross-portal-ui-refinement/spec/WORKBENCH_UI.md) 与 [prototype/index.html](./prototype/index.html)（底部切换栏「商家端」系列态）；严格遵守工作台五类动作契约与零抽屉门禁（U7/U8）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 协同任务卡（`delegation_task_graph`，基于 `LiquidSurfaceFrame` + `StepRail`） | 新增 | 原生融入 `760px` 阅读列，白底 `1px` 细描边。顶部展示总进度摘要（如 `3 位数字员工协同中 · 已完成 2/3`）+ 模式标识 + 总耗时/预估积分（等宽数字）；主体为极简竖向步骤轨，每行展示数字员工可读名称、一句话目标、状态胶囊与耗时。**深度 2 级孙任务（`depth = 2`）约束**：商家端绝不渲染多层嵌套树，仅在对应子员工行下方以 1 行浅灰轻附属摘要展示（如 `↳ 已协同 内容合规官 复核通过`）。**不暴露 `threadId` / `runId` / 原始 JSON**。 | FR-01, FR-02, FR-06 |
| 协同卡操作与五类动作收口 | 新增 | 全部收口在既有 5 类动作内（操作钮遵循 957 紧凑规范 `28px/13px`）：<br>1. 折叠/展开子轨 → `LOCAL_UI`；<br>2. 点击单步「查看结果」 → `INSPECT_NAV`（`modalKind: 'subagent_result'` 居中 `Modal`，严禁 Drawer）；<br>3. 点击失败子项「重试此项」或运行中子项「取消此项」 → `DIRECT_API`（登记白名单 `delegation.retry` / `delegation.cancel`）；<br>4. 点击「基于结果继续优化」 → `AGENT_CONTINUE`；<br>5. 底部唯一操作栏槽位（`footerActions`），无卡片套卡片。 | FR-02, FR-06 |
| 子员工审批原位浮出 | 变更 | 子员工触发 L2/L3 HITL 时，审批卡直接原位渲染在主对话流（复用既有 `HitlApprovalCard` + `HITL_DECISION`），卡片头部标明发起子员工可读名称；同时协同任务卡对应步骤标橙色「待确认」并支持点击锚点滚动定位（`LOCAL_UI`）。若发起人无审批权，按钮置只读并展示「已提交店长/主理人审批」。 | FR-03 |
| 异步「待汇总收件箱」轻胶囊 | 新增 | 当异步委派子员工完工且父 Thread 正处于审批等待（`WAITING`）或暂停（`PAUSED`）态时，在底部输入区上方展示单行轻胶囊（如 `2 项后台协同已完成，当前确认结束后自动汇总`），可点击通过 `INSPECT_NAV`（`modalKind: 'async_inbox_preview'`）居中只读预览，绝不插入消息流打断当前审批。 | FR-02 |

**状态与反馈**：
- **进行中**：竖向轨当前步骤圆点温和呼吸（≤ 300ms，尊重 `prefers-reduced-motion`），可单点取消运行中子项；
- **部分成功/单步失败**：已完成项保留结果，失败项展示中文原因与「重试此项」按钮，其余结果正常交由总管家汇总；点击「重试此项」后原卡片子项切「补跑中」，完成后自动触发补充汇总；
- **积分/权益前置拦截**：未派生子任务，原位展示温和提示卡说明缺口并提供「去充值/升级套餐」（`INSPECT_NAV` 跳转白名单 `/settings/billing`）；
- **已完成收敛**：所有子任务完成后，卡片原地收敛为紧凑完成摘要（如 `已完成协同 · 3 项任务 · 耗时 18.4s · 消耗 120 点`），默认折叠子轨可按需展开，不弹成功弹窗。

### UI-02：商家端工作台「交接回执卡」、居中交接单弹窗与目标会话冷启动标识

**设计依据与原型**：对齐 957 [WORKBENCH_UI.md](../../957-cross-portal-ui-refinement/spec/WORKBENCH_UI.md) 与 [prototype/index.html](./prototype/index.html)（切换至「商家端 · 跨会话交接」态）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 交接回执卡（`handoff_receipt`，基于 `LiquidSurfaceFrame`） | 新增 | 在源会话对话流原位渲染：顶部展示交接方向（`小红书获客官 → 企微私域销售`）与中文状态胶囊（如「已接收跟进中」「待确认转交」「已拒绝 · 人工接手」）；正文展示 2~3 行客户/任务核心摘要（单店隐藏门店列）；底部操作栏为左次「查看交接单」（`INSPECT_NAV` `modalKind: 'handoff_detail'` 居中 Modal）+ 右主「进入跟进对话」（`INSPECT_NAV` 白名单切换目标会话）。 | FR-04, FR-05 |
| 居中交接单详情弹窗（`Modal`） | 新增 | 展示完整结构化交接单：发起与接收员工可读名、交接类型中文名、状态流转时间线、交接内容清单、交接次数（如 `第 1 / 5 次交接`）；内部 `handoffId` 仅作为底部等宽小字辅助复制。 | FR-05 |
| 目标会话列表冷启动标识与顶部背景条 | 新增 | 经 Handoff 自动派生的目标会话，在工作台左侧历史会话列表中带极轻语义胶囊标记（如 `交接 · 企微私域销售`），隔日重进一眼可辨；点进目标会话后顶部首行保留紧凑可折叠的「来自 小红书获客官 的交接背景」摘要条。 | FR-04, FR-05 |

**状态与反馈**：成环或超 5 跳被拦截时，回执卡呈暖橙态，明确说明原因（「交接链路已达上限，已停止自动转交」）并提供「转为人工跟进」引导；若当前操作人无权查看目标会话（受门店/可见性范围约束），「进入跟进对话」按钮禁用并附简短原因提示。

### UI-03：管理端「Agent 观测与回放」双 Tab 工作台（`apps/web-admin`）

**设计依据与原型**：[prototype/index.html](./prototype/index.html)（切换至「管理端 · 运行监控与熔断」「管理端 · 会话回放与沙箱」态）。落在管理端左侧导航「运营与风控」分组下，统一称呼为「Agent 观测与回放」。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| Tab 1：运行监控与熔断 | 新增 | 顶部筛选条（时间窗 `24h / 7d / 30d`、租户名称检索、数字员工筛选）；4 格轻盈 KPI 胶囊（总任务 Turn 数、执行成功率、P95 首字耗时、缓存命中与积分浪费率，全等宽数字）；下方左右两栏或上下分区：①「异常数字员工与工具排行」轻表格（点击行下钻至 Tab 2 自动带入筛选）；②「Agent 紧急熔断开关」面板（按租户/数字员工/全局目标启停，操作前二次确认并记录原因）。 | FR-11 |
| Tab 2：会话回放列表 | 新增 | 筛选区：租户名/ID、门店、数字员工、状态（全部/异常/等待/已完成）、标记（含委派/含交接）、`traceId`；表格主行严格展示**可读租户名 + 门店名 + 发起人名 + 主数字员工名**（`sessionId` 仅置次行等宽小字），列含最近 Turn 状态、子任务数、交接数、消耗积分、更新时间，最右「操作」列设 `sticky: 'right'`（「查看回放」）。 | FR-10 |
| Tab 2：单会话 TaskGraph 详情与沙箱复现（同屏双栏） | 新增 | **顶栏**：返回列表 + 租户/门店/员工可读面包屑 + `traceId` 一键复制 + 「查看模型网关明细」直链 + 「导出脱敏样本」按钮 + 运行中「紧急强杀」危险按钮（需 `AlertDialog` 二次确认）。<br>**左栏（Turn 级 TaskGraph 时间线）**：按 Turn 分组展开主 Thread 与缩进子 Thread 树，每个节点展示角色/工具名、状态胶囊、耗时、积分、证据快照角标（如 `3 条冻结证据`）；若有跨会话 Handoff，顶部或节点处展示血缘链条可一键跳转关联会话。<br>**右栏（Step 检视 + 冻结证据 + Dry-Run Fork 沙箱）**：切换「步骤与证据」与「沙箱复现」双子签：①「步骤与证据」以结构化中文表单展示输入/输出摘要与冻结证据列表（源名称、版本哈希、命中片段摘要，严禁裸 `JSON.stringify` 堆砌）；②「沙箱复现」选定起始 Step、切换证据模式（`冻结证据确定性复现` / `实时重查对比`）、可选改选 Preset 版本或覆盖输入，点击主按钮「运行零副作用复现」后，同屏展示「原结果 vs 沙箱结果」并列对比、拦截的写工具清单与模拟预估积分。 | FR-06, FR-07, FR-08, FR-09, FR-11, FR-12 |

**状态与反馈**：
- **空态与零调用口径（对齐 957）**：无匹配会话时给出清晰说明与「重置筛选」单主行动；监控指标在零调用时间窗内**严禁显示虚假 `100%` 成功率**，一律以 `—`（横线）展示；无数据源模块显示「数据接入中」；
- **冷归档超期提示**：面向 PG 30 天热数据直接投影；若查询到已清理归档至 COS 冷存储的历史会话，明确展示中文提示「该会话已归档至冷存储，暂不支持在线回放」，绝不静默返回空时间线；
- **权限受限**：读操作绑定 `admin.agent.read`，高敏运维操作（熔断开关、紧急强杀、沙箱复现、导出脱敏样本）绑定 `admin.agent.manage`；仅具只读权限的管理员隐藏/禁用高敏按钮并提示所需权限；
- **高风险确认**：熔断开关变更、运行中强杀、跨租户脱敏样本导出均需二次确认并写入平台审计日志。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **逾额预检最前置与并行总预算防穿仓（硬约束）**：发起 `delegate_to_agent` 或跨会话 Handoff 前，必须最先执行租户积分余额与套餐并发权益聚合只读预检（按 `子任务数 × 单子任务起步预估分` 校验），欠费或超权益立即拦截；总管家必须为子 Thread 透传切分自父 Turn 剩余预算的 `maxRunCredits` 上限，所有子任务预算之和不得突破父 Turn 本次任务总预算。 | FR-01, FR-04 |
| BR-02 | **委派深度与并发硬上限**：单个会话内 `agent_threads.depth <= 2`（主 Thread 为 0，子为 1，孙为 2），单次 Turn 并行委派子任务数 `<= 5`；超限时拒绝派生并返回结构化原因供总管家串行化或自行完成。 | FR-01 |
| BR-03 | **权限严格收窄，绝不提权**：子 Thread 可用工具集强制为 `子 Preset 允许工具 ∩ 租户当前套餐权益 ∩ 父 Thread/发起人权限边界`；子 Thread 不得绕过合规闸门与 HITL 分级确认。 | FR-01, FR-03 |
| BR-04 | **异步回报零打断规则**：`ASYNC_DELEGATE` 子任务完工后按 `idempotency_key` 幂等投递父 Thread。若父 Thread 空闲则自动入队汇总 Turn；若父 Thread 处于 `WAITING`（审批/授权/核实）或 `PAUSED`，严禁强行打断或直接插入消息流，必须暂存收件箱待父 Thread 退出等待/暂停态后自动取出汇总。 | FR-02 |
| BR-05 | **部分成功、审批顺延防死锁与补跑汇总**：`SYNC_WAIT` 默认单个子任务 Deadline 为 15 分钟（`WAIT_DEFAULT_DEADLINE_MS.SUBAGENT`）；但**当子 Thread 进入 `WAITING(HITL_APPROVAL / OAUTH_AUTH)` 时，父 Turn 对该子项的超时计时必须自动顺延对齐至审批/授权单 `expiresAt`（24h）**，绝不误判超时。审批被拒绝时返回结构化拒绝结果而非报错；部分失败/超时不拖垮父 Turn，点击「重试此项」后派生补跑子 Turn 并于完工后触发轻量补充汇总 Turn。 | FR-02, FR-03 |
| BR-06 | **跨会话 Handoff 9 态防环与角色权限规则**：严格复用 `@lingshu/shared` 的 `HANDOFF_STATUSES`、`HANDOFF_ALLOWED_TRANSITIONS` 与 `HANDOFF_MAX_HOPS = 5`；同一 `rootSessionId` 链路上若目标成环或跳数超 5，自动拦截置 `REJECTED`。权限口径：系统按租户预设规则自动触发的高意向线索流转可自动派发，若无 `lead.handoff` 权限的角色（如 `store_operator`）主动或触发需人工拍板的跨员工转交，先落 `PENDING_GATE` 由具 `lead.handoff` 权限的店长/老板确认后派发。 | FR-04 |
| BR-07 | **JEV 轻量裁决合理边界**：959 JEV（`jev.choice` / `jev.noul` / `jev.score`）仅用于「跨会话 Handoff 触发边界快检」与「子任务交付物轻量质量/跑题快检」，且均具备降级兜底；**严禁**在商家端普通主对话前增加串行意图分类（保护 TTFT），多员工选人仍由总管家 LLM 结合 Preset 能力直接决策。 | FR-02, FR-04 |
| BR-08 | **证据固定不可变规则**：查询类工具命中结果在落账本时即固定 `{ sourceType, sourceId, sourceTitle, versionOrHash, snippetDigest, capturedAt }`，后续原知识库编辑或删除不篡改历史 `evidence_refs_json`。 | FR-07 |
| BR-09 | **Dry-Run Fork 绝对零副作用与单分支有界规则**：管理端沙箱复现强制标记 `dryRun: true`，ToolPlane 硬拦截所有写工具、外部推送、桌面端派发与真实计费 `Hold/Settle`，仅输出拟调用拦截清单与模拟预估积分；单次 Fork 锁定单个目标 Thread（主或子）+ 起始 Step，强制 `maxSteps` 上限与 60s 超时保护，父 Thread 复现遇 `delegate_to_agent` 默认复用原历史子任务结果，防止递归放大。 | FR-08 |
| BR-10 | **多租户四重隔离、逻辑外键与冷热时间边界**：新增 `agent_handoffs` 表强制 `tenant_id`、`FORCE RLS`、全表全字段中文 `COMMENT`、零物理外键（逻辑外键列必建索引）；管理端跨租户查询方法必须以 `*Platform` 命名并使用 `PlatformTx`；在线回放与导出面向 PG 30 天热表，已冷归档至 COS 且清理的会话给出明确提示。 | FR-04, FR-06, FR-10 |
| BR-11 | **可读名称优先、管理端权限与审计留痕**：商家端与管理端所有列表、详情、弹窗严禁以裸 ID 替代业务名称；管理端观测只读绑定 `admin.agent.read`，熔断/强杀/Fork/导出绑定 `admin.agent.manage`，高敏操作全部记录平台审计日志。 | FR-05, FR-08, FR-10, FR-12 |
| BR-12 | **父子 Turn 级联控制规则（Cancel / Pause / Steer）**：父 Turn 触发 `Cancel` 时，强制级联下发取消至所有在途 `SYNC_WAIT` 子 Thread（含 Hands 取消）；已声明后台独立运行的 `ASYNC_DELEGATE` 子 Thread 默认不级联取消（由卡片单点取消），并在取消反馈中明确提示。父 Turn 触发 `Pause` 时不中断已派出子任务，但子任务完工结果暂不唤醒父 Turn 直至 `Resume`。父 Turn `Steer` 仅纠偏父 Thread 下一步汇总/决策，不强行中断已发出的只读子任务。 | FR-02 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **TaskGraph 实时投影延迟**：单 Turn（≤ 5 子 Thread、≤ 100 条账本记录）的 TaskGraph 投影查询 P95 ≤ 200ms。 | 本地/测试环境真实 PG 16 基准测试，无 N+1 查询（批量聚合）。 |
| NFR-02 | **全链路追踪无感降级**：W3C `traceparent` 与 OTel GenAI 打标附加开销 P95 ≤ 5ms；当未配置外部 OTel Collector 时自动静默降级为结构化日志，不阻塞主链路。 | 跨进程集成测试验证 `traceparent` 透传与 `model_invocation_logs` 对账一致。 |
| NFR-03 | **脱敏样本导出安全红线**：`SessionDatasetExportPort` 导出的 JSONL 中，手机号、身份证号、营业执照号、Bearer Token、API Key、Webhook Secret 掩码率 100%，严禁出现原文。 | 自动化正反例安全单测 + 真实数据集成测试校验。 |
| NFR-04 | **UI 规范与可访问性门禁**：全端零紫色、`apps/*` 零颜色/字阶/圆角/阴影类（U4）、零原生表单控件、工作台零 Drawer（U7）、业务卡禁直调网络（U8）、新增 `@lingshu/ui` 组件登记画廊（U5），且通过 `web-design-guidelines` 离线逐行审计（P0/P1 缺陷清零）。 | `pnpm check:constraints` 全绿 + `web-design-guidelines` 逐行审计报告。 |

## 7. 范围与边界（Scope）

- **包含**：
  - Session 内主/子 Thread 委派（`delegate_to_agent`、`SYNC_WAIT` / `ASYNC_DELEGATE`、深度/并发/权限护栏、异步待汇总收件箱、子员工审批原位浮出）（FR-01~FR-03）；
  - 跨会话 9 态防环 Handoff 闭环（`agent_handoffs` 持久化、交接单写入目标 `ThreadState`、JEV 边界快检、商家端交接回执卡与居中弹窗）（FR-04~FR-05）；
  - Turn 级 TaskGraph 双端实时投影与商家端「协同任务卡」（FR-06、UI-01）；
  - 证据固定（Evidence Pinning）与管理端零副作用 Dry-Run Fork 沙箱复现对比（FR-07~FR-08）；
  - W3C `traceparent` + OTel GenAI 跨进程追踪与 `agentTrace` 对账（FR-09）；
  - 管理端「Agent 观测与回放」双 Tab 页面（复用升级 `observability` / `circuit-breaker` / `replay` / `fork` / `kill` 并补齐会话检索）（FR-10~FR-11、UI-03）；
  - 脱敏只读 `SessionDatasetExportPort` 底座及会话详情单点导出按钮（FR-12）。
- **不包含（本期明确排除，详见下方「暂缓演进登记表」）**：
  - 商家端独立的「交接记录」ERP 列表页；
  - 商家端手动切换“同步等待 / 后台异步”开关与可视化 DAG 编排画布；
  - 管理端独立的“全局监控观测大盘 / 火焰图自研页面”；
  - 管理端独立的“AI 评测与训练数据集管理后台 / 自动 `Session → Skill` 审批流 UI”。
- **依赖**：
  - 前置 Feature 963（L1/L2 持久账本与租约）、962（L3 Wait/Signal 与控制面）、961（L4 Session 双轨 SSE 与工作台）已完成并在 `main` 分支就绪；
  - Feature 959（`@lingshu/model-runtime` JEV 三原语）与 955/956（`model_invocation_logs` `agentTrace` 对账字段）协同对齐。

### 7.1 暂缓演进登记表（Deferred Backlog · 避免遗忘）

> 以下能力经 2026-12-13 产品评审确认**本期暂缓落地 UI/重功能，但已在 960 架构底座预留标准契约与扩展点**，待对应业务触发条件达成时立项启用，**不是永久放弃**。

| 登记 ID | 暂缓能力名称 | 960 已预留的底座/扩展点 | 启动触发条件（何时做） | 建议后续归属 |
|---|---|---|---|---|
| DEF-01 | 商家端独立「跨会话交接中心」列表页 | `agent_handoffs` 完整 9 态表与按租户/门店/状态索引已建好；960 先在对话流用「交接回执卡 + 居中 Modal」承接 | 当多门店大客户日均跨员工交接单超过 50 条、老板/店长提出集中盘点未闭环线索交接需求时 | 后续纳入「触达转化 / 线索经营」专项 Feature |
| DEF-02 | 管理端独立「AI 评测与训练样本集管理后台」（含批量筛选、在线标注、`Session → Skill` 候选转化 UI） | 960 已交付标准只读 `SessionDatasetExportPort`（强脱敏 + 含改稿 Diff/证据/委派树）与单会话 JSONL 导出入口 | 当线上积累足够真实租户对话样本、正式启动自动化 Eval 评测体系与 Skill 半自动提炼流水线时 | 后续单独立项「Eval 与自进化飞轮工作台」Feature |
| DEF-03 | 管理端「独立全局 OTel 监控大盘与分布式火焰图视图」 | 960 已打通全链路 W3C `traceparent` + OTel GenAI 标准属性，并支持标准 OTLP 导出对接外部观测平台（Grafana/Tempo/Datadog）+ 直跳模型网关明细 | 当平台日活跃 Turn 量级突破万级、外部 OTel 平台不足以支撑业务自定义毛利/链路联动分析时 | 后续纳入「平台级可观测与 FinOps 驾驶舱」Feature |
| DEF-04 | 商家端工作台显式「一键转后台异步运行」用户手动切换控件 | `delegate_to_agent` 底层已同时支持 `SYNC_WAIT` 与 `ASYNC_DELEGATE` 及收件箱机制 | 当用户调研反馈总管家自动决策同步/异步的误判率偏高、老板普遍希望手动把运行中长任务扔进后台时 | 后续作为工作台交互增强小迭代补齐 |

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 权威顶层架构 | [durable-agent-runtime-architecture.md](../context/durable-agent-runtime-architecture.md) | L5 委派、Handoff、TaskGraph、证据固定与 OTel 架构基线 | 已核验 |
| RES-02 | 高保真静态原型 | [prototype/index.html](./prototype/index.html) | 双端完整交互、视觉层次与状态切换评审基准 | 已创建（静态演示） |
| RES-03 | 视觉规范与五类动作契约 | [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) | 零紫色、三层 Token、五类动作防漂移、U7/U8 门禁 | 已核验 |
| RES-04 | 既有共享契约 | [hitl-handoff.ts](../../../packages/shared/src/hitl-handoff.ts)、[agent-durable.ts](../../../packages/shared/src/agent-durable.ts) | 复用 9 态 Handoff 枚举、`SignalKeys.subagent`、`WAIT_DEFAULT_DEADLINE_MS` | 已核验 |

| RES-05 | Feature 957 冻结设计系统 | [PAGE_PATTERNS.md](../../957-cross-portal-ui-refinement/spec/PAGE_PATTERNS.md)、[WORKBENCH_UI.md](../../957-cross-portal-ui-refinement/spec/WORKBENCH_UI.md)、[design-system.html](../../957-cross-portal-ui-refinement/spec/prototype/design-system.html) | 960 全端 UI 视觉与体验硬基线（冷灰蓝调、任务画布原生一体、指标概览/状态清单/对照工作区） | 已核验（v1.0 冻结） |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 商家端协同任务卡标题（进行中） | `{count} 位数字员工协同中 · 已完成 {done}/{total}` | `{count}/{done}/{total}` 使用等宽数字 |
| COPY-02 | 商家端协同任务卡标题（全部完成收敛） | `已完成协同 · {total} 项任务 · 耗时 {duration} · 消耗 {credits} 点` | 耗时保留 1 位小数（秒），积分整数等宽 |
| COPY-03 | 商家端异步待汇总收件箱轻胶囊 | `{count} 项后台协同已完成，当前确认结束后自动汇总` | 仅在父 Thread `WAITING` / `PAUSED` 时显示 |
| COPY-04 | 商家端协同卡单步失败操作与提示 | `重试此项` / `取消此项` / `查看结果` | 动词 + 对象，不出现英文错误栈 |
| COPY-05 | 商家端交接回执卡标题与按钮 | `{fromAgentName} → {toAgentName}` / `查看交接单` / `进入跟进对话` | 必须使用可读员工名，禁止展示裸 `agentCode` |
| COPY-06 | 商家端交接防环拦截提示 | `交接链路已达上限，已停止自动转交，请改为人工跟进` | 暖橙态提示 |
| COPY-07 | 管理端菜单与 Tab 名称 | `Agent 观测与回放`（Tab：`运行监控与熔断` / `会话回放与沙箱`） | 导航、标题、面包屑称呼完全一致 |
| COPY-08 | 管理端沙箱复现按钮与安全声明 | `运行零副作用复现` / `沙箱模式：已拦截所有外部写操作，不扣减租户积分` | 按钮显式 `variant="primary"` |
| COPY-09 | 管理端导出脱敏样本按钮与完成提示 | `导出脱敏样本` / `已导出脱敏 JSONL 样本并记录审计日志` | 敏感信息自动掩码 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `delegationMode` | `SYNC_WAIT` | 同步汇总（等待子员工全部完成后汇总） | 默认值，适合即时复合分析/创作 |
| `delegationMode` | `ASYNC_DELEGATE` | 后台协同（先回复，完成后异步汇总） | 适合耗时外派/巡检类子任务 |
| `handoffStatus` | `CREATED / PENDING_GATE / DISPATCHED / ACCEPTED / COMPLETED / REJECTED / FAILED / EXPIRED / CANCELLED` | 已创建 / 待校验 / 已派发 / 已接收 / 已完成 / 已拒绝 / 执行失败 / 已超时 / 已取消 | 严格复用 `@lingshu/shared` `HANDOFF_STATUSES` |
| `forkEvidenceMode` | `PINNED_EVIDENCE` | 冻结证据确定性复现 | 默认值，回放当时固定的证据快照 |
| `forkEvidenceMode` | `LIVE_REQUERY` | 实时重查对比 | 重新查最新知识库/数据并高亮差异 |
| `A2UI_DIRECT_API_KEYS`（新增登记） | `delegation.retry` / `delegation.cancel` | 单条失败子任务补跑重试 / 运行中子任务单点取消 | 须先在 `packages/shared/src/a2ui-actions.ts` 登记 |
| `LIQUID_INSPECT_MODAL_KINDS`（新增登记） | `subagent_result` / `handoff_detail` / `async_inbox_preview` | 子员工产出居中弹窗 / 交接单详情居中弹窗 / 异步收件箱预览弹窗 | 须先在 `packages/shared/src/a2ui-actions.ts` 登记，严禁 Drawer |

## 9. 验收标准（Acceptance Criteria）

### AC-01：主/子 Thread 同步委派、护栏与部分失败降级
**关联**：FR-01, FR-02, BR-01, BR-02, BR-03, BR-05
- **Given**：租户积分充足，总管家收到需 3 位数字员工并行的复合指令。
- **When**：总管家发起 `SYNC_WAIT` 并行委派，其中 2 位成功、1 位失败/超时；另测余额不足、深度 `> 2` 或并发 `> 5` 边界。
- **Then**：余额不足时最前置拦截且未创建任何子 Thread；深度 `> 2` 或并发 `> 5` 返回结构化拒绝；正常 3 路并行时父 Turn 挂起 `WAITING(SUBAGENT)` 释放槽位，2 成 1 败后父 Turn 正常汇总已成功结果，协同卡保留失败项「重试此项」按钮，且子 Thread 无法调用超出其权限交集的工具。
- **验证方式**：真实 PG + Redis 集成测试 + 前端组件交互单测。

### AC-02：异步委派回报与「待汇总收件箱」零打断
**关联**：FR-02, BR-04, UI-01
- **Given**：父 Thread 发起 `ASYNC_DELEGATE` 后先回复商家，随后父 Thread 进入 L2 HITL 审批等待（`WAITING`）。
- **When**：后台子 Thread 完工并幂等投递结果至父 Thread。
- **Then**：子任务结果暂存收件箱，工作台底部显示轻胶囊提示，当前审批卡不被打断或覆盖；待商家完成审批、父 Thread 离开等待态后，系统自动取出收件箱结果唤醒总管家完成原位汇总；重复投递同一 `idempotencyKey` 零重复汇总。
- **验证方式**：真实 PG + Redis 集成测试 + 双轨 SSE 推送与前端状态机单测。

### AC-03：子员工触发 L2/L3 审批原位浮出、超时顺延与父子级联取消
**关联**：FR-02, FR-03, BR-05, BR-12, UI-01
- **Given**：同步或异步委派的子 Thread 执行高风险写工具触发 L2/L3 HITL；另测父 Turn 主动 Cancel 与失败子项点击「重试此项」。
- **When**：子 Thread 落 `WAITING(HITL_APPROVAL)` 并经双轨 SSE 推送事件；分别验证等待超过 15 分钟、审批同意/拒绝、无审批权视角、父 Cancel 级联及补跑重试。
- **Then**：主对话流原位渲染该审批卡并标明子员工可读名称；父 Turn 对该子项的 `SUBAGENT` 超时顺延至 24h（15 分钟后不被误判超时）；无审批权发起人看到只读「已提交店长/主理人审批」态；审批拒绝返回结构化结果而非报错；父 Turn `Cancel` 强制级联取消在途 `SYNC_WAIT` 子 Thread 且不误杀 `ASYNC_DELEGATE`；失败子项点「重试此项」派生补跑子 Turn 并于完工后自动触发补充汇总 Turn。
- **验证方式**：真实 PG + Redis 集成测试 + 工作台前端集成测试。

### AC-04：跨会话 9 态防环 Handoff 闭环与交接回执卡
**关联**：FR-04, FR-05, BR-06, BR-07, UI-02
- **Given**：获客数字员工触发 `LEAD_TRANSFER` 交接给私域销售数字员工；另构造跳数达 5 后再交接或成环场景。
- **When**：执行 Handoff 流程。
- **Then**：正常交接落库 `agent_handoffs`、目标新会话写入初始 `agent_thread_states` 并启动首轮 Turn，源会话展示「交接回执卡」且点击「查看交接单」弹居中 Modal（无 Drawer）、点击「进入跟进对话」跳转目标会话；超 5 跳或成环被拦截置 `REJECTED` 并在源会话降级提示人工接手。
- **验证方式**：真实 PG 集成测试 + 状态机单测 + 前端交互测试。

### AC-05：Turn 级 TaskGraph 双端实时投影与性能
**关联**：FR-06, NFR-01
- **Given**：存在包含主 Thread、3 个子 Thread 与 1 次 Handoff 的真实会话。
- **When**：分别以商家视角和管理端视角请求该 Turn 的 TaskGraph 投影。
- **Then**：无需额外图库即可从 PG 实表投影出一致任务树；商家视角不包含裸 `runId` / 原始错误栈等技术内部字段；管理端视角完整返回各步骤耗时、积分、证据计数与 `traceId`；P95 投影耗时 ≤ 200ms。
- **验证方式**：真实 PG 集成测试与性能基准验证。

### AC-06：证据固定（Evidence Pinning）与 Dry-Run Fork 零副作用复现
**关联**：FR-07, FR-08, BR-08, BR-09
- **Given**：某历史 Turn 包含 `kb_search`（已固定证据快照）与 1 次外部写工具调用，随后修改了原知识库文档内容。
- **When**：运维在管理端发起 `PINNED_EVIDENCE` 模式与 `LIVE_REQUERY` 模式的 Dry-Run Fork。
- **Then**：`PINNED_EVIDENCE` 模式命中原始冻结证据摘要；`LIVE_REQUERY` 模式命中更新后知识库并标出差异；两种模式下外部写工具均被 100% 拦截（零外部请求）、租户积分余额零变化、原会话流零新增记录，且平台审计日志完整记录本次 Fork。
- **验证方式**：真实 PG + Redis 集成测试（校验外部写 Adapter 调用次数为 0、租户账本余额不变、审计表新增记录）。

### AC-07：W3C `traceparent` 与 OTel GenAI 全链路串联对账
**关联**：FR-09, NFR-02
- **Given**：发起一次含子员工委派与模型调用的完整 Turn。
- **When**：检查跨 `api → agent-worker → model-runtime → job-worker` 的上下文传递与 `model_invocation_logs` 记录。
- **Then**：全链路保持同一 W3C `traceId`，`agentTrace` 字段（`sessionId / threadId / turnId / runId / stepSeq`）与 `model_invocation_logs` 精确一致；无外部 Collector 配置时零报错降级。
- **验证方式**：跨服务链路集成测试。

### AC-08：管理端「Agent 观测与回放」双 Tab 闭环与可读名称规范
**关联**：FR-10, FR-11, BR-11, UI-03
- **Given**：具备平台观测/运维权限的管理员登录 `web-admin`。
- **When**：依次操作「运行监控与熔断」→ 点击异常项下钻「会话回放与沙箱」→ 检索会话 → 查看 TaskGraph 与证据 → 切换沙箱复现 → 测试只读权限账号访问高敏按钮。
- **Then**：列表与详情均以可读租户名/门店名/员工名为主展示（无裸 ID 替代业务名）；异常项可一键下钻回放；只读权限账号无法触发熔断/强杀/Fork/导出；所有高敏操作均记审计日志。
- **验证方式**：后端权限集成测试 + `web-admin` 前端组件/交互测试。

### AC-09：脱敏只读 `SessionDatasetExportPort` 安全红线
**关联**：FR-12, NFR-03
- **Given**：包含真实格式手机号、身份证号、API Key、HITL 改稿 Diff 与子员工委派结果的测试会话。
- **When**：通过管理端按钮或只读端口导出 JSONL 样本。
- **Then**：导出的 JSONL 包含完整对话、账本摘要、改稿 Diff 与 Good/Bad 候选标签；上述敏感信息 100% 脱敏掩码，零原文泄露；导出动作记入平台审计日志。
- **验证方式**：自动化脱敏安全单测 + 真实 PG 集成测试。

### AC-10：957 视觉风格对齐、UI 架构门禁与可访问性逐行审计
**关联**：NFR-04, UI-01, UI-02, UI-03, RES-05
- **Given**：960 全部前端与 `@lingshu/ui` 代码实现完成。
- **When**：对照 Feature 957 冻结设计系统（`PAGE_PATTERNS.md` / `WORKBENCH_UI.md`）走查视觉与交互，并执行 `pnpm check:constraints`（含 U1~U5、U7 零抽屉、U8 禁直调网络）及 `web-design-guidelines` 离线逐行审计。
- **Then**：双端整体视觉调性、布局范式（任务画布 / 指标概览 / 状态清单 / 对照工作区）、紧凑按钮尺寸与零调用横线口径与 957 保持一致；所有静态门禁全绿，新增 `@lingshu/ui` 业务卡已登记画廊并具状态矩阵/键盘测试，`web-design-guidelines` 离线审计 P0/P1 可访问性缺陷清零。
- **验证方式**：957 视觉对照走查 + CLI 门禁执行记录 + `file:line` 逐行审计报告。

## 待确认事项

无（5 项核心产品与边界问题及暂缓演进登记要求均已于 2026-12-13 产品讨论中确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 首版 PRD 创建（依据 BRIEF、Durable Runtime v2 L5 架构及产品讨论 5 项拍板结论，纳入暂缓演进登记表 DEF-01~DEF-04） | 全文 |
| 2026-12-13 | 按深度审查结论补齐 10 项闭环与盲区（审批 24h 超时顺延、补跑补充汇总、BR-12 父子级联控制、店员交接权限、SSOT 动作/弹窗枚举、单分支有界沙箱、depth=2 轻附属行、目标会话冷启动标识、并行预算防穿仓、冷归档提示），并确立 Feature 957 冻结设计系统为 960 UI 硬基线 | FR-02/03/08、UI-01~03、BR-01/05/06/09/10/11/12、RES-05、AC-03/10 |
