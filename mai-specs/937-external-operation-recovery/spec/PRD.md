# PRD：P07 外部调用与异步任务恢复

> 状态：草案 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 风险等级：L4（外部受理、资金冻结与至多一次结算）

[返回需求简报](../BRIEF.md) · [原始需求与决策](../context/REQUIREMENTS.md)

## 1. 背景与目标（Why）

- **背景/痛点**：在向外部模型供应商提交异步媒体生成等不可逆外部请求时，若上游已受理并返回任务 ID，但本地 PG 写入 `QUEUED` 失败（瞬断、锁冲突或进程退出），或网络回包丢失导致受理结果未知，现行实现存在五类隐患（审计项 D10 及 940 遗留缺口）：
  1. 缺少可复用的跨业务域「外部操作 5 态恢复公共契约」，状态机逻辑硬编码于 `model-runtime` 内部；
  2. 上游已返回 `vendorTaskId` 但本地 PG 写入失败时，内存中的 `vendorTaskId` 丢失，后续巡检无法自动晋升恢复；
  3. 错误分类器对无法识别的本地/持久化异常默认标记为 `retryable: true` 且 `countsAsCircuitFailure: true`，可能把本地故障误计为上游熔断；
  4. 积分结算（`settleCommit`）与作业终态落库未解耦，且作业进入 `TIMEOUT` 后收到的迟到成功回调被静默丢弃，缺少对账依据；
  5. 当供应商无法回查受理结果（真 `UNKNOWN`）时，既未自动登记 952 `recovery_cases` 异常案件，又被仓储 CAS 硬拦截导致连管理员也无法带证据核销结案。
- **目标**：
  1. 沉淀一套可跨业务域复用的「外部调用与异步任务恢复」公共契约（5 态生命周期、独立结算状态、三态错误归类、回执暂存与对账恢复协议）；
  2. 以「异步媒体生成任务提交后落库失败」为唯一试点完成端到端闭环（自动恢复、防重复外调、防误计熔断、至多一次结算、迟到成功留证、真 `UNKNOWN` 安全转人工核对）；
  3. 交付按需规则更新、可自动化静态门禁（纳入 `pnpm check:constraints`）、真机 PG+Redis 故障回归证据，并同步清零本批次剩余可修复技术债（D18 知识库驳回结算解耦、D23 OAuth/API Key 授权完成条件校验；D12 已在 941 结清，支付/连接器/KYB 已在 952 闭环）。
- **成功指标**：
  - 模拟上游返回 `vendorTaskId` 但 PG 写 `QUEUED` 失败/进程退出时，0 次重复外调、0 次误计上游熔断、100% 通过暂存回执自动晋升恢复并至多结算 1 次；
  - 模拟回包丢失/真 `UNKNOWN` 时，0 次自动释放冻结、100% 登记 `recovery_cases` 并支持管理员三态带证据结案；
  - 模拟明确拒绝（如 400/422/429）时，100% 保留原有合法切备与释放冻结能力。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家端发起方 / Agent Runtime | 发起异步文生图/文生视频任务时遭遇本地 PG 瞬断或进程退出 | 作为调用方，我希望上游已受理的任务不会因本地落库失败而被重复派发或误扣多次积分，且系统能自动找回任务号继续完成交付。 | FR-01, FR-02, FR-03, FR-04 |
| US-02 | 平台值班运维 / 管理员 | 外部提交超时/回包丢失且供应商无法按业务键回查（真 `UNKNOWN`），或任务超时后收到迟到成功回调 | 作为平台管理员，我希望系统自动生成异常案件保留冻结与核账证据，并在我核实供应商账单后支持受控的三态裁决（补录任务号恢复 / 确认未受理核销 / 人工结案），避免任务永久卡死或资损。 | FR-05, FR-06 |
| US-03 | 平台研发 / 后续迁移方 | 第三阶段迁移知识库（D12）、驳回结算（D18）、授权完成（D23）及支付/连接器等外部调用 | 作为研发人员，我希望有一套明确的公共契约、正反例及自动化静态门禁，避免同类“把外部受理与本地写入混为一谈”的缺陷复发。 | FR-01, FR-07 |

## 3. 总体业务流程

### BF-01：外部异步任务提交、暂存自愈与对账恢复

**参与者与起止**：调用方（商家/Agent）、`model-runtime` 异步引擎、外部模型供应商、Redis 回执暂存箱、PostgreSQL、`job-worker` 巡检与 952 `recovery_cases` 异常案件流。起于提交请求，止于任务进入终态（`SUCCEEDED` / `FAILED` / `TIMEOUT` / `CANCELLED`）或人工核销结案。

```mermaid
flowchart TD
    A["1. PENDING 占位 + 占槽 + 预冻结 Hold"] --> B["2. 认领派发 SENDING + 绑定 Hold"]
    B --> C["3. 外调供应商 submitToVendor"]
    C --> D{"外调结果分类"}
    D -->|"明确拒绝 (4xx/429非超时)"| E["写 REJECTED + 释放 Hold + 按策略计熔断"]
    E -->|"可切备"| B
    E -->|"不可切备"| F["终态 FAILED"]
    D -->|"已受理 (拿到 vendorTaskId)"| G["4. 写 PG QUEUED + ACCEPTED"]
    G -->|"成功"| H["入队轮询 -> 转存 -> 独立结算 -> SUCCEEDED"]
    G -->|"本地 PG 写失败"| I["同 claimId 短退避重试 + 写 Redis 回执暂存箱"]
    I -->|"重试成功"| H
    I -->|"仍失败/进程退出"| J["不切备/不计熔断/保留 Hold"]
    J --> K["5. 巡检从 Redis 拾取回执 -> 自动晋升 QUEUED"]
    K --> H
    D -->|"结果未知 (超时/5xx/断连无任务号)"| L["写 UNKNOWN + 不切备/不计熔断/保留 Hold"]
    L --> M["超宽限期无回执 -> 登记 recovery_cases"]
    M --> N["平台管理员三态带证据裁决"]
```

**流程说明**：
- 外调前先将状态推进至 `SENDING` 并绑定 `claimId` 与 `holdId`（BR-01）；
- 仅「上游明确拒绝」可回到候选循环切换备渠道（FR-03 / BR-02）；
- 上游已返回 `vendorTaskId` 但本地 PG 写入失败时，先在进程内做同 `claimId` 短退避写回，同时写入 Redis 暂存回执凭据，即便进程退出也可由巡检自动拾取晋升 `QUEUED`（FR-02 / BR-03）；
- 无法取回任务号的真 `UNKNOWN` 不得自动解冻，超时后登记 `recovery_cases` 由管理员三态裁决（FR-06 / BR-05）；
- 结算凭据与作业终态独立保存，确保最多一次有效结算（FR-04 / BR-04）；超时后迟到成功不逆转 `TIMEOUT`，留证登记 `recovery_cases`（FR-05 / BR-06）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台沉淀外部操作公共恢复契约 | 外部操作阶段、错误分类上下文、结算进度与回执凭据结构 | 在 `@lingshu/shared` 定义可复用的外部操作公共契约：5 态阶段（`UNSUBMITTED / REJECTED / ACCEPTED / UNKNOWN / COMPLETED`，兼容并映射 `model_async_jobs.dispatch_state`）、独立结算进度结构（`UNSETTLED / COMMITTED / RELEASED / INTERRUPTED` + `ledgerId`）、三态错误归类原语（`UPSTREAM_REJECTED / UPSTREAM_UNKNOWN / LOCAL_PERSISTENCE_FAILURE`）与 Redis 回执暂存 Key 规范。 | 公共类型、状态机守卫与错误归类纯函数可被 `model-runtime` 及后续业务直接复用。 | 无 |
| FR-02 | 异步媒体生成提交时上游已返回 `vendorTaskId`，但本地 PG 写 `QUEUED` 失败或进程退出 | `jobId`、`claimId`、`vendorTaskId`、`providerId`、`modelKey`、`billingMultiplierBps`、`supportsWebhook` 等回执凭据 | 1) 本地写 PG 失败时严禁进入备候选循环、严禁计入上游熔断、严禁释放 Hold；<br>2) 立即将回执凭据写入 Redis 暂存箱（带 `tenantId` 隔离前缀，TTL 覆盖作业最大生存期）并执行有限次同 `claimId` 短退避写回重试；<br>3) 若当次写回仍失败或进程崩溃，`reconcileStaleAsyncJobs` 与 `processAsyncPollTick` 恢复入口按 `(jobId, claimId)` 从 Redis 读取暂存回执，CAS 晋升为 `QUEUED` + `ACCEPTED` 并补投轮询任务，晋升成功后清理暂存 Key。 | 上游已受理任务在 PG 瞬断或进程退出后自动恢复并完成交付，0 重复外调、0 误计熔断。 | FR-01, FR-03 |
| FR-03 | 外部提交或查单捕获到异常 | 原始异常对象、调用阶段标记（外调前 / 外调中 / 外调已返回后本地落库） | 升级错误分类器，明确区分「上游明确拒绝」「上游结果未知」「本地/持久化故障」：<br>1) 仅外调阶段收到明确 HTTP 拒绝（如 400/401/403/422/429 非超时）归为 `UPSTREAM_REJECTED`，允许释放原 Hold、按策略计熔断并合法切换备候选；<br>2) 外调超时、5xx、连接中断归为 `UPSTREAM_UNKNOWN`，禁止切换备候选、禁止自动释放 Hold；<br>3) 本地 PG/Redis/序列化等非上游异常归为 `LOCAL_PERSISTENCE_FAILURE`，`countsAsCircuitFailure` 恒为 `false`，绝不触发上游熔断。 | 本地故障不再误触发上游熔断；明确拒绝保留原有合法切备能力。 | FR-01, FR-02 |
| FR-04 | 异步媒体作业完成转存准备结算，或结算成功后写 `SUCCEEDED` 终态失败 | `jobId`、`holdId`、转存成品列表、实际计量单位 | 将结算进度与作业终态独立记录于 `dispatch_state.settlement`：<br>1) 媒资转存完成后先持久化已转存成品摘要（防二次转存）；<br>2) `settleCommit` 成功后立即记录 `settlement = { status: 'COMMITTED', ledgerId, chargedPoints, costCnyMicros, settledAt }`；<br>3) 若随后 `finalizeJobAsTerminal(SUCCEEDED)` 失败，重跑时检测到已 `COMMITTED` 则跳过重复转存与重复扣费，直接复用既有 `ledgerId` 完成 `SUCCEEDED` 落库。 | 作业完成至多发生一次有效结算，重放幂等。 | FR-01 |
| FR-05 | 收到重复 Webhook 回调，或作业已进入 `TIMEOUT` 终态后收到迟到回调 / 对账发现上游已完成 | `jobId`、Webhook 令牌与渠道编码 | 1) 重复回调经幂等键与分布式锁防重，已 `SUCCEEDED/FAILED/CANCELLED` 终态幂等忽略不重复结算；<br>2) 若作业已置 `TIMEOUT`（终态不可逆）且存在 `vendorTaskId`（或回调带来回查唤醒），系统执行一次只读回查确认上游状态；若上游实际已 `SUCCEEDED`，严禁逆转 `TIMEOUT` 终态，而是在 `dispatch_state` 记录迟到成功证据（`lateOutcome`）并自动登记 952 `recovery_cases`（`kind = 'MODEL_ASYNC_LATE_SUCCESS'`），由对账与人工核清。 | 守住终态不可逆不变量，同时完整保留迟到成功核账证据。 | FR-04, FR-06 |
| FR-06 | `SENDING/UNKNOWN` 作业超过宽限期且无暂存回执（真 `UNKNOWN`），以及平台管理员执行人工裁决 | 巡检扫描发现的滞留 `UNKNOWN` 作业；管理员裁决指令（`action`、`evidenceRef`、`reason`、可选 `vendorTaskId`） | 1) 巡检将滞留 `UNKNOWN`（超 2 分钟且无 Redis 回执）标记 `phase = 'UNKNOWN'`，保持冻结 `INTERRUPTED` 不自动释放，并在 `recovery-scan.job` 自动登记 952 `recovery_cases`（`kind = 'MODEL_ASYNC_DISPATCH_UNKNOWN'`）；<br>2) 提供平台管理员受控裁决能力（带审计与证据必填）：<br>  - `ATTACH_RECEIPT`：补录核实到的 `vendorTaskId`，CAS 晋升 `QUEUED` + `ACCEPTED` 并入队轮询；<br>  - `CONFIRM_NOT_ACCEPTED`：确认上游未受理，放行释放 Hold 并置 `CANCELLED`；<br>  - `MANUAL_CLOSE`：确认上游已扣费且无法取回成品，按人工核销结论置 `FAILED`（可选按冻结核销或免单释放）并落审计；<br>3) 所有自动化路径（巡检、租户取消）仍严格禁止释放 `UNKNOWN` 冻结。 | 真 `UNKNOWN` 作业不再永久卡死，完整接入 952 告警、升级与复核闭环。 | FR-05 |
| FR-07 | 完成试点闭环后的工程防复发沉淀 | 规则文档、静态门禁脚本、技术债清单 | 1) 按需补充 [09-state-machine-recovery.md](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/.agents/rules/09-state-machine-recovery.md) 的外部受理凭据暂存与 `UNKNOWN` 人工核对约定；<br>2) 在 `scripts/constraints/` 新增可自动化静态门禁（纳入 `pnpm check:constraints`），拦截本地/提交期未知异常误计熔断、放宽自动化路径释冻守卫及裸调 `releaseHold` 反模式；<br>3) 核对本批次全部债务清零状态（D12 已于 941 修复，支付/连接器/KYB 已于 952 闭环）。 | 防止同类缺陷复发，本批次 4 项关联技术债（D10、D12、D18、D23）全部清零。 | FR-01 ~ FR-06, FR-08, FR-09 |
| FR-08 | 知识库文档安全审核驳回（D18） | `kb-ingest.pipeline.ts` `REJECTED_UNSAFE` 分支与已消耗子调用计量明细 | 复用同文件 `READY` 分支现成模式：在同事务内先执行 `creditRepository.saveHoldMeteringSnapshot` 持久化计量快照并保留 `activeHoldId`，再落库 `status: 'REJECTED_UNSAFE'`；随后在 `try/catch` 内独立调用 `settleAggregated` 成功后才清零 `activeHoldId: null`。若结算异常，绝不掉入外层 `catch` 覆写为 `FAILED` 或免单释放 Hold，保留 `REJECTED_UNSAFE` + `activeHoldId` 待独立补结。 | 审核驳回与结算进度彻底解耦，避免驳回文档被覆盖成 `FAILED` 或免单泄漏。 | FR-01, FR-04 |
| FR-09 | OAuth 2.1 / API Key 授权流程与完成唤醒（D23） | `buildAuthorizeUrl`、`handleOAuthCallback`、`completeApiKeyAuthRequest` 的 `connectorId` / `authRequestId` / `grantedScopes` | 补齐三处完成条件校验：<br>1) `buildAuthorizeUrl` 携带 `authRequestId` 时校验 `authReq.connectorId === input.connectorId`，不匹配返回 403/422；<br>2) `handleOAuthCallback` 在 `transitionAndSignal` 前校验本次或已存储凭证的 `grantedScopes` 覆盖 `authReq.requestedScopes`（不足时拒绝唤醒并置明确错误/保留挂起）；<br>3) `completeApiKeyAuthRequest` 在 `transitionAndSignal` 前核验对应作用域的有效凭证确实已存在于凭证保险箱中，不存在则拒绝唤醒。 | 杜绝错配连接器、缺 Scope 或无凭证场景错误唤醒挂起 Turn。 | FR-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-02（变更既有 `submitAsyncModelJob`） | 异步媒体生成提交流程 | `SubmitAsyncJobInput` | 原行为：写 `QUEUED` 失败直接抛 `409 Conflict` 且丢失内存 `vendorTaskId` → 本次行为：接入统一错误分类 + Redis 回执暂存 + 短退避写回重试 + 巡检自动拾取晋升 `QUEUED`。 | 保持 `AsyncJobHandle` 返回契约兼容，增强持久化失败自愈。 | FR-02 |
| FR-06（变更既有 `releaseStuckHoldPlatform`） | 平台管理员人工处理卡死异步作业 | `jobId`、`actor` | 原行为：仅允许 `phase in ('READY', 'REJECTED')`，`UNKNOWN` 作业无法处理 → 本次行为：保留原有 `releaseStuckHoldPlatform` 对 `READY/REJECTED` 的语义，并新增显式带证据的 `resolveUnknownDispatchPlatform` 三态裁决入口（同时供 `recovery_cases` 核销复核联动）。 | 自动化路径依然零放宽，管理员有安全受控的人工核销通道。 | FR-06 |

## 5. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束（含核心不变量与反例） | 关联需求 |
|---|---|---|
| BR-01 | **先留证后外调（Write-Ahead Dispatch Claim）**：发出任何外部供应商提交请求前，必须先在 PG 事务内将 `dispatch_state.phase` 推进至 `SENDING`、生成唯一 `claimId` 并绑定 `holdId`；未取得有效 `claimId` 不得外调。**反例**：未落 `SENDING` 即外调导致进程崩溃后无追踪依据。 | FR-01, FR-02 |
| BR-02 | **禁止已受理/未知态盲目切备与自动解冻**：一旦进入 `SENDING` 且未收到明确拒绝（`UPSTREAM_REJECTED`），严禁切换到下一候选供应商重投，严禁在自动化路径释放 `holdId` 或将任务置 `FAILED/CANCELLED`。仅 `UPSTREAM_REJECTED` 允许释放原 `holdId` 并合法切备。**反例**：上游已返回任务 ID 但本地 PG 报错后切备渠道重投导致双次计费。 | FR-02, FR-03 |
| BR-03 | **本地故障不误计上游熔断**：PG 写入失败、Redis 异常、本地序列化错误等 `LOCAL_PERSISTENCE_FAILURE` 严禁调用 `circuitBreaker.recordFailure`。**反例**：数据库瞬断导致正常上游模型被错误熔断。 | FR-03 |
| BR-04 | **至多一次有效结算与终态独立**：业务终态与结算进度独立记录；`settleCommit` 成功后必须先落 `ledgerId` 凭据，重试/重复回调/恢复流程严禁触发二次有效扣费。**反例**：结算成功但写 `SUCCEEDED` 失败后重跑导致双扣。 | FR-04, FR-05 |
| BR-05 | **真 `UNKNOWN` 强制转人工且仅限平台管理员带证据裁决**：自动化路径永不释放 `UNKNOWN` 冻结；仅持有平台运维权限的管理员可提供 `evidenceRef` 与 `reason` 执行三态裁决，并写入完整审计日志与 `recovery_cases` 复核联动。**反例**：租户侧取消接口或定时巡检绕过限制直接释放 `UNKNOWN` 冻结。 | FR-06 |
| BR-06 | **终态不可逆与迟到成功留证**：`TIMEOUT` / `SUCCEEDED` / `FAILED` / `CANCELLED` 不可逆转为其他作业状态；`TIMEOUT` 后收到迟到成功只记录核账证据并登记 `recovery_cases`，不自动覆写终态或补发成功回调。**反例**：`TIMEOUT` 后迟到回调强行改 `SUCCEEDED` 导致上游 Agent 状态错乱。 | FR-05 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **多租户与零残留隔离**：Redis 回执暂存 Key 强制带租户前缀 `ls:{tenantId}:ext_op:receipt:{jobId}:{claimId}`；所有真机集成测试在 `afterAll/finally` 彻底清理 PG/Redis 临时数据。 | 真实 PG 16 + Redis 7 集成测试与 `pnpm check:constraints` 门禁验证。 |
| NFR-02 | **零真实付费外调破坏性测试**：所有故障注入（PG 写失败、回包丢失、进程退出模拟、重复回调、迟到成功）均通过受控测试桩/协议驱动替身驱动真实 PG + Redis 执行，不调用真实付费供应商。 | 真机集成测试套验证。 |

## 6. 范围与边界（Scope）

- **包含**：
  - `@lingshu/shared` 外部操作 5 态恢复公共契约、错误分类原语与 Redis Key 规范（FR-01）；
  - `@lingshu/model-runtime`、`@lingshu/db`、`apps/job-worker`、`apps/api`（Webhook 与管理端受控裁决入口）的异步媒体生成试点完整闭环（FR-02 ~ FR-06）；
  - 952 `recovery_cases` 新增两类异常扫描与复核支持（`MODEL_ASYNC_DISPATCH_UNKNOWN`、`MODEL_ASYNC_LATE_SUCCESS`）；
  - D18（`packages/kb` 驳回结算解耦）与 D23（`packages/capability-hub` OAuth/API Key 授权完成条件校验）一并清零（FR-08、FR-09）；
  - 按需规则补充、可自动化静态门禁、真机 PG+Redis 故障回归测试（FR-07）。
- **不包含**：
  - 不新增独立的管理端前端页面（直接复用 952 既有异常待办与模型网关管理能力）；
  - 不重改已在 941/952 闭环的 D12 补投重放与稳定支付/退款/连接器写/KYB 状态机；
  - 不改动外部供应商真实协议与付费调用。
- **依赖**：
  - 已完成的 943（P04 真机测试夹具）、941（P02 幂等键与投递身份）、940（P03 分布式锁与 `dispatch_state` 列）、952（`recovery_cases` 异常案件与 `recovery-scan.job`）。

## 7. 验收标准（Acceptance Criteria）

### AC-01：上游返回任务 ID 但本地 PG 写 `QUEUED` 失败（自动暂存与恢复）

**关联**：FR-01, FR-02, FR-03, BR-01, BR-02, BR-03

- **Given**：路由策略配置主、备 2 个异步媒体生成候选模型；主候选 `submitToVendor` 返回有效 `vendorTaskId`，但随后的本地 PG 写 `QUEUED` 持续失败（模拟瞬断/故障注入）。
- **When**：发起 `submitImageJob` / `submitVideoJob`，随后故障恢复并触发 `reconcileStaleAsyncJobs`（或 `processAsyncPollTick`）。
- **Then**：
  1. 备候选请求次数为 `0`（禁止盲目切备）；
  2. 主候选上游熔断失败计数为 `0`（本地故障不误计熔断）；
  3. 原 `holdId` 保持活跃未释放，Redis 暂存箱存在对应 `(jobId, claimId)` 回执；
  4. 巡检恢复后作业自动晋升为 `QUEUED` + `ACCEPTED` 且 `vendor_task_id` 完整回填，Redis 暂存 Key 清理，最终轮询完成并仅结算 `1` 次。
- **验证方式**：真实 PG + Redis 集成测试（注入 PG 写失败，验证请求计数、DB 状态、Redis Key、熔断计数与账本流水）。

### AC-02：外调回包丢失 / 超时（真 `UNKNOWN`）禁止切备并转 `recovery_cases`

**关联**：FR-03, FR-06, BR-02, BR-05

- **Given**：主候选外调超时/断连（无 `vendorTaskId`），存在可用备候选。
- **When**：提交失败后经过宽限期，执行 `reconcileStaleAsyncJobs` 与 `recovery-scan.job`。
- **Then**：
  1. 备候选请求次数为 `0`；
  2. `dispatch_state.phase` 为 `UNKNOWN`，`holdId` 保持冻结不自动释放（超期后转 `INTERRUPTED`）；
  3. 租户侧调用 `cancelJob` 不释放冻结；
  4. `recovery_cases` 自动登记 1 条 `kind = 'MODEL_ASYNC_DISPATCH_UNKNOWN'` 的 `OPEN` 案件（多次扫描幂等去重）。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-03：进程退出模拟（`SENDING` 残留有/无 Redis 回执双分支）

**关联**：FR-02, FR-06, BR-01, BR-05

- **Given**：数据库存在 `status = 'PENDING'`、`dispatch_state.phase = 'SENDING'` 的崩溃残留作业，分别构造：① Redis 中存在对应 `claimId` 回执；② Redis 中无回执。
- **When**：新进程执行 `reconcileStaleAsyncJobs`。
- **Then**：
  1. 有回执分支：自动晋升 `QUEUED` + `ACCEPTED`，补回 `vendor_task_id` 并入队轮询；
  2. 无回执分支：转为 `UNKNOWN`，保留冻结不自动清理，等待人工案件处理。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-04：明确拒绝保留合法切备与释放原冻结

**关联**：FR-03, BR-02

- **Given**：主候选返回 HTTP `429`（非超时明确拒绝），备候选正常受理。
- **When**：发起异步媒体生成提交。
- **Then**：主候选原 `holdId` 立即释放，主候选按策略计入熔断，自动切换至备候选并成功进入 `QUEUED`。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-05：结算与终态分离及重复回调幂等（至多一次结算）

**关联**：FR-04, FR-05, BR-04

- **Given**：作业查单返回 `SUCCEEDED`，媒资转存与 `settleCommit` 成功，但首次 `finalizeJobAsTerminal(SUCCEEDED)` 写库失败；随后收到多次重复 Webhook 回调或轮询重跑。
- **When**：再次执行 `processAsyncPollTick`。
- **Then**：复用已持久化的 `settlement.ledgerId` 与已转存成品，完成 `SUCCEEDED` 落库；总有效扣费流水数严格等于 `1`，重复回调均幂等无副作用。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-06：超时后迟到成功（Late Success）不逆转终态并留证

**关联**：FR-05, BR-06

- **Given**：作业已持有 `vendorTaskId` 但因超时被 `expireDispatch` 置为 `TIMEOUT`（`holdId` 已 `markInterrupted`）。
- **When**：收到该作业的迟到 Webhook 回调（此时上游查单返回 `SUCCEEDED`）。
- **Then**：作业 `status` 保持 `TIMEOUT` 不逆转、不补发 `SUCCEEDED` 业务回调，但 `dispatch_state.lateOutcome` 记录上游成功证据，且 `recovery_cases` 自动登记 `kind = 'MODEL_ASYNC_LATE_SUCCESS'` 案件。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-07：真 `UNKNOWN` 管理员三态带证据裁决闭环

**关联**：FR-06, BR-05

- **Given**：存在处于 `UNKNOWN` 状态且已登记 `recovery_cases` 的异步作业。
- **When**：平台管理员分别对不同测试作业执行 `ATTACH_RECEIPT`、`CONFIRM_NOT_ACCEPTED`、`MANUAL_CLOSE`（必填 `evidenceRef` 与 `reason`）。
- **Then**：
  1. `ATTACH_RECEIPT`：写入 `vendorTaskId` 并晋升 `QUEUED` + `ACCEPTED`，入队恢复轮询；
  2. `CONFIRM_NOT_ACCEPTED`：释放 `holdId`、置 `CANCELLED` 并写审计日志；
  3. `MANUAL_CLOSE`：按核销结论落终态 `FAILED` 并写审计日志；
  4. 裁决完成后 `recovery-scan.job` 复核确认异常消除并关闭对应 `recovery_cases`。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-08：防复发门禁、规则与剩余迁移清单

**关联**：FR-07, NFR-01, NFR-02

- **Given**：代码实现与规则沉淀完成。
- **When**：执行 `pnpm check:constraints` 与受影响包 `typecheck` / 单测 / 真机集成测试。
- **Then**：新增静态门禁生效且全仓门禁通过，[09-state-machine-recovery.md](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/.agents/rules/09-state-machine-recovery.md) 已同步更新，技术方案附完整第三阶段剩余迁移清单，真机测试结束后 PG 与 Redis 零数据残留。
- **验证方式**：实际命令输出与日志核验。

### AC-09：知识库审核驳回与结算独立解耦（D18）

**关联**：FR-08, BR-04

- **Given**：知识库文档入库在内容安全审核返回 `passed: false`，存在 `holdId` 与子调用计量明细 `breakdown`。
- **When**：写入 `REJECTED_UNSAFE` 后执行 `settleAggregated` 抛出异常。
- **Then**：文档状态保持 `REJECTED_UNSAFE` 不被覆写为 `FAILED`；`activeHoldId` 保留不清空；计量快照已保存至冻结元数据；外层 `catch` 不免单释放 Hold。
- **验证方式**：真机 PG + Redis 集成测试 / 管道故障注入回归。

### AC-10：OAuth 2.1 / API Key 授权完成条件强校验（D23）

**关联**：FR-09

- **Given**：存在挂起授权请求 `authRequestId`（绑定 `connectorId = A`、`requestedScopes = ['read', 'write']`）。
- **When**：① 使用 `connectorId = B` 调 `buildAuthorizeUrl`；② OAuth 回调仅返回 `scope = 'read'`；③ 无有效凭证时调 `completeApiKeyAuthRequest`。
- **Then**：三种场景均被明确拒绝，且挂起 Turn 不被错误唤醒（`connector_auth_requests.status` 保持 `PENDING`）；当凭证存在且范围满足后才成功唤醒。
- **验证方式**：真机 PG + Redis 集成测试。

## 待确认事项

无（Stage 0 三项核心决策及 D18/D23 一并清零范围均已确认）。
