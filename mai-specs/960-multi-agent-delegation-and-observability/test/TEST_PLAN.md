# 业务测试计划：Multi-Agent 异步委派、事件 Handoff 与 TaskGraph/OTel 观测飞轮（L5）

> Feature：`960-multi-agent-delegation-and-observability` | Profile：`standard` | 模板：`mai-specs/_templates/TEST_PLAN.tmpl.md` | 有效需求与 AC 唯一维护源：[PRD.md](../spec/PRD.md)（2026-12-13 修订版） | 参考设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](../review/design_review.md) | 规划基线：`main@2fdef7b`（T1~T7 尚未开始，本次仅规划业务测试计划，不执行测试）

[返回需求简报](../BRIEF.md) | [查看产品规格 PRD](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看设计评审](../review/design_review.md)

## 范围与依据

- **本次工作定位**：Feature 960 技术方案与代码设计已完成第 2 轮复评通过（DR-01 ~ DR-10 清零），T1 ~ T7 编码尚未启动。本次从商家、平台运维与系统调用方视角产出完整可执行的业务验收计划，同步盘点已有测试基线与开发阶段必须补齐的单元/真机集成测试缺口；待 T1 ~ T7 实现完成后，按本计划执行真实环境与双端 UI 验收。
- **有效需求来源**：[PRD.md](../spec/PRD.md)（功能需求 `FR-01` ~ `FR-12`、视觉与交互 `UI-01` ~ `UI-03`、业务规则 `BR-01` ~ `BR-12`、非功能 `NFR-01` ~ `NFR-04`、验收标准 `AC-01` ~ `AC-10`、暂缓演进边界 `DEF-01` ~ `DEF-04`）及 [design_review.md](../review/design_review.md) 收口决议（`DR-01` ~ `DR-10`）。
- **待验业务范围**：
  1. 商家端总管家多员工同步/异步委派（`delegate_to_agent`）、深度与并发护栏、权限收窄、子员工 L2/L3 审批原位浮出与 24h 超时顺延、异步待汇总收件箱零打断、父子级联取消与单步重试补充汇总；
  2. 余额与套餐/临时雇佣权益逾额预检最前置与并行预算防穿仓；
  3. 跨会话 9 态防环 Handoff（含 JEV 边界快检、`PENDING_GATE` 复用 `hitl_approvals` 审批闭环、交接回执卡与居中 Modal、目标会话冷启动标识、成环/超 5 跳拦截）；
  4. Turn 级 TaskGraph 双端视角隔离实时投影（P95 ≤ 200ms）与冷归档超期提示；
  5. 证据固定（Evidence Pinning）与管理端单分支有界 Dry-Run Fork 零副作用沙箱复现对比；
  6. 管理端「Agent 观测与回放」双 Tab 巡检止血、异常下钻、会话检索与权限审计；
  7. 跨进程 W3C `traceparent` / OTel GenAI 追踪与 `model_invocation_logs` 对账、强脱敏 `SessionDatasetExportPort` 导出；
  8. 多租户四重隔离、Feature 957 视觉对齐、UI 架构门禁（U1~U8）、`web-design-guidelines` 离线逐行审计及暂缓项 `DEF-01` ~ `DEF-04` 边界核对。
- **测试环境与数据零残留原则**：所有真机验证使用真实 PostgreSQL 16 + Redis 7（`TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL`），严禁以 `in-memory` 假库替代；测试产生的临时租户、会话、委派、交接单、审批单、模型调用日志、积分流水与 Redis 键须在用例结束后彻底清理并失效相关缓存。

## 已有测试覆盖

> 说明：以下引用为 `main@2fdef7b` 基线上已存在的测试文件（承接 Feature 963 / 962 / 961 / 959 / 957 等前置底座）。**“已有测试存在”不代表 Feature 960 新需求已有通过证据**；960 全部新增与升级行为当前均为**未实现 / 未执行**。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| A2UI 五类动作、Handoff 9 态契约与 Durable 枚举（`FR-04`, `UI-01/02`） | [a2ui-hitl-handoff.test.ts](../../../packages/shared/src/a2ui-hitl-handoff.test.ts)、[a2ui-actions.test.ts](../../../packages/shared/src/a2ui-actions.test.ts)、[agent-durable.test.ts](../../../packages/shared/src/agent-durable.test.ts) | 已覆盖 `HANDOFF_STATUSES`、`HANDOFF_MAX_HOPS=5`、`validateHandoffGuard`、既有动作白名单与 L1~L4 Durable 枚举单测（基线已有，960 未改动）。 | 960 新增 `delegation.retry` / `delegation.cancel`、3 类 Modal 枚举、`delegation_task_graph` / `handoff_receipt` Schema、`traceparent` 与 OTel 降级单测（T1）。 |
| 多租户 RLS 与静态 SQL 守卫（`BR-10`） | [rls.integration.test.ts](../../../packages/db/src/rls.integration.test.ts)、[tenant-guard.test.ts](../../../packages/db/src/tenant-guard.test.ts) | 已覆盖既有业务表 RLS 隔离与 `TenantIsolationViolationError` 守卫；未包含 960 新增表。 | 新增 `agent_handoffs` 的 `FORCE RLS`、无物理外键 DDL 及跨租户越权拦截验证（T2、TC-11）。 |
| Durable Runtime 账本、Wait/Signal、Turn 控制与超时扫表（`FR-01` ~ `FR-03`, `BR-04/05/12`） | [durable-runtime.pg-redis.integration.test.ts](../../../packages/agent-runtime/src/adapters/durable-runtime.pg-redis.integration.test.ts)、[agent-wait-signal-and-control.pg-redis.integration.test.ts](../../../apps/api/test/agent-wait-signal-and-control.pg-redis.integration.test.ts)、[worker-app.pg-redis.integration.test.ts](../../../apps/agent-worker/src/worker-app.pg-redis.integration.test.ts) | 已覆盖单 Thread 账本持久化、L3 Wait/Signal、主 Thread 人工等待 24h 超期与单线程 Turn Cancel/Pause/Steer（基线已有，无多 Thread 委派）。 | 960 主/子 Thread 同步与异步委派、确定性幂等键、子审批 24h 顺延与超期联动、父 `SUBAGENT` 15m 级联取消、父 Turn 完结防 Lost Wakeup 及父子级联取消（T3/T4/T5、TC-01~TC-04）。 |
| JEV 轻量裁决与 Model Runtime 流水线（`BR-07`, `FR-09`） | [jev.test.ts](../../../packages/model-runtime/src/capabilities/jev.test.ts)、[runtime-pipeline.test.ts](../../../packages/model-runtime/src/core/runtime-pipeline.test.ts) | 已覆盖 `jev.choice` / `jev.noul` / `jev.score` 驱动与模型调用基础流水线；无 `agent_trace_json` 落库对账。 | Handoff 边界快检 / 子任务质量快检超时降级，以及 `model_invocation_logs.agent_trace_json` 与跨进程 `traceparent` 对账（T3/T4/T5、TC-05、TC-09）。 |
| 双轨 SSE、商家端工作台与 HITL 审批（`FR-02`, `FR-03`, `UI-01/02`） | [agent-session-dual-track-sse.pg-redis.integration.test.ts](../../../apps/api/test/agent-session-dual-track-sse.pg-redis.integration.test.ts)、[merchant-workbench-approvals.pg-redis.integration.test.ts](../../../apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts)、[workbench.test.tsx](../../../apps/web-merchant/src/pages/workbench/workbench.test.tsx)、[a2ui-renderer.test.tsx](../../../packages/ui/src/ai/a2ui-renderer.test.tsx) | 已覆盖 L4 双轨 SSE、既有 `HitlApprovalCard` 与单线程工作台交互；未含协同任务卡、异步收件箱、交接回执卡与 3 类居中 Modal。 | `delegation_task_graph` / `handoff_receipt` / `async_inbox` 渲染与交互、子员工审批原位浮出与只读无权态、`agent.handoff` 复用 `decideApproval`、零抽屉与画廊登记（T5/T6、TC-01/03/04/05/12）。 |
| 管理端旧版 v1 回放/Fork/熔断、冷归档与前端路由（`FR-06` ~ `FR-12`, `UI-03`） | [agent-hitl-presets-skills-replay.pg-redis.integration.test.ts](../../../apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts)、[agent-cold-archive.pg-redis.integration.test.ts](../../../apps/job-worker/src/handlers/agent-cold-archive.pg-redis.integration.test.ts)、[App.test.tsx](../../../apps/web-admin/src/App.test.tsx) | 已覆盖旧版单线程 `replay`、无冻结证据的 v1 `fork`、熔断器后端原语、COS 冷归档及管理端 4 领域框架；管理端前端尚无「Agent 观测与回放」页面。 | Turn 级 TaskGraph 双视角投影、证据固定、Dry-Run Fork 双上下文隔离与 `PINNED_EVIDENCE` 零穿透、冷归档精确判定、脱敏 JSONL 导出、`web-admin` 双 Tab 页面与 `/observability` `/sessions` 重定向（T3/T5/T7、TC-06~TC-10、TC-12）。 |

## 待验业务用例

### TC-01：商家端多员工同步委派（`SYNC_WAIT`）、护栏边界、部分失败降级与补跑汇总

- **关联需求**：[PRD AC-01](../spec/PRD.md#ac-01主子-thread-同步委派护栏与部分失败降级)、[AC-03](../spec/PRD.md#ac-03子员工触发-l2l3-审批原位浮出超时顺延与父子级联取消)（`FR-01`, `FR-02`, `FR-06`, `BR-02`, `BR-03`, `BR-05`, `UI-01`）
- **前提与数据**：
  - 真实 PG 16 + Redis 7 环境；测试租户 A（已开通包含总管家及至少 3 位目标数字员工的套餐，积分余额充足，设 1 个单店测试账号）。
  - 预置 1 位目标子员工在某子步骤中返回可控失败/超时，另构造 1 个 `depth = 2` 孙任务（如内容合规官复核）与 1 个超出子员工权限交集的越权工具调用意图。
- **操作步骤**：
  1. 以老板账号登录商家端工作台，向总管家下达需 3 位数字员工并行协作的复合指令（触发 `SYNC_WAIT`）。
  2. 观察工作台对话流实时渲染的「协同任务卡」进行中状态，展开子轨查看各员工行与 `depth = 2` 孙任务展示。
  3. 等待 2 位子员工成功、1 位子员工失败/超时并由父 Turn 完成汇总。
  4. 点击某成功子步骤的「查看结果」，再点击失败子项的「重试此项」，观察补跑过程与补充汇总。
  5. 另通过会话/后端触发深度 `> 2`（在 `depth = 2` 孙 Thread 尝试继续委派）及单 Turn 并发 `> 5`（一次委派 6 个子任务）边界。
- **预期结果**：
  1. 派发后父 Turn 挂起 `WAITING(SUBAGENT)` 释放推理槽；协同任务卡按 `COPY-01` 展示等宽数字进度，**不暴露** `threadId` / `runId` / 原始 JSON 堆栈；`depth = 2` 孙任务仅在对应子员工行下方以 1 行浅灰轻附属摘要展示（无多层嵌套树）。
  2. 子 Thread 严格遵守 `子 Preset ∩ 租户套餐权益 ∩ 父权限` 交集，越权工具调用被拒绝且不提权。
  3. 2 成 1 败后父 Turn 不崩溃，正常汇总 2 项成功产出；协同任务卡保留失败项的中文原因与「重试此项」按钮（无英文堆栈）。
  4. 点击「查看结果」打开居中 `Modal`（`modalKind: 'subagent_result'`，**无任何侧滑 Drawer**）；点击「重试此项」后，失败项切为补跑状态，补跑子 Turn 完工后在父 Thread 自动新增一条轻量补充汇总 Turn（**不篡改已完结的原父 Turn 终态**）；全部完成后卡片按 `COPY-02` 收敛为紧凑摘要且不弹成功弹窗。
  5. `depth = 2` 线程不挂载/拒绝继续委派，单 Turn 并发 `> 5` 返回结构化 `DELEGATION_LIMIT_EXCEEDED` 供总管家降级处理。
- **验证方式与证据**：真机 PG + Redis 集成测试（验证账本、权限交集、补跑 Turn 与护栏）+ AI 浏览器/人工在商家端工作台走查（保留协同卡进行中/部分失败/居中 Modal/完成收敛截图）。
- **清理**：删除本次测试会话、主/子 Thread/Turn/Ledger/Event 记录及对应 Redis 键，恢复租户 A 测试积分。

### TC-02：余额与套餐权益逾额预检最前置及并行预算防穿仓

- **关联需求**：[PRD AC-01](../spec/PRD.md#ac-01主子-thread-同步委派护栏与部分失败降级)（`FR-01`, `FR-04`, `BR-01`）、[DR-05](../review/design_review.md)
- **前提与数据**：
  - 测试租户 A1（积分余额低于 `3 × 单子任务起步预估分`）；测试租户 A2（积分充足，但套餐未开通目标员工 X 且未临时雇佣）；测试租户 A3（积分充足，父 Turn 设定有限 `maxRunCredits` 上限，如 `100` 点）。
- **操作步骤**：
  1. 使用租户 A1 在工作台触发需 3 路委派的指令（包含后续会触发 HITL 审批的高风险子意图）。
  2. 使用租户 A2 触发向未开通员工 X 的 `delegate_to_agent` 及跨会话 `handoff_to_agent`。
  3. 使用租户 A3 发起 3 路并行委派，检查派发后每个子 Turn 的预算切分与实际消耗上限。
- **预期结果**：
  1. 租户 A1 在最前置只读预检阶段即被拦截：**未创建任何子 Thread / 子 Turn / `DELEGATION` 账本，未弹出 HITL 审批卡，未产生真实 `Hold` 扣减**；对话流原位展示温和提示卡说明积分缺口并提供「去充值/升级套餐」（跳转白名单 `/settings/billing`）。
  2. 租户 A2 的委派与跨会话交接均在前置门禁被拦截（返回 `AGENT_ACCESS_DENIED`），未创建子 Thread 或目标新会话。
  3. 租户 A3 派发的 3 个子 Turn 各自获得切分后的 `maxRunCredits`，且三者预算之和严格 `<=` 父 Turn 当时剩余预算，不发生并行穿仓。
- **验证方式与证据**：真机 PG + Redis 集成测试（断言子表新增行数为 0、审批表为 0、积分账本无 Hold、预算之和 `<= remaining`）+ 工作台前端拦截提示卡截图。
- **清理**：清理测试租户 A1/A2/A3 的会话、账本与缓存。

### TC-03：异步委派（`ASYNC_DELEGATE`）回报与「待汇总收件箱」零打断及防 Lost Wakeup

- **关联需求**：[PRD AC-02](../spec/PRD.md#ac-02异步委派回报与待汇总收件箱零打断)（`FR-02`, `BR-04`, `UI-01`）、[DR-02](../review/design_review.md)
- **前提与数据**：
  - 测试租户 A，老板账号；预置 1 个耗时的异步子任务（`ASYNC_DELEGATE`）与 1 个会在父 Thread 触发 L2 HITL 审批的对话意图。
- **操作步骤**：
  1. 商家下达适合后台协同的指令，总管家发起 `ASYNC_DELEGATE` 并先行回复“已安排后台协同”。
  2. 商家在同一会话继续下达一个触发 L2 HITL 审批的指令，使父 Thread 进入 `WAITING(HITL_APPROVAL)`。
  3. 在父 Thread 等待审批期间，后台子任务完工并向父 Thread 投递结果（同时模拟并发重复投递同一 `idempotencyKey`）。
  4. 观察工作台审批界面与底部输入区变化，刷新浏览器页面验证状态还原，并点击底部轻胶囊预览。
  5. 商家在原位完成审批，等待父 Turn 结束并离开等待态。
  6. 另通过真机集成测试构造临界并发：父 Turn 处于 `RUNNING` 末尾正提交 `COMPLETED` 时，多路异步子任务同时完工回报。
- **预期结果**：
  1. 后台子任务完工后，父 `DELEGATION` 账本终态同步闭合（`COMPLETED`），结果暂存 `agent_thread_states(namespace='async_inbox')`，**当前审批卡不被打断、不刷新覆盖、不向主消息流插入汇报消息**。
  2. 底部输入区上方出现单行轻胶囊（`COPY-03`，如 `1 项后台协同已完成，当前确认结束后自动汇总`）；刷新页面后通过快照还原仍准确可见；点击胶囊通过 `INSPECT_NAV(async_inbox_preview)` 打开居中只读 Modal 预览（无 Drawer）。
  3. 商家完成审批、父 Turn 置终态后，收件箱在同事务内被原子清空并自动唤醒总管家在原会话完成原位汇总；重复投递同一 `idempotencyKey` **零重复汇总**。
  4. 临界并发场景下零 Lost Wakeup、多路并发回报零丢失。
- **验证方式与证据**：真机 PG + Redis 并发集成测试 + 双轨 SSE 与商家端工作台浏览器验证（保留审批中轻胶囊截图、居中预览弹窗截图、审批后自动汇总截图）。
- **清理**：清理会话、审批单、线程状态及 Redis Pub/Sub/缓存键。

### TC-04：子员工触发 L2/L3 审批原位浮出、24h 超时顺延、无权视角与父子级联取消

- **关联需求**：[PRD AC-03](../spec/PRD.md#ac-03子员工触发-l2l3-审批原位浮出超时顺延与父子级联取消)（`FR-02`, `FR-03`, `BR-05`, `BR-12`, `UI-01`）、[DR-03](../review/design_review.md)
- **前提与数据**：
  - 测试租户 A，准备老板/店长账号（具备审批权）与 `store_operator` 店员账号（无发布类 L2/L3 审批权）；预置可触发 L2 写工具审批的子员工任务。
- **操作步骤**：
  1. 以老板账号发起同步委派，使某子员工执行写工具触发 L2 HITL 审批；观察主对话流与协同任务卡变化，点击协同卡对应步骤的橙色「待确认」锚点。
  2. 验证超时顺延：在测试中将时间/扫表基准推进至派发后 20 分钟（超过 `SUBAGENT` 默认 15 分钟 Deadline，但小于审批 24h `expiresAt`），执行 `job-worker` 超时守护扫表。
  3. 分别验证三条分支：
     - 分支 A（同意）：老板原位点击同意审批；
     - 分支 B（拒绝）：新起一轮委派，老板原位点击拒绝审批；
     - 分支 C（24h 超期）：新起一轮委派，模拟审批超过 24h 到期后触发 `job-worker` 超时扫表。
  4. 切换 `store_operator` 无审批权账号发起相同委派并观察主对话流审批卡。
  5. 发起 1 批在途 `SYNC_WAIT` 子任务与 1 个在途 `ASYNC_DELEGATE` 子任务，随后对父 Turn 触发 `Cancel`；另测试对单个运行中子任务点击「取消此项」。
- **预期结果**：
  1. 子员工审批卡直接原位渲染在主对话流，头部明确显示发起子员工可读名称；协同任务卡对应步骤标橙色「待确认」，点击锚点可平滑滚动定位到该审批卡。
  2. 超过 15 分钟扫表时，因父 `DELEGATION` 账本 `deadlineAt` 已顺延至审批 `expiresAt`（24h），父 Turn 与子任务均**不被误判超时**。
  3. 分支 A 审批同意后子 Thread 续跑并最终唤醒父 Turn 汇总；分支 B 审批拒绝后子 Thread 返回结构化「已拒绝」结果给父 Turn 调整方案（非异常报错）；分支 C 24h 超期后**不向主对话流写入**“本次任务已自动结束”误导文本，而是将子 Turn 置 `FAILED(WAIT_TIMEOUT)` 并自动回调通知父 Turn 汇总。
  4. `store_operator` 视角下审批按钮置只读并展示「已提交店长/主理人审批」，接口直接提交审批返回 403。
  5. 父 Turn `Cancel` 强制级联取消全部在途 `SYNC_WAIT` 子 Turn（含 Hands 取消），**不误杀**在途 `ASYNC_DELEGATE` 子 Turn 并在反馈中提示跳过的后台任务数；对运行中子任务点击「取消此项」可单点中止并向父 Turn 投递取消结果。
- **验证方式与证据**：真机 PG + Redis 集成测试（覆盖 20m 不超时、24h 超期回调、15m 父超期级联取消孤儿子任务、级联 `Cancel` 与无权 403）+ 工作台双角色浏览器截图。
- **清理**：清理会话、审批单、委派账本及 Redis 信号键。

### TC-05：跨会话 9 态防环 Handoff 闭环、JEV 边界快检、权限门禁与交接回执卡

- **关联需求**：[PRD AC-04](../spec/PRD.md#ac-04跨会话-9-态防环-handoff-闭环与交接回执卡)（`FR-04`, `FR-05`, `BR-06`, `BR-07`, `UI-02`）、[DR-05 / D7](../review/design_review.md)
- **前提与数据**：
  - 测试租户 A（单店模式与多店模式各测 1 次），准备老板账号（具备 `lead.handoff`）与 `store_operator` 账号（无 `lead.handoff`）；预置「小红书获客官」与「企微私域销售」数字员工。
- **操作步骤**：
  1. **JEV 边界快检**：在获客官会话中输入未达高意向条件的普通咨询，验证 JEV 返回 `STAY` 时留在原会话不派发交接。
  2. **正常交接闭环**：以老板账号在获客官会话中触发高意向线索移交（`LEAD_TRANSFER` → 私域销售）；观察源会话「交接回执卡」，依次点击「查看交接单」与「进入跟进对话」，并检查左侧历史会话列表与目标会话顶部。
  3. **无权门禁复用审批流**：以 `store_operator` 触发需人工拍板的跨员工转交，验证落 `PENDING_GATE` 并在审批流生成 `hitl_approvals(actionType='agent.handoff')`；切换店长/老板账号通过既有审批流同意后，验证自动推进 `DISPATCHED` 并派生目标会话（另测拒绝推进 `REJECTED`）。
  4. **防环与超 5 跳拦截**：构造同一 `rootSessionId` 链路上目标员工成环（A → B → A）及 `hopCount = 5` 后第 6 次交接。
  5. **单店与无权跳转边界**：单店模式下核对回执卡与交接单隐藏门店列；以无权查看目标会话的账号查看原会话交接回执卡。
- **预期结果**：
  1. JEV 判定 `STAY` 时不写 `agent_handoffs`、不建新会话；JEV 超时或不可用时按降级规则放行不阻断主链路。
  2. 正常交接落库 `agent_handoffs`（`CREATED → DISPATCHED → ACCEPTED → COMPLETED`），目标新会话写入 `handoff_context` 并启动首轮 Turn；源会话渲染「交接回执卡」（`COPY-05`，显示可读员工名，无裸 `agentCode`）；点击「查看交接单」打开居中 `Modal`（`handoff_detail`，零 Drawer，含状态时间线与 `第 1 / 5 次交接`）；点击「进入跟进对话」跳转目标会话；左侧会话列表显示极轻 `交接 · 企微私域销售` 胶囊，目标会话顶部显示可折叠交接背景条。
  3. `store_operator` 触发后先落 `PENDING_GATE`，经既有审批流（无独立 `/handoffs/:id/approve` 接口）由具 `lead.handoff` 权限者批准后原子派发目标会话；拒绝则置 `REJECTED`。
  4. 成环或超 5 跳均被拦截置 `REJECTED`，源会话回执卡呈暖橙态并展示 `COPY-06`（「交接链路已达上限，已停止自动转交，请改为人工跟进」）。
  5. 单店模式隐藏门店列；无目标会话访问权时「进入跟进对话」按钮禁用并给出简短中文原因提示。
- **验证方式与证据**：真机 PG + Redis 集成测试（状态机跃迁、防环/超跳、审批联动、幂等去重）+ 工作台浏览器端到端截图。
- **清理**：清理源/目标会话、`agent_handoffs`、`hitl_approvals`、`agent_thread_states` 及 Redis 键。

### TC-06：Turn 级 TaskGraph 双端视角隔离、实时投影性能与冷归档超期提示

- **关联需求**：[PRD AC-05](../spec/PRD.md#ac-05turn-级-taskgraph-双端实时投影与性能)（`FR-06`, `BR-10`, `NFR-01`, `UI-03`）、[DR-07](../review/design_review.md)
- **前提与数据**：
  - 真实 PG 16 中存在 1 个包含主 Thread、3 个子 Thread（含 1 个 `depth = 2` 孙任务）、≤ 100 条账本记录及 1 次 Handoff 的真实会话 S1；
  - 准备 1 个热期内已备份 COS 但 PG 事件尚在的会话 S2（`coldArchiveFileId != null` 且 `events > 0`），以及 1 个已冷归档清理 PG 事件的会话 S3（`eventCount > 0`、`events = 0` 且 `coldArchiveFileId != null`）。
- **操作步骤**：
  1. 分别以商家端视角（`GET /api/v1/merchant/agent/sessions/:id/turns/:turnId/task-graph`）与管理端视角（`GET /api/v1/admin/agent/sessions/:id/replay?tenantId=...`）查询会话 S1。
  2. 对会话 S1 执行连续基准查询，统计单 Turn TaskGraph 投影 P95 耗时与 SQL 次数。
  3. 在管理端分别打开会话 S2 与 S3 的回放详情。
- **预期结果**：
  1. 双端投影出的主/子任务节点结构与状态完全一致；商家视角**不包含** `runId`、`threadId`、原始错误栈等技术内部字段且 `depth = 2` 已压平为轻附属摘要；管理端视角完整返回 `runId`、`stepSeq`、`entryKind`、`errorCode`、`evidenceCount`、`traceId` 与 Handoff 血缘链。
  2. 单 Turn TaskGraph 投影查询无 N+1（≤ 6 条 SQL），真实 PG 16 基准 P95 ≤ 200ms。
  3. 会话 S2 正常在线回放（**不误报**冷归档）；会话 S3 返回 `422 AGENT_SESSION_COLD_ARCHIVED`，管理端界面明确展示中文提示「该会话已归档至冷存储，暂不支持在线回放」，不渲染空时间线。
- **验证方式与证据**：真实 PG 16 集成测试与性能基准日志 + 管理端回放页 S2/S3 对比截图。
- **清理**：清理 S1/S2/S3 测试会话与相关表记录。

### TC-07：证据固定（Evidence Pinning）与管理端 Dry-Run Fork 零副作用沙箱复现对比

- **关联需求**：[PRD AC-06](../spec/PRD.md#ac-06证据固定evidence-pinning与-dry-run-fork-零副作用复现)（`FR-07`, `FR-08`, `BR-08`, `BR-09`, `UI-03`）、[DR-01 / DR-06](../review/design_review.md)
- **前提与数据**：
  - 测试租户 A 的真实会话包含：1 次 `kb_search`（命中知识库文档 D1 原版本内容）、1 次 `delegate_to_agent` 子任务结果、1 次外部写工具调用（如发布/外呼/发消息）。
  - 执行完成后，修改租户 A 的知识库文档 D1 内容为新版本，并记录修改前租户 A 的积分余额与原会话事件总数。
- **操作步骤**：
  1. 具备 `admin.agent.manage` 权限的管理员打开该会话的 TaskGraph 回放页，在右栏「步骤与证据」检查冻结证据列表。
  2. 切换至「沙箱复现」子签，选择目标 `threadId` 与起始 `fromStepSeq`，模式选择 `PINNED_EVIDENCE`（冻结证据确定性复现），点击「运行零副作用复现」。
  3. 保持 `PINNED_EVIDENCE` 模式，修改 `overrideUserText` 或 `presetVersion` 使模型查询入参与历史略有差异，再次运行复现。
  4. 切换模式为 `LIVE_REQUERY`（实时重查对比），再次点击「运行零副作用复现」。
  5. 核对外部写工具 Adapter 调用计数、租户 A 积分余额、原会话事件数与平台审计日志表。
- **预期结果**：
  1. 「步骤与证据」以结构化中文表单展示冻结证据（源名称、版本哈希、命中片段摘要，无裸 `JSON.stringify` 堆砌），文档 D1 修改后历史 `evidence_refs_json` 未被篡改。
  2. `PINNED_EVIDENCE` 模式复现命中原冻结证据摘要，并在对照区并列展示「原结果 vs 沙箱结果」与安全声明（`COPY-08`）；父 Thread 遇 `delegate_to_agent` 直接复用历史子任务结果，不递归派生子 Thread。
  3. `PINNED_EVIDENCE` 参数微调未精确命中时，按策略回退同工具历史快照（`TOOL_LEVEL_FALLBACK`）或显式返回空（`PINNED_MISS_EMPTY`）并记入 `pinnedEvidenceNotices`，**严禁静默穿透查库**。
  4. `LIVE_REQUERY` 模式使用源租户只读上下文命中修改后的文档 D1 新版本，并在对照区清晰标注 `evidenceDiffs` 差异。
  5. 全部复现过程中：外部写工具与 Handoff 100% 硬拦截并列于拦截清单（真实外部 Adapter 调用次数 `= 0`）、租户 A 积分余额零变化（仅展示模拟预估积分）、原会话零新增事件、平台审计日志新增完整 Fork 记录。
- **验证方式与证据**：真机 PG + Redis 集成测试（断言写 Adapter 计数 0、商家积分不变、原事件数不变、审计表新增记录）+ 管理端对照工作区截图。
- **清理**：清理测试知识库文档 D1、测试会话、审计测试记录及缓存。

### TC-08：管理端「Agent 观测与回放」双 Tab 巡检止血、下钻回放与权限隔离

- **关联需求**：[PRD AC-08](../spec/PRD.md#ac-08管理端agent-观测与回放双-tab-闭环与可读名称规范)（`FR-10`, `FR-11`, `BR-11`, `UI-03`）、[DR-10](../review/design_review.md)
- **前提与数据**：
  - 准备 2 个管理端账号：运维管理员（含 `admin.agent.read` + `admin.agent.manage`）、只读观察员（仅含 `admin.agent.read`）。
  - 准备 1 个无调用数据的冷启动时间窗/筛选条件，以及 1 批含正常、失败、委派、交接和 1 个正在运行中 Run 的测试会话。
- **操作步骤**：
  1. 运维管理员登录 `web-admin`，从左侧「运营与风控」进入「Agent 观测与回放」（并分别直接访问旧链接 `/observability` 与 `/sessions` 验证重定向）。
  2. 在 Tab 1「运行监控与熔断」检查 4 格 KPI 胶囊（先测零调用筛选，再测有数据时间窗）；点击「异常数字员工与工具排行」中的某异常行。
  3. 在 Tab 1「Agent 紧急熔断开关」面板针对某租户/数字员工开启熔断，完成后恢复关闭。
  4. 在 Tab 2「会话回放与沙箱」按租户名、门店、数字员工、状态、`traceId` 组合检索；检查列表主行与横向滚动时最右「操作」列表现。
  5. 进入运行中会话的 TaskGraph 详情页，点击「紧急强杀」并确认。
  6. 切换只读观察员账号重复访问 Tab 1 与 Tab 2，并尝试通过接口直接调用熔断、强杀、Fork、导出接口。
- **预期结果**：
  1. `/observability` 自动重定向至 `/agent-observability?tab=monitoring`，`/sessions` 自动重定向至 `/agent-observability?tab=replay`；导航、标题与面包屑均统一为「Agent 观测与回放」（`COPY-07`）。
  2. 零调用条件下成功率等指标显示 `—`（横线），**严禁显示虚假 `100%`**；点击异常排行行自动切换至 Tab 2 并带入对应筛选条件。
  3. 列表与详情主行均展示可读租户名、门店名、发起人名、主数字员工名（`sessionId` 仅置次行等宽小字）；宽表最右「操作」列固定可见（`sticky: 'right'`）。
  4. 熔断开关变更与「紧急强杀」均弹出 `AlertDialog` 二次确认，确认后真实生效并写入平台审计日志。
  5. 只读观察员可正常查看监控与回放，但熔断、强杀、沙箱复现、导出脱敏样本按钮均隐藏或禁用并提示所需权限，直接请求对应高敏接口一律返回 403。
- **验证方式与证据**：后端权限集成测试 + AI 浏览器/人工在 `web-admin` 走查双账号（保留双 Tab、零调用横线、下钻、二次确认弹窗及只读态截图）。
- **清理**：关闭测试熔断开关（清理 Redis 熔断键），清理测试会话与审计测试数据。

### TC-09：跨进程 W3C `traceparent` / OTel GenAI 追踪与 `model_invocation_logs` 精确对账

- **关联需求**：[PRD AC-07](../spec/PRD.md#ac-07w3c-traceparent-与-otel-genai-全链路串联对账)（`FR-09`, `NFR-02`, `UI-03`）
- **前提与数据**：
  - 本地启动 `api`、`agent-worker`、`job-worker`（分别测试未配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 与配置本地 Mock OTLP 接收端两种环境）。
- **操作步骤**：
  1. 携带自定义 W3C `traceparent` 请求头发起 1 次包含主 Thread 推理、子员工委派及异步守护的完整 Turn。
  2. 检查 `agent_turns`、跨进程结构化日志与 `model_invocation_logs.agent_trace_json` 中的追踪字段。
  3. 在管理端会话回放顶栏点击 `traceId` 一键复制，并点击「查看模型网关明细」跳转。
  4. 在未配置 `OTEL_EXPORTER_OTLP_ENDPOINT` 时重复执行 1 次普通 Turn，检查进程日志。
- **预期结果**：
  1. 跨 `api → agent-worker → model-runtime → job-worker` 全链路保持同一 W3C `traceId`（子 Span 正确派生新 `spanId`）。
  2. `model_invocation_logs.agent_trace_json` 精确记录与该 Turn 一致的 `{ sessionId, threadId, turnId, runId, stepSeq, agentCode }`，可按 `turnId` / `traceId` 精确核对 Token 与积分。
  3. 管理端「查看模型网关明细」准确跳转至 `/llm-gateway?tab=invocations&traceId=...` 并命中对应调用明细。
  4. 未配置外部 OTel Collector 时静默降级为结构化日志，零报错、零未捕获异常、不阻塞主链路。
- **验证方式与证据**：跨进程真机集成测试 + 管理端跳转截图与日志对账记录。
- **清理**：清理测试 Turn 与 `model_invocation_logs` 测试行。

### TC-10：脱敏只读 `SessionDatasetExportPort` 导出安全红线与审计留痕

- **关联需求**：[PRD AC-09](../spec/PRD.md#ac-09脱敏只读-sessiondatasetexportport-安全红线)（`FR-12`, `NFR-03`, `BR-11`, `UI-03`）
- **前提与数据**：
  - 构造 1 条包含以下合成敏感测试样本的会话：11 位中国大陆手机号、18 位身份证号、18 位统一社会信用代码/营业执照号、16~19 位银行卡号、`Bearer eyJ...` / `sk-...` / `ls_live_...` / `whsec_...` 密钥、客户姓名字段，且包含子员工委派结果与 1 次 HITL 人工改稿 Diff。
- **操作步骤**：
  1. 具备 `admin.agent.manage` 权限的管理员在管理端会话回放详情页点击「导出脱敏样本」并完成二次确认。
  2. 下载返回的 `.jsonl` 文件，逐行解析 JSON 结构并全文检索上述所有合成敏感原文。
  3. 检查平台审计日志表。
- **预期结果**：
  1. 导出接口返回 `application/x-ndjson`，每条 Turn 1 行有效 JSON，包含 `sessionMeta`、`turnId`、`traceId`、`taskGraph`、`messages`、`pinnedEvidences`、`hitlEditDiffs` 与自动推导的 `candidateLabels`（如 `HUMAN_EDITED`、`HAS_DELEGATION`）。
  2. 全文检索手机号、身份证号、营业执照号、银行卡号、密钥/Token 及敏感键名字段原文命中数为 **0**（100% 掩码脱敏）。
  3. 界面提示 `COPY-09`（「已导出脱敏 JSONL 样本并记录审计日志」），平台审计日志准确记录导出操作人、目标租户与会话 ID。
- **验证方式与证据**：自动化脱敏正反例单测 + 真机 PG 导出集成测试 + 管理端下载与文件内容检查证据。
- **清理**：删除本地下载的临时导出文件，清理测试会话与审计测试记录。

### TC-11：多租户四重隔离与跨租户越权拦截

- **关联需求**：[PRD BR-10](../spec/PRD.md#6-业务规则与约束rules)、`AGENTS.md` 铁律 7
- **前提与数据**：
  - 真实 PG 16 中同时准备租户 A 与租户 B 的活跃会话、子委派 `delegationId` 与跨会话 `handoffId`。
- **操作步骤**：
  1. 使用租户 A 的商家认证凭证，依次请求租户 B 的 `GET /merchant/agent/sessions/:bSessionId/turns/:bTurnId/task-graph`、`POST /merchant/agent/delegations/:bDelegationId/retry`、`POST /merchant/agent/delegations/:bDelegationId/cancel`、`GET /merchant/agent/handoffs/:bHandoffId`。
  2. 使用非超管 `lingshu_app` 角色连接 PG，在 `app.current_tenant_id = tenantA` 会话上下文中直接查询 `agent_handoffs`。
  3. 检查迁移脚本 `0024_multi_agent_handoffs_and_trace.sql` 与静态门禁。
- **预期结果**：
  1. 所有跨租户商家接口请求一律返回 403/404，响应体不包含任何租户 B 信息，租户 B 任务与交接单状态零变更。
  2. 数据库 RLS 仅返回租户 A 记录，零泄漏租户 B 的 `agent_handoffs` 行。
  3. 迁移 SQL 零 `FOREIGN KEY` / `REFERENCES`，全表全字段含中文 `COMMENT` 与 `FORCE ROW LEVEL SECURITY`；`pnpm check:constraints` 租户隔离门禁（T1/T2）全绿。
- **验证方式与证据**：真机 PG RLS 集成测试（传入 `TEST_RLS_DATABASE_URL`）+ API 越权测试 + CLI 门禁输出。
- **清理**：清理租户 A/B 测试数据与 Redis 键。

### TC-12：Feature 957 视觉对齐、UI 架构门禁（U1~U8）、可访问性审计与暂缓项边界核对

- **关联需求**：[PRD AC-10](../spec/PRD.md#ac-10957-视觉风格对齐ui-架构门禁与可访问性逐行审计)（`NFR-04`, `UI-01` ~ `UI-03`, `RES-05`）、[PRD §7.1 DEF-01~DEF-04](../spec/PRD.md#71-暂缓演进登记表deferred-backlog--避免遗忘)
- **前提与数据**：
  - T6 与 T7 全部前端与 `@lingshu/ui` 实现完成。
- **操作步骤**：
  1. 在工作空间根目录执行 `pnpm check:constraints`；打开管理端组件画廊 `/ui-preview` 检查新增 `@lingshu/ui` 业务卡登记。
  2. 对照 Feature 957 冻结设计系统（`PAGE_PATTERNS.md` / `WORKBENCH_UI.md`）走查商家端工作台（协同卡、交接卡、异步收件箱胶囊、3 类居中 Modal）与管理端「Agent 观测与回放」双 Tab 页面。
  3. 按 `web-design-guidelines` 对本次新增/修改的全部前端组件执行离线逐行可访问性与交互审计。
  4. 核对暂缓演进边界（`DEF-01` ~ `DEF-04`）。
- **预期结果**：
  1. `pnpm check:constraints` 全部门禁通过（零紫色、U4 业务侧零颜色/字阶/圆角/阴影类、零原生表单控件、U5 新增业务卡已登记画廊、U7 工作台零抽屉、U8 业务卡禁直调网络）。
  2. 双端视觉与 957 基线一致（浅云冷灰底板 `#f4f7fb`、极细冷灰描边、深海蓝主标题、`760px` 阅读列、`28px/13px` 紧凑钮、零 Emoji、等宽数字、零调用显示 `—`）。
  3. `web-design-guidelines` 离线逐行审计输出 `file:line` 报告，P0/P1 缺陷清零。
  4. 未越界实现暂缓 UI（商家端无独立「交接中心」后台列表、无手动同步/异步切换开关；管理端无独立 Eval 样本集后台或全局火焰图页），但对应底层表、端口、OTel 属性与委派模式枚举底座已就绪。
- **验证方式与证据**：CLI 门禁执行日志 + `/ui-preview` 与双端页面截图 + `web-design-guidelines` 离线逐行审计报告。

## 待确认与补齐事项

### 1. 开发阶段必须补齐的测试缺口（交由 T1 ~ T7 实施流程负责）

> 以下为单元、组件与底层真机集成测试缺口，由实施流程在对应任务中编写并跑通，本计划不再将其展开为第二套自然语言用例：

| 对应任务 | 必须补齐的开发测试项 | 验证类型与关键断言 |
|---|---|---|
| **T1**（`packages/shared`） | `trace-context.test.ts` + 扩展 `a2ui-actions.test.ts` / `agent-durable.test.ts` | W3C `traceparent` 编解码与子 Span 派生、无 OTLP 端点静默降级；新增动作白名单、Modal 枚举与业务卡 Zod Schema。 |
| **T2**（`packages/db`） | `agent_handoffs` 与 `agent-task-graph.repo.ts` 真实 PG 集成测试 + `rls.integration.test.ts` 扩展 | 迁移 `0024` 真机可执行、无物理外键、`FORCE RLS` 跨租户隔离、索引与批量 6 表投影无 N+1。 |
| **T3**（`packages/agent-runtime`, `packages/model-runtime`） | 证据固定、TaskGraph 双视角纯函数、Dry-Run Fork 双上下文与 `PINNED_EVIDENCE` 零穿透、Spill 有界并发（并发度 5 / 上限 50）、强脱敏导出、`agent_trace_json` 落库测试 | 覆盖 `DR-01`、`DR-06`、`DR-07`、NFR-01（P95 ≤ 200ms）与 NFR-03（100% 脱敏掩码）。 |
| **T4**（`apps/agent-worker`, `apps/job-worker`） | 同步/异步委派真机 PG + Redis 集成测试 + `agent-wait-deadline-sweep` 扩展测试 | 覆盖确定性幂等键防重放（`DR-04`）、目标员工套餐权益前置校验（`DR-05`）、父 Turn 终态原子消费 `async_inbox` 防 Lost Wakeup（`DR-02`）、子审批 24h 顺延与超期回调及父 `SUBAGENT` 15m 级联取消（`DR-03`）、Handoff 超时扫表。 |
| **T5**（`apps/api`） | 商家端委派/交接路由、Handoff 复用 `decideApproval`（`DR-05/D7`）、父子级联 `Cancel`（BR-12）、管理端检索/回放/Fork/导出权限与审计真机 PG + Redis 集成测试 | 覆盖 403/404 越权拦截、幂等键防重、冷归档 `422` 精确判定、平台审计日志留痕。 |
| **T6**（`packages/ui`, `apps/web-merchant`） | `delegation-task-graph-card`、`handoff-receipt-card`、`async-inbox-capsule` 组件单测（含状态矩阵与键盘可访问性）+ `workbench.test.tsx` 扩展 | 覆盖五类动作、3 类居中 Modal 零抽屉、子审批浮出与只读无权态、目标会话侧栏胶囊与顶部背景条。 |
| **T7**（`apps/web-admin`） | `AdminAgentObservabilityPage` 双 Tab 组件与交互单测 + 更新 [App.test.tsx](../../../apps/web-admin/src/App.test.tsx) 导航计数与重定向断言 | 覆盖零调用横线、异常下钻、二次确认弹窗、只读权限降权、`/observability` 与 `/sessions` 重定向；**注意**：[App.test.tsx](../../../apps/web-admin/src/App.test.tsx#L55) 当前断言管理端导航链接数为 `20`，T7 将 `/observability` 与 `/sessions` 收口为 `/agent-observability` 后需同步核对并更新该基线断言。 |

### 2. 验收前需准备的执行条件与待确认点

- **真机中间件连接**：执行后端集成测试与端到端验收前，需确保本地 PostgreSQL 16 与 Redis 7 已启动，并显式传入 `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL` 及 `TEST_REDIS_URL=redis://localhost:6379/0`。
- **超时边界验收时钟注入（TC-04）**：15 分钟 `SUBAGENT` 超期与 24 小时审批超期在真机验收时需通过测试环境时间基准参数（`now` 注入）或短 Deadline 配置触发 `job-worker` 扫表，无需真实等待 24 小时。
- **PRD / 设计歧义核查结论**：经逐条比对 `spec/PRD.md`、`design/TECH_DESIGN.md` 与 `review/design_review.md`，未发现未决产品或业务规则歧义（DR-01 ~ DR-10 已全部收口）。仅需在 T7 实施时同步处理上述 `apps/web-admin/src/App.test.tsx` 既有导航数量断言变更。
