# 业务测试计划

[返回需求简报](../BRIEF.md)

> **当前阶段定位**：本计划为 **实现前 / 提测前业务测试计划**（仅规划，未执行；Feature 928 当前处于 `draft`，第 6 轮 L4 技术方案复评结论为**有条件通过（0 P0 / 2 P1 / 3 P2）**，尚未进入编码实施）。重点锁定 `PRD.md` 全部核心验收标准（`AC-01` ~ `AC-11`）、四档商业化权益、双 UI 门禁、五类 A2UI 契约，以及第 1~6 轮 L4 独立评审累计识别的 **10 项高风险测试缺口（`Gap-01` ~ `Gap-10`）** 与第 6 轮放行前置条件（`P1-6A` / `P1-6B`）。

## 范围与依据

- **目标 Feature**：`928-wecom-followup-wakeup-and-moments`（企微智能沉默唤醒、合规朋友圈养熟与私域反哺闭环）
- **Profile / 风险分级**：`standard` / **`L4`**（涉及四档套餐商业化配额、算力余额绝对 0 透支资金边界、批量外部联系人同步与多租户隔离、企微官方外发防骚扰与撤权并发锁、20 秒实时欢迎语硬窗、双入口 HITL 审批同步及 `/scrm` 双 UI 门禁）
- **有效需求来源**：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-12`、`930-FR-07` / `930-FR-08` / `930-TRIAL`、`BR-01` ~ `BR-12`、`NFR-01` ~ `NFR-05`、`AC-01` ~ `AC-11`、`UI-01`、`COPY-201` ~ `COPY-213`、四档商业化权益表）
- **架构与评审依据**：
  - [design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（六大业务不变量 `INV-01` ~ `INV-06`、数据模型、状态机、端口与任务分解 `T-01` ~ `T-09`）
  - [design/CODE_DESIGN.md](../design/CODE_DESIGN.md)（核心并发锁序、资金方案 A 结算与 A2UI 契约）
  - [review/design_review.md](../review/design_review.md)（第 1~6 轮 L4 独立评审累计 10 项业务测试缺口及第 6 轮放行前置条件 `P1-6A` / `P1-6B`）
  - [spec/prototype/index.html](../spec/prototype/index.html)（`/scrm` 四 Tab 轻工作台与 3 张工作台 A2UI 卡片交互基线）
- **明确不在本次验收范围**：Feature C（企微侧边栏 H5 AI 销售副驾驶、客户群活码与社群群发）、发版前全链路压测与安全渗透加固、企微代开发 `prod` 服务商协议栈、任何非官方外挂 Hook/RPA。

### L4 高风险评审缺口与用例映射总览

| 评审缺口编号 | 来源轮次与条款 | 高风险测试边界 | 映射用例 |
|---|---|---|---|
| **Gap-01** | 第 1 轮（AC-03 / BR-02） | 东八区跨月 3 天防骚扰冷却窗（`3/30` 触达、`4/1` 拦截） | `TC-03` |
| **Gap-02** | 第 1 轮 + 第 2 轮 `P1-R4` + 第 4 轮 `P1-4C` | 外部已受理本地写库失败 24h 暂存箱补偿 + 952 `wwdisp_*`/`wmom_*` 核销关单 | `TC-06` |
| **Gap-03** | 第 1 轮（AC-06） | 934 目标门店未初始化 GEO 名片页反哺返回 `GEO_ANCHOR_NOT_FOUND` 且原洞察保持 `PENDING` | `TC-12` |
| **Gap-04** | 第 1 轮 + 第 4 轮 `P1-4J` | 存量同步 5,000 上限（N-1/N/N+1）、跨 3 页跨成员游标切换与防 N+1 SQL 次数回归（单页 ≤ 15 次） | `TC-01` |
| **Gap-05** | 第 2 轮 `P0-R1` | 真实 `MeteringService` + `CreditCommitService`（方案 A）`FLAT_UNIT` 预冻与 `settleAggregatedCommit(capOverdraftAtLimit: true)` 0 透支端到端验证 | `TC-04` |
| **Gap-06** | 第 2 轮 `P1-R6`/`P1-R9` + 第 4 轮 `P1-4J` + 第 5 轮 `P2-5A` | 真实 `assets` 域 932 媒体复核与多厂商 `providerCode` 二进制读取（绕开 `fileQueryPort` 404/`::`）+ `INGEST` 早于 `WELCOME` 乱序一致 | `TC-08`、`TC-10` |
| **Gap-07** | 第 3 轮 `P1-N2` | 存量同步逐页自续投确定性游标 `idempotencyKey` 去重幂等 | `TC-01` |
| **Gap-08** | 第 4 轮 `P0-4A` + 第 5 轮 `P0-5A`/`P1-5A`/`P1-5B` + 第 6 轮 `P1-6A`/`P1-6B` | `/workbench` 与 `/scrm` 双入口审批双向同步、并发零死锁、Turn 退出 `WAITING` 防 `EXPIRED` 覆写、全作废路径联动、禁 `APPROVED_WITH_EDITS`、`isHardRedline` 阻断 L2 渐进授权（`P1-6A`）、ToolPlane `recoveryPolicy` 与 `execute()` 查库短路（`P1-6B`） | `TC-15` |
| **Gap-09** | 第 4 轮 `P1-4B` + 第 5 轮 `P2-5B` | `WELCOME`/`INGEST` 并发提交四列行锁串行化与 `welcome_receipt:${baseKey}` 键对齐一致 | `TC-10` |
| **Gap-10** | 第 4 轮 `P1-4C`/`P1-4D`/`P2-4F` | 单店 `store_manager` 946 自动巡检首次执行（`scope: 'STORE'`）、冻结账户 `SKIPPED_CREDIT`、952 `wmom_*` 关单、976 异步 `kb.ingest-document` 消费后断言与 `afterAll` 真实 PG/Redis 零残留 | `TC-04`、`TC-06`、`TC-11`、`TC-13`、`TC-17` |

---

## 已有测试覆盖

> **状态说明**：Feature 928 尚未开始编码，下列既有测试均为 **930/944/946/952/976/934/931/计费/合规/HITL 的历史基线测试**，不代表 928 增量行为已验证通过；928 全部新增后端集成测试、前端组件测试与双 UI 门禁均需在编码实施（`T-01` ~ `T-08`）期间补齐并产出真实执行证据。

| 需求 / 业务行为 | 已有测试或门禁入口 | 覆盖范围及当前结果依据 | 928 仍需补验 / 补测的部分 |
|---|---|---|---|
| 项目工程约束与双 UI 门禁（T1–T4 / U1–U5 / U7–U8 / S1–S2 / Q1–Q2） | `pnpm check:constraints`；`web-design-guidelines` 离线 `command.md` 审计 | 既有基线门禁（对 928 尚无变更代码可跑，无 928 当前通过证据） | `T-01` ~ `T-08` 完成后须全量通过 `pnpm check:constraints`（含新表显式 `tenantId`、禁裸原生控件、禁 `Drawer`、A2UI 契约与画廊登记）及 `web-design-guidelines` 离线逐行审计 0 P0/P1 |
| 930 企微底座（凭证加密、Webhook、仓储、20s 欢迎语、韧性与计费） | `packages/shared/src/wecom.test.ts`、`packages/db/src/repositories/wecom.repo.pg.integration.test.ts`、`packages/core-domains/src/wecom/services/wecom-t5.pg.integration.test.ts`、`wecom-t6.pg-redis.integration.test.ts`、`wecom-resilience-and-billing.pg-redis.integration.test.ts`、`apps/api/src/modules/wecom/wecom-webhook.pg.integration.test.ts` | 覆盖 930 连接/活码/微信客服/0 积分模板欢迎语与 `-50` 应急透支（928 增量前基线，尚未覆盖 928 变更） | 补测 `wecom_contact_sync_runs` 等 6 张新表 FORCE RLS 仓储、800ms 冷查 `unionid` + `getdel` 降级、`WELCOME`/`INGEST` 四列行锁串行一致及解绑优先短事务并发阻断 |
| 计费、套餐权益与积分扣减 | `packages/billing/src/domain/usage-metering.test.ts`、`apps/api/src/modules/catalog-pricing/metering-rollup.test.ts`、`apps/api/src/modules/credit/credit.pg-redis.integration.test.ts` | 覆盖现有套餐权益、父单聚合计量与积分 `hold/commit` 基线（未含 928 新增 4 项 `MeterKey` 与方案 A 平台吸收尾差逻辑） | 补测 4 项 `MeterKey` `FLAT_UNIT` 种子、`assertWecomNurtureCreditOrThrow`（余额=0/不足/`FROZEN`）及方案 A `settleAggregatedCommit(capOverdraftAtLimit: true)` 真实端到端 0 透支与会计恒等式守恒 |
| 946 主动托管定时巡检 | `packages/core-domains/src/agent-ops/proactive-routine.pg-redis.integration.test.ts` | 覆盖既有 946 Routine 调度与 50 点门槛基线（未含 928 3 类企微 `RoutineType`） | 补测 3 类企微巡检跳过 50 点门槛改走 `checkWecomNurtureCreditPrecheck`、单店 `store_manager` `scope: 'STORE'` 首次调度、账户冻结 `SKIPPED_CREDIT` 及 `PRO → LITE` 降级 `pauseRoutinesByTypesForSystem` 自动暂停 |
| HITL 审批门禁、ToolPlane 与工作台回放 | `packages/agent-runtime/src/adapters/db-hitl-gate.test.ts`、`apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`、`apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts`、`packages/ui/src/ai/wecom-cards.test.tsx` | 覆盖既有 HITL 审批、SSE 回放与 930 企微卡片（未含 928 双入口同步、`isHardRedline` 阻断 L2 渐进授权与 3 张新卡） | 补测 `P1-6A`（`isHardRedline` 阻断 3 次批准后降级自动执行）、`P1-6B`（`recoveryPolicy: 'IDEMPOTENT_REPLAY'` 注册与 `execute()` 查库短路）、双入口并发零死锁/Turn 收口防 `EXPIRED` 覆写、全路径作废联动、禁 `APPROVED_WITH_EDITS` 及 3 张新 A2UI 卡组件单测 |
| 952 异常恢复工单与扫描 | `packages/db/src/repositories/recovery.pg.integration.test.ts`、`apps/job-worker/src/handlers/recovery-scan.job.pg.integration.test.ts` | 覆盖既有 `recovery_cases` 登记与关单基线（未含 928 两个 `UNKNOWN` 核验分支） | 补测 24h 暂存箱补偿回补、`WECOM_WAKEUP_DISPATCH_UNKNOWN`（`wwdisp_*`）与 `WECOM_MOMENTS_DISPATCH_UNKNOWN`（`wmom_*`）人工核销后 `isAnomalyStillPresent === false` 关单 |
| 跨域协同（944 线索 / 932 素材 / 976 知识库 / 934 GEO / 931 追爆 / 980 合规） | `apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts`、`apps/api/src/modules/geo/geo-sandwich.pg-redis.integration.test.ts`、`packages/kb/src/kb-foundation.pg-redis.integration.test.ts` | 覆盖各上游模块自身既有主链路（未含 928 窄端口扩展） | 补测 944 `ingestLeadsBatch` 批量防 N+1 与 `appendNurtureActivitiesBatch`、932 `resolveAssetsForWecomDispatch`（`PASS`+`CONFIRMED`+`providerCode` 读取）、976 `submitQaBatch` 选库与异步入库消费、934 `appendFaqDraft`（无名片页/冻结/乐观锁）与 931 破抗拒选题幂等写入 |
| `/scrm` 与 `/workbench` 商家端页面 | `apps/web-merchant/src/pages/scrm/ScrmPage.test.tsx`、`apps/web-merchant/src/pages/workbench/workbench.test.tsx` | 覆盖 930 `/scrm` 3 Tab 与既有工作台（未含 928 4 Tab「养熟与复盘」、居中弹窗与 3 个 `modalKind` 接线） | 补测 `/scrm` 4 Tab 与 `?tab=nurture&view=` 深链、单多店折叠、角色置灰、弹窗本地上传体检态、`TRIAL` 沙箱扩展、`/crm` 时间轴与工作台复用弹窗/`wecom.feedback.ignore` |

---

## 待验业务用例

### TC-01：存量外部联系人合规同步、5,000 上限（N-1/N/N+1）、跨 3 页防 N+1 与游标续投幂等

- 关联需求：`PRD AC-01`、`FR-01`、`BR-01`、`NFR-02`、`COPY-201`/`COPY-202`；评审缺口 **`Gap-04`**、**`Gap-07`**
- 前提与数据：
  - 本地真机 PG 16 + Redis 7；已接入企微的 `PRO` 租户（含 2 家门店、多个已授权在职企微成员及 1 名未绑定门店成员）；企微 Mock 适配器预置跨 3 页、跨多个成员批次的外部联系人数据（含部分已存在于 944 线索池的同一 `unionid` 客户与带企业标签客户），并支持分别构造总量 `4,999`（N-1）、`5,000`（N）、`5,001`（N+1）的边界数据集；
  - 租户初始积分余额记录为 `B0`。
- 操作步骤：
  1. 租户老板以 `connector.manage` 权限触发「同步存量客户」（指定可选标签或全量），观察同步逐页自续投执行至终态，并统计单页（≤ 100 人）DB SQL 执行次数。
  2. 分别使用 `4,999`、`5,000`、`5,001`（N-1 / N / N+1）数据集触发同步，检查任务终态、入池人数与前端/接口返回提示。
  3. 对同一游标 `(runId, memberIdx, nextCursor)` 主动重复投递 `wecom.contact_sync_step` 任务（模拟队列重投），检查同步计数与 944 线索池记录。
- 预期结果：
  1. 全程经 944 `LeadIngestPort` 统一合并去重入池（无重复线索、无新建平行客户表）；单店默认归属主门店，多店按成员绑定门店归属，未绑定成员归属主门店并标记待分配；积分余额保持 `B0`（0 积分消耗）；单页（≤ 100 人）数据库查询与写入总数 ≤ 15 次（无 N+1 逐条循环）。
  2. `4,999` 终态为 `COMPLETED`；`5,000` 与 `5,001` 严格封顶同步 `5,000` 人且 `5,001` 场景终态为 `CAP_REACHED`，返回提示可按企微标签分批续同步（`COPY-202`）。
  3. 同一游标重复入队经确定性 `idempotencyKey`（`wcsync:${runId}:${memberIdx}:${nextCursor ?? 'start'}`）幂等去重，仅执行一次，`synced_count`/`merged_count` 与 944 线索记录不重复累加。
- 验证方式与证据：本地真机 PG + Redis 集成测试（记录 SQL 计数断言、N-1/N/N+1 终态与积分流水对比日志）。
- 清理：`afterAll` 清理本用例创建的测试租户、同步任务、企微身份、944 线索及对应 Redis 锁/游标键。

---

### TC-02：存量同步频控断点续传、僵尸恢复、多租户隔离与 `TRIAL` 套餐拦截

- 关联需求：`PRD AC-01`、`FR-01`、`BR-10`、`BR-11`、`NFR-02`
- 前提与数据：
  - 租户 A（`PRO`）、租户 B（`PRO`）、租户 C（`TRIAL`）；企微 Mock 适配器配置第 2 页返回企微频控错误（`45009`/`45033`），随后恢复正常。
- 操作步骤：
  1. 租户 A 触发存量同步，在第 2 页触发企微频控后验证状态变为 `PAUSED_RATE_LIMIT` 并由后续续投完成剩余页；另构造一条 `RUNNING` 且 `updated_at` 超过 5 分钟、无活跃锁的僵尸同步记录，触发 `wecom.nurture_receipt_poll` 恢复扫描。
  2. 租户 B 使用与租户 A 相同的 `external_userid` / `unionid` 执行同步；核查两租户 944 线索池与 `wecom_contact_identities` 数据归属。
  3. 租户 C（`TRIAL`）调用 `POST /api/v1/merchant/scrm/contacts/sync`。
- 预期结果：
  1. 频控中断后按游标断点续传，最终入池结果与一次无中断同步 100% 幂等一致；僵尸 `RUNNING` 任务被自动续投恢复（重试超 3 次置 `FAILED`）；若任务已被撤权置 `CANCELLED`，续投更新不会覆写终态。
  2. 租户 A 与租户 B 数据严格按 `tenant_id` + FORCE RLS 隔离，绝不串库合并或跨租户可见。
  3. 租户 C 被套餐拦截，返回 `403 WECOM_PLAN_REQUIRED`（命中原位保留白名单，不跳转全局无权限页）。
- 验证方式与证据：本地真机 PG + Redis 集成测试（含双租户交叉查询断言与 403 错误码响应日志）。
- 清理：`afterAll` 清理租户 A/B/C 全部 PG 记录与 Redis 键。

---

### TC-03：沉默唤醒 0 积分扫描、东八区防骚扰过滤（含跨月 3 天冷却）、≤5 互斥分桶与无对话老客降级

- 关联需求：`PRD AC-02`、`FR-02`、`BR-02`、`BR-05`、`COPY-203`；评审缺口 **`Gap-01`**
- 前提与数据：
  - `PRO` 租户积分充足，944 线索池包含：
    - 静默 3 天 / 7 天 / 15 天可触达客户若干（其中含 1 位同时命中 2 个顾虑标签的客户，以及若干无 930/944 对话记录但带企微企业标签的存量同步老客）；
    - 边界干扰客户：① 东八区当日已收群发 1 次；② 东八区当月已收群发 4 次；③ **跨月边界**：东八区 `3/30` 已触达过群发，当前业务时间为东八区 `4/1`（间隔 < 3 天，处于跨月 3 天防骚扰冷却窗）；④ 已删好友（`is_deleted_by_customer = true`）或归属离职无权成员。
- 操作步骤：
  1. 在东八区 `4/1` 时间口径下发起沉默商机扫描（检查 0 积分），随后触发沉默唤醒方案草稿生成。
  2. 检查返回的 `eligible_count`、`skipped_summary_json`、话术分组数量、单客归属、无对话老客分组依据、932 配图来源及 980 合规状态。
- 预期结果：
  1. 商机扫描消耗 0 积分；上述 4 类干扰客户（尤其是 `3/30` 触达、`4/1` 发起的跨月 3 天冷却客户）全部被前置过滤，并在方案摘要中准确展示跳过人数与跳过原因（`COPY-203`）。
  2. 剩余可触达客户拆分的话术分组数 ≤ 5；同时命中 2 个顾虑的客户严格互斥仅归属 1 组（`wecom_wakeup_recipients` 中同批次同 `external_userid` 仅 1 条）；无对话存量老客自动降级按「企微企业标签 + 沉默/添加时长」分组。
  3. 配图全部来自 932 合规通过（`PASS`）的真实门店实拍图（默认 0~1 张，允许 0~9 张），全部文案与配图均通过 980 合规校验。
- 验证方式与证据：本地真机 PG + Redis 集成测试（注入可控时钟覆盖东八区 `3/30 → 4/1` 跨月边界）。
- 清理：`afterAll` 清理测试租户、线索、唤醒草稿与接收人记录及 Redis 键。

---

### TC-04：928 四类 AI 生成余额 ≥ 0 且 `ACTIVE` 最前置预检、冻结账户拦截与方案 A 绝对 0 透支结算

- 关联需求：`PRD AC-02`、`AC-05`、`FR-02`/`FR-04`/`FR-06`/`FR-07`/`FR-11`、`BR-03`、`COPY-204`；评审缺口 **`Gap-05`**、**`Gap-10`**
- 前提与数据：
  - 本地真机 PG 16 + Redis 7，装配**真实 `MeteringService` + `CreditCommitService`（非 Mock）**，已初始化 4 项 `MeterKey`（`wecom.wakeup_draft` / `wecom.moments_draft` / `wecom.feedback_cluster` / `wecom.welcome_memory_draft`）的 `FLAT_UNIT` 费率种子；
  - 分别准备 3 类积分账户状态：① 余额 `0` 点（`ACTIVE`）；② 账户状态 `FROZEN`（余额 `100` 点）；③ 余额 `5` 点（`ACTIVE`），LLM 实耗设为 `18` 点。
- 操作步骤：
  1. 在账户余额 `0` 点与 `FROZEN` 状态下，分别触发沉默唤醒起草、朋友圈起草、盲区聚类刷新、AI 动态记忆欢迎语预生成。
  2. 在余额 `5` 点（`ACTIVE`）状态下，通过 `FLAT_UNIT` 父单预冻（`allowOverdraft: false`）执行 AI 生成，子 LLM 归集实耗 `18` 点，经 `settleAggregatedCommit(..., { capOverdraftAtLimit: true })` 完成结算。
- 预期结果：
  1. 余额 `0` 点时，唤醒/朋友圈/盲区均在最前置只读预检直接返回余额不足拦截错误（提示 `COPY-204`），不发起 LLM 调用、不弹出审批卡、**绝不触发 `-50` 点私域应急透支**；记忆欢迎语静默跳过不中断 930 客服回复。
  2. 账户 `FROZEN` 时，前置预检抛出 `CREDIT_ACCOUNT_FROZEN`（946 自动巡检场景回传 `SKIPPED_CREDIT` 而非失败），不发起 LLM 调用。
  3. 余额 `5` 点实耗 `18` 点结算完成后，账户 `overdraft_points === 0`（绝对 0 透支）、`platformAbsorbedPoints === 13`，且账本第三会计恒等式（`ledger.deltaPoints === -(bucketDeductedSum + finalOverdraftDelta)`）严格守恒。
- 验证方式与证据：本地真机 PG + Redis 端到端计费集成测试（留存 `credit_accounts`、`credit_holds`、`credit_ledger_entries` 断言结果）。
- 清理：`afterAll` 清理测试租户积分账户、冻结单、账本流水及 Redis 缓存。

---

### TC-05：沉默唤醒 L2 审批下发、行内微调 980 复检、按批次扣 1 次配额、部分拒发/全败配额保护与 0 积分轻催

- 关联需求：`PRD AC-03`、`FR-03`、`BR-02`、`BR-04`、`BR-06`、`BR-10`、`COPY-206`/`COPY-213`
- 前提与数据：
  - `PRO` 租户已生成 1 个拆分为 3 个话术分组的待审批沉默唤醒方案；企微 Mock 适配器可配置：① 部分客户返回官方月限拒发错误、1 名员工超 4 小时未确认；② 整批全部员工子任务返回失败。
  - 另准备 `store_operator`（执行专员）账号。
- 操作步骤：
  1. `store_operator` 尝试调用 `POST /api/v1/merchant/scrm/wakeup/campaigns/:id/approve`。
  2. 老板在审批前通过 `PATCH` 行内微调话术塞入违禁词；修正为合规文案并勾选/取消 1 个分组后批准下发（记录审批前后月度已用配额）。
  3. 定时回采回执，模拟某位已送达客户在 72 小时内回聊并推进 944 线索阶段；对超 4 小时未确认员工触发「轻催未确认员工」，随后在 12 小时内再次点击轻催。
  4. 另起一单配置企微接口返回**整批全部失败**，批准下发后检查当月唤醒配额与 `wecom_wakeup_recipients` 状态。
- 预期结果：
  1. `store_operator` 审批下发被拒，返回 `403`。
  2. 违禁词微调被 980 闸门阻断；合规修正后批准下发成功返回 `COPY-213`，**按批次仅扣 1 次月度唤醒配额**（不按内部 3 个分组数重复扣减）；部分拒发场景不退配额，回执真实记录已确认/未确认员工、拒发客户原因及 72 小时内回聊/推进数，且 `/crm` 时间轴可见只读唤醒动态。
  3. 超 4 小时轻催发出 0 积分企微应用消息并收敛为冷却态（`COPY-206`）；12 小时内重复轻催被幂等拦截不重发。
  4. 整批全部失败场景下，主任务置 `FAILED`，关联 `wecom_wakeup_recipients` 置 `FAILED`（不误占官方频控），当月 `monthlyWakeupCampaignLimit` 配额自动释放回滚（`quota_consumed = false`）。
- 验证方式与证据：本地真机 PG + Redis 集成测试 + RBAC 权限矩阵单测。
- 清理：`afterAll` 清理唤醒任务、派发记录、接收人、944 活动与 Redis 轻催冷却键。

---

### TC-06：外部已受理但本地写库失败的 24h 暂存箱补偿与 952 `wwdisp_*`/`wmom_*` `VERIFIED` 关单闭环

- 关联需求：`PRD AC-03`、`AC-04`、`FR-03`、`FR-05`；评审缺口 **`Gap-02`**、**`Gap-10`**
- 前提与数据：
  - `PRO` 租户已批准 1 条沉默唤醒任务（`wwdisp_*`）与 1 条朋友圈任务（`wmom_*`）；测试通过故障注入在企微 `add_msg_template` / `add_moment_task` 返回官方 `msgid` / `jobid` 后强制模拟本地 DB 提交失败。
- 操作步骤：
  1. **有暂存回执场景**：故障注入触发后，核查 `RedisKeys.externalOperationReceipt(tenantId, id, claimId)` 已写入（TTL 24h）；推进更新时间超过 2 分钟后执行 `wecom.nurture_receipt_poll` 滞留恢复子步骤（同时构造 > 200 条已有 `last_synced_at` 的活跃记录，验证独立查询不被 `NULLS LAST` 饿死）。
  2. **无暂存回执场景**：清除暂存回执并推进更新时间超过 5 分钟，执行 `wecom.nurture_receipt_poll`，验证登记 952 `recovery_cases`（分别对应 `WECOM_WAKEUP_DISPATCH_UNKNOWN` 与 `WECOM_MOMENTS_DISPATCH_UNKNOWN`）。
  3. 对两条 `UNKNOWN` 案件执行人工核销（回补官方回执并推进原表终态），再触发 952 恢复扫描验证 `isAnomalyStillPresent` 自动关单。
- 预期结果：
  1. 命中暂存箱时，幂等回补 `wecomMsgId` / `wecomJobId`、推进派发状态并自动聚合收敛主单终态、删除暂存键，**绝不二次调用企微外发接口**；大量活跃记录存在时滞留任务不被饿死。
  2. 超 5 分钟无暂存回执时，任务置 `UNKNOWN` 并登记对应 `kind` 的 952 案件，**绝不重发、绝不自动退回月度配额**。
  3. 人工核销回补后，两类案件经 `isAnomalyStillPresent` 核验均返回 `false`，正常转为 `VERIFIED` 关单（不永久悬挂）。
- 验证方式与证据：本地真机 PG + Redis 集成测试（断言企微外发调用次数恒为 1、Redis 暂存键清理与 952 `recovery_cases` 状态跃迁）。
- 清理：`afterAll` 清理测试任务、952 恢复案件与 Redis 暂存键。

---

### TC-07：合规朋友圈周排期、按员工实际下发日（东八区）日限 3 条硬拦截与多店隔离

- 关联需求：`PRD AC-04`、`FR-04`、`FR-05`、`BR-02`、`BR-07`、`COPY-205`
- 前提与数据：
  - `ENTERPRISE` 多店租户（门店 A 绑定员工 E1，门店 B 绑定员工 E2），具备各店独立的 947 经营画像、932 合规实拍图与 931 爆款卖点。
- 操作步骤：
  1. 生成门店 A 与门店 B 的本周朋友圈排期（含 `门店日常`/`案例答疑`/`轻量福利` 轮换），检查多店画像与素材隔离。
  2. 在东八区同一自然日，审批下发第 1、2、3 条指向员工 E1 的朋友圈（其中 1 条为草稿 `scheduled_date` 为昨日但今日实际审批下发的跨日场景），随后尝试于同日下发第 4 条指向员工 E1 的朋友圈。
  3. 在同一天审批下发指向门店 B 员工 E2 的朋友圈。
  4. 将第 4 条朋友圈顺延排期至次日并验证放行；随后回采发表回执并验证 `ENTERPRISE` 跨门店执行排行数据。
- 预期结果：
  1. 门店 A 与门店 B 排期内容与实拍图严格按门店隔离，全部通过 980 合规校验。
  2. 员工 E1 当日（按实际下发日 `dispatched_date_key` 东八区统计）前 3 条均成功下发；第 4 条被硬门禁拦截，返回 `409 WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED` 并附冲突员工名单与顺延次日建议（`COPY-205`）。
  3. 门店 B 员工 E2 同日下发不受 E1 上限影响，正常下发成功。
  4. 第 4 条顺延次日后可正常下发；回执准确呈现员工发表率、可见客户数与跨门店执行排行。
- 验证方式与证据：本地真机 PG + Redis 集成测试。
- 清理：`afterAll` 清理多店测试数据、朋友圈任务与 Redis 键。

---

### TC-08：932 真实 `assets` 域媒体实时合规复核（`BLOCKED` 阻断）与多厂商 `providerCode` 二进制读取

- 关联需求：`PRD AC-04`、`FR-02`/`FR-04`/`FR-05`、`BR-02`；评审缺口 **`Gap-06`**
- 前提与数据：
  - 932 资产库存在真实 `bizDomain === 'assets'`、关联 `storage_files.status = 'CONFIRMED' AND deleted_at IS NULL` 的实拍素材（涵盖不同 `providerCode` 存储键，不走硬拒 `assets` 的 `fileQueryPort`），草稿中仅保存 `assetId`（不缓存 3 天过期的企微 `media_id`）。
- 操作步骤：
  1. 起草含实拍图 `assetId` 的沉默唤醒与朋友圈草稿（起草时素材合规态为 `PASS`）。
  2. **正常路径**：批准下发，验证经 `resolveAssetsForWecomDispatch` 解析纯 COS 键（不含 `::` 复合键）并按 `storageRegistry.get(providerCode)` 读取二进制、实时调用 `uploadTempMedia` 获取企微临时凭证后成功下发。
  3. **异常路径**：在起草后、批准下发前，将所选素材在 932 中变更为 `BLOCKED`（或软删除 `deleted_at IS NOT NULL`），再点击批准下发。
- 预期结果：
  1. 正常路径成功读取真实 `assets` 域文件二进制并完成临时媒体上传与下发，无 404 或 `::` 键解析异常。
  2. 素材变更为 `BLOCKED` 或失效后，批准下发被实时阻断并提示更换合规素材，严禁外发违规图片且不扣减月度配额。
- 验证方式与证据：本地真机 PG + Redis + 对象存储适配器集成测试。
- 清理：`afterAll` 清理测试素材记录、对象存储临时测试对象及任务记录。

---

### TC-09：AI 动态记忆欢迎语预生成命中、72h 二次推码覆盖与 20 秒硬窗 800ms 冷查/五类零阻塞降级

- 关联需求：`PRD AC-05`、`FR-06`、`930-FR-07`、`BR-03`、`BR-08`、`NFR-01`
- 前提与数据：
  - `PRO` 租户（余额充足 / 余额 0）与 `LITE` 租户；930 微信客服会话识别客户意向并推送顾问活码。
- 操作步骤：
  1. **命中 + 新客 800ms 冷查路径**：`PRO` 租户判定 A 级意向推活码，异步生成记忆欢迎语写入 Redis（TTL 72h）；客户首次扫码加好友（本地 `wecom_contact_identities` 尚未落库 `unionid`，距 20s 截止 > 5s），触发 `add_external_contact` 回调。
  2. **72h 内二次推码覆盖路径**：同一会话在 72h 内针对新顾虑二次推送顾问活码，验证新任务不被静态幂等键吞掉，最新草稿覆盖旧缓存并重置 TTL。
  3. **五类零阻塞降级反例**：分别构造① 缓存超过 72h 过期或 Redis `getdel` 超时（> 250ms）/冷查超 800ms；② 客户秒加好友时异步草稿仍在生成中（验证迟到草稿不二次发送）；③ `PRO` 租户余额为 0 跳过预生成；④ `LITE` 租户推码；⑤ C 级低意向推码。测量回调读取与降级决策耗时。
- 预期结果：
  1. 首次扫码在 800ms 硬超时内冷查获取 `unionid` 并原子 `getdel` 消费缓存，20 秒硬窗内发出记忆版欢迎语；同一缓存不可被重复消费。
  2. 二次推码经时间戳幂等键（`wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt}`）成功生成并覆盖旧缓存、重置 72h TTL。
  3. 五类反例均零等待降级回 930 的 0 积分变量模板欢迎语，读取与降级决策耗时符合 `NFR-01`（无同步 LLM 等待），余额为 0 绝不触发 `-50` 透支、绝不中断客服主流程，迟到草稿自动丢弃不二次发送。
- 验证方式与证据：本地真机 PG + Redis 集成测试（记录耗时日志与 5 条降级分支断言）。
- 清理：`afterAll` 清理测试会话、欢迎语任务及 `ls:{tid}:wecom:welcome-memory:*` Redis 键。

---

### TC-10：`WELCOME` 与 `INGEST` 并发乱序提交行锁串行化与 `wecom_messages` 落库正文一致性

- 关联需求：`PRD AC-05`、`930-FR-07`；评审缺口 **`Gap-06`**、**`Gap-09`**
- 前提与数据：
  - `PRO` 租户已预生成有效记忆欢迎语缓存；准备 `add_external_contact` 触发的同 `baseKey` `WELCOME` 与 `INGEST` 双队列任务。
- 操作步骤：
  1. **乱序路径 A（`INGEST` 早于 `WELCOME` 完成）**：先执行 `executeIngestJob` 落库模板欢迎语，再执行 `executeWelcomeJob` 实发记忆欢迎语并回写。
  2. **乱序路径 B（`WELCOME` 与 `INGEST` 并发同时提交）**：使用双连接并发触发两者提交，验证通过四列 `lockByIdempotencyKeyForUpdate` 串行化且不发生 PG 死锁或 READ COMMITTED 丢更新。
- 预期结果：
  1. 两条路径最终落库的 `wecom_messages`（`wecom_msg_id = welcome_receipt:${baseKey}`）的 `content_text` 与 `wecom_sessions.last_message_preview` 均 100% 与实际发给客户的记忆欢迎语一致，且 `snapshotCipher` 已清理 `welcomeCode`。
  2. 并发提交零死锁、零重复消息行，重加好友场景下 `is_deleted_by_customer` 自动重置为 `false`。
- 验证方式与证据：本地真机 PG + Redis 并发集成测试。
- 清理：`afterAll` 清理测试 `wecom_action_jobs`、`wecom_messages`、`wecom_sessions` 及 Redis 键。

---

### TC-11：私域盲区与 `LOST` 抗拒点聚类、脱敏与一键反哺 976 / 934 / 931 幂等闭环

- 关联需求：`PRD AC-06`、`FR-07`、`FR-08`、`BR-01`、`BR-09`、`NFR-04`、`COPY-207`/`COPY-208`/`COPY-209`；评审缺口 **`Gap-10`**
- 前提与数据：
  - `PRO` 多店租户（门店 A 已初始化活跃 GEO 名片页与门店知识库，门店 B 为主门店）；近 7 天 930 微信客服存在多条含客户手机号/证件号的未答转人工记录，944 存在多条带抗拒原因的 `LOST` 线索。
- 操作步骤：
  1. 触发近 7 天盲区与抗拒点聚类（余额 ≥ 0 最前置预检）；检查生成的洞察列表中原声摘要脱敏情况，以及 30 分钟内再次手动点击「重新分析近 7 天」的冷却拦截。
  2. 在居中轻量确认弹窗中微调标题与正文，依次触发三项反哺：① 沉淀至 976 知识库（`KB_QA`，等待异步 `kb.ingest-document` 消费完成）；② 补进 934 GEO 品牌页 FAQ（`GEO_FAQ_DRAFT`，测试 `storeId = null` 洞察在多店下必选/默认主门店）；③ 生成 931 破抗拒选题（`VIRAL_TOPIC_DRAFT`）。
  3. 携带相同洞察 ID 与目标重复提交反哺请求；对另一条洞察点击「忽略」。
- 预期结果：
  1. 聚类产物按命中次数倒序排列，日志与 `masked_sample_quotes_json` 严禁明文泄露手机号、证件号或企微 Secret；30 分钟内重复刷新被冷却拦截。
  2. 三项反哺落地形态精确符合契约：976 过 980 合规后异步入库消费生效（可检索到新增 Q&A）；934 仅写入目标门店品牌页 FAQ 草稿且乐观锁 `snapshotVersion + 1`，**线上已发布公开页正文不变**；931 写入破抗拒选题草稿池；原洞察状态收敛为 `FEEDBACK_APPLIED` 并返回直达深链。
  3. 重复点击反哺幂等返回既有产物引用，绝不产生重复 Q&A/FAQ/选题；点击「忽略」原地收敛为 `IGNORED`。
- 验证方式与证据：本地真机 PG + Redis 集成测试（976 需断言异步 `kb.ingest-document` 消费完成后生效）。
- 清理：`afterAll` 清理洞察记录、新增 976 Q&A、934 FAQ 草稿、931 选题草稿及 Redis 冷却键。

---

### TC-12：一键反哺异常与权限边界（934 未初始化名片页、976 空库、`LITE` 越权、980 违禁词）

- 关联需求：`PRD AC-06`、`FR-08`、`BR-09`、`BR-10`、`COPY-210`；评审缺口 **`Gap-03`**
- 前提与数据：
  - `PRO` 租户存在 1 家**未初始化 GEO 品牌名片页**的门店（或已冻结门店）及 1 个无可用知识库的测试门店；另有 `LITE` 租户存在 ≥ 5 条盲区洞察。
- 操作步骤：
  1. `PRO` 商家对未初始化 GEO 名片页的门店执行 `GEO_FAQ_DRAFT` 反哺；对无可用知识库的场景执行 `KB_QA` 反哺。
  2. `PRO` 商家在反哺确认弹窗正文塞入违禁词并提交 `KB_QA` / `GEO_FAQ_DRAFT`。
  3. `LITE` 租户查询盲区列表并尝试直接调用 `POST /api/v1/merchant/scrm/feedback/insights/:id/apply`；`store_operator`（无 `kb.manage`）尝试提交 `KB_QA` 反哺。
- 预期结果：
  1. 未初始化 GEO 名片页返回 `GEO_ANCHOR_NOT_FOUND`、无可用知识库返回 `KB_NOT_FOUND`，且原洞察均保持 `PENDING` 状态不产生半成品。
  2. 含违禁词的反哺被 980 合规闸门拦截，拒绝写入下游模块。
  3. `LITE` 查询仅返回 Top 3 只读预览（`COPY-210`），调用反哺写入返回 `403 WECOM_PLAN_REQUIRED`；`store_operator` 调用 `KB_QA` 返回 `403`。
- 验证方式与证据：本地真机 PG + Redis 集成测试。
- 清理：`afterAll` 清理测试洞察与测试门店数据。

---

### TC-13：四档套餐商业阶梯、并发审批配额防超发、`PRO → LITE` 降级自动暂停与单店 `store_manager` 946 自动巡检

- 关联需求：`PRD AC-07`、`FR-11`、`BR-10`、`COPY-211`；评审缺口 **`Gap-10`**
- 前提与数据：
  - 分别准备 `TRIAL` / `LITE`（已用 3/4 次唤醒配额）/ `PRO`（单店，含 `store_manager` 账号且已开启自动沉默巡检与朋友圈周排期）/ `ENTERPRISE` 四档租户。
- 操作步骤：
  1. `LITE` 租户同时并发发起 2 个待审批唤醒方案的 `approve` 请求（试图突破 4 次/月上限）；朋友圈达 4 条/月后发起第 5 条审批。
  2. 单店 `PRO` 的 `store_manager` 调用 `PUT /api/v1/merchant/scrm/nurture/automation` 开启自动沉默巡检与周排期，触发 946 调度执行首次巡检。
  3. 触发该 `PRO` 租户降级至 `LITE` 的生命周期事件（`wecom.entitlement_reconcile`），随后再次尝试触发原 946 自动巡检，并查询历史执行记录与洞察。
- 预期结果：
  1. 并发审批经连接锁与事务串行防超发，**仅 1 次成功、另 1 次返回 `403 PLAN_QUOTA_EXCEEDED`**（严禁成功第 5 次）；朋友圈超 4 条同样被拦截。
  2. 单店 `store_manager` 创建的 946 Routine 自动归属 `scope: 'STORE', storeId: activeStoreId`，首次调度顺利执行，**绝不触发 `PERMISSION_REVOKED` 自动暂停**。
  3. `PRO → LITE` 降级后，946 自动沉默巡检与朋友圈周排期自动暂停、`wecom_connections` 对应开关关闭并推送 `COPY-211` 播报，不再静默派发；历史执行记录与洞察保持只读可查。
- 验证方式与证据：本地真机 PG + Redis 并发集成测试。
- 清理：`afterAll` 清理四档测试租户、946 Routine、播报记录与 Redis 锁。

---

### TC-14：企微解绑/撤权/门店冻结/成员离职并发联锁阻断在途剩余派发

- 关联需求：`PRD AC-08`、`FR-12`、`BR-11`、`COPY-212`
- 前提与数据：
  - `PRO` 租户存在多批次待下发的沉默唤醒任务、待下发朋友圈任务、运行中的存量同步任务及已开启的 946 自动巡检。
- 操作步骤：
  1. **解绑/撤权并发窗口**：在唤醒任务审批外调第 1 批进行中，并发触发企微解绑/撤权；同时另起请求点击旧审批卡「批准并下发」。
  2. **门店冻结与成员离职**：冻结目标门店后尝试下发该门店朋友圈/唤醒；将某在职员工置为离职/移除客户联系权限后发起新任务并查看既有任务回执。
- 预期结果：
  1. 解绑/撤权走短 PG 事务立即生效（不被长任务锁 409 阻塞），置连接 `DISCONNECTED`、清凭证、取消活跃同步并暂停 946 自动巡检；在途外调在第 2 批前置复核感知失权后立即终止，**将当前批起全部剩余未执行 `dispatches` 与 `recipients` 置 `FAILED`** 并收敛主单终态；旧审批卡并发点击被锁校验/状态复核拒绝，返回 `WECOM_CONNECTION_INACTIVE`（`COPY-212`），绝不穿透外发。
  2. 门店冻结阻断新派发；离职员工自动从新任务派发名单剔除，既有任务回执标注「成员已离职/无权限」。
- 验证方式与证据：本地真机 PG + Redis 并发集成测试。
- 清理：`afterAll` 清理测试连接、任务与 946 Routine。

---

### TC-15：`/workbench` 与 `/scrm` 双入口审批双向同步、并发零死锁、Turn 收口及第 6 轮 `P1-6A`/`P1-6B` 门禁

- 关联需求：`PRD AC-09`、`FR-09`、`BR-12`；评审缺口 **`Gap-08`**、第 6 轮前置条件 **`P1-6A`** / **`P1-6B`**
- 前提与数据：
  - 本地真机 PG 16 + Redis 7 + `agent-worker` ToolPlane 注册测试环境；商家在 `/workbench` 向总管家发出沉默唤醒与朋友圈起草指令，生成绑定 `approvalId`（`hitl_*`）的 `wecom_wakeup_confirm` / `wecom_moments_confirm` A2UI 卡片及关联草稿（`PENDING_APPROVAL`）。
- 操作步骤：
  1. **双入口并发竞态与 Turn 收口**：并发执行 `/scrm` 批准与 `/workbench` 驳回（或惰性过期），检查是否出现 PG 死锁（`40P01`）与最终下发结果；在 `/scrm` 批准成功后，立即检查 `agent_turns`/`agent_ledger_entries` 状态、触发 `agent.wait_deadline_sweep` 扫盘并刷新 `/workbench` 历史会话回放。
  2. **全作废路径与禁编辑审批**：分别触发同会话新审批替换（`replacePendingAndCreate`）、取消 Turn（`cancelPendingByTurnIdReturningIds`）、超时扫盘过期，核查关联草稿状态；对两工具提交 `APPROVED_WITH_EDITS` 裁决。
  3. **第 6 轮 `P1-6A`（禁渐进授权降级）**：对 `sys_wecom_prepare_wakeup` 与 `sys_wecom_prepare_moments` 连续原样批准 3 次，发起第 4 次同类调用。
  4. **第 6 轮 `P1-6B`（ToolPlane 启动门禁与 `execute()` 查库短路）**：启动校验所有新增 `isWriteExternal: true` 工具的 `recoveryPolicy` 声明；在 `/scrm` 已完成批准使草稿非 `PENDING_APPROVAL` 后，重放工具 `execute()`。
  5. **A2UI 五类动作防漂移**：在 `/workbench` 触发 `wecom_feedback_digest` 卡片的 `INSPECT_NAV`（仅传 `{ modalKind: 'wecom_feedback_apply_confirm', refId: insightId }` 复用弹窗）与 `DIRECT_API`（`wecom.feedback.ignore`）。
- 预期结果：
  1. 并发执行**零 PG 死锁（`40P01`）**，仅一方胜出；已驳回/过期/作废草稿绝不触发 `addMsgTemplate`/`addMomentTask`；`/scrm` 批准/驳回后关联 Turn 与账本立即退出 `WAITING`，随后执行 `agent.wait_deadline_sweep` **绝不向 `agent_events` 覆写 `EXPIRED`**，刷新工作台卡片保持终态收敛不复活按钮。
  2. 同会话替换、取消 Turn 与超时过期均同事务将关联草稿置 `CANCELLED`；提交 `APPROVED_WITH_EDITS` 返回 `422 HITL_EDIT_NOT_SUPPORTED`。
  3. 连续原样批准 3 次后，第 4 次仍强制弹出 L2 审批卡（`isHardRedline: true` 生效，不被渐进授权降级为 `ALLOW`）。
  4. 新增外部写工具全部声明 `recoveryPolicy: 'IDEMPOTENT_REPLAY'` 顺利通过 ToolPlane 启动门禁；`execute()` 查库命中草稿 `status !== 'PENDING_APPROVAL'` 幂等短路返回摘要，绝不重复下发。
  5. 3 张新卡均经 `LiquidSurfaceFrame` + 五类 `LiquidActionKind` 渲染（`wecom_wakeup_confirm`/`wecom_moments_confirm` 的 `resolvedState` 为 `HitlApprovalResolvedState`），零 `Drawer`、零未登记 `DIRECT_API`。
- 验证方式与证据：本地真机 PG + Redis 并发集成测试 + `agent-worker` ToolPlane/HITL 单元测试 + `@lingshu/ui` 卡片组件测试。
- 清理：`afterAll` 清理测试会话、Turn、HITL 审批单、草稿及 Redis 锁。

---

### TC-16：`/scrm` 四 Tab 轻工作台、单多店折叠、角色权限态、`TRIAL` 沙箱、`/crm` 时间轴与双 UI 门禁

- 关联需求：`PRD AC-10`、`FR-10`、`930-FR-08`、`930-TRIAL`、`UI-01`、`NFR-05`
- 前提与数据：
  - 前端商家端应用可访问（对照 [spec/prototype/index.html](../spec/prototype/index.html) 与 `docs/design/lingshu-design-v4.html`）；准备 5 类视角账号：单店 `LITE` 老板、多店 `PRO` 老板、多店 `ENTERPRISE` 老板、`TRIAL` 租户、`store_operator`（执行专员）。
- 操作步骤：
  1. 分别登录上述 5 类账号访问 `/scrm` 及深链 `/scrm?tab=nurture&view=wakeup|moments|feedback`，检查四 Tab 导航、三胶囊切换、商机摘要条、居中 `Modal` 审批/轻催/同步/反哺弹窗及键盘焦点路径。
  2. 在审批弹窗中通过本地上传实拍图（具备 `asset.manage`），观察图片处于「合规体检中」与体检 `PASS` 后的提交按钮状态。
  3. 访问 `/crm` 线索详情弹窗，查看曾被唤醒线索的时间轴条目与深链跳转。
  4. 执行自动化约束检查 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。
- 预期结果：
  1. 单店自动折叠门店选择器与跨店排行；`ENTERPRISE` 多店展示跨门店执行排行；`TRIAL` 顶层直接进沙箱（含养熟与复盘效果预览）且不发冗余 `/scrm/nurture/overview` 403 请求；`store_operator` 审批下发与无 `kb.manage` 的知识库沉淀按钮置灰提示；多店 `store_manager` 隐藏/置灰租户级自动化开关。
  2. 新上传图片体检中时禁用提交下发并展示状态标签，体检 `PASS` 后自动解锁；全程居中 `Modal`、零 `Drawer`、零紫色、无裸内部 ID 替代业务名称、主 CTA 显式 `primary`、禁用态保留低饱和通透色相。
  3. `/crm` 线索详情只读展示企微唤醒发送与触达动态，点击深链可直达 `/scrm?tab=nurture&view=wakeup`。
  4. `pnpm check:constraints`（U1–U5、U7–U8、T1–T4）0 违例；`web-design-guidelines` 离线逐行审计 0 P0/P1（输出 `file:line` 报告）；画廊 `/ui-preview` 可正常预览 3 张新 A2UI 卡片。
- 验证方式与证据：前端组件单测 + AI 浏览器/人工页面走查截图 + `pnpm check:constraints` 退出码 0 日志 + 离线审计报告。
- 清理：清理走查期间上传的临时测试图片与草稿记录。

---

### TC-17：真实 PG 16 + Redis 7 集成测试 `afterAll` 零残留清理与多租户隔离回归核验

- 关联需求：`L4` 治理契约、`PRD BR-11`；评审缺口 **`Gap-10`**
- 前提与数据：
  - 本地真机 PG 16（`TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL`）与 Redis 7（`TEST_REDIS_URL`）；运行 928 全部新增真实中间件集成测试套件。
- 操作步骤：
  1. 记录测试套件启动前共享开发库中 6 张新表、3 张增量表、944/976/934/931/946/952/计费相关表及测试租户前缀 Redis 键的基线计数。
  2. 执行 928 全量真实 PG + Redis 集成测试（覆盖 `TC-01` ~ `TC-15`）。
  3. 测试结束后复核所有测试租户 ID 在 PG 各表与 Redis `ls:{testTenantId}:*` 下的残留记录数。
- 预期结果：
  1. 所有集成测试均在真实 PG 16 + Redis 7 上执行并通过（无 `in-memory` 假库、无因环境变量缺失而静默跳过）。
  2. `afterAll` / `finally` 清理完成后，测试租户在 PG 所有业务/计费/审计表与 Redis 对应前缀下的残留数据均为 **0 条**，不污染本地开发环境。
- 验证方式与证据：真实测试运行命令日志 + 测试后 PG/Redis 零残留核验断言。
- 清理：本用例即验证清理动作本身。

---

### TC-18：真实外网企业微信真机端到端人工验收（边界项）

- 关联需求：`PRD AC-11`、`FR-01`、`FR-03`、`FR-05`、`FR-06`
- 前提与数据：
  - 配置真实企业微信自建应用凭证（有效 `corpid` / `corpsecret` / 客户联系权限 / 回调验签）的预发或真机联调环境；
  - 至少 1 部已登录在职员工企微账号的真实手机、1 部真实微信个人号（用于扫码加好友及接收群发/查看朋友圈）。
- 操作步骤：
  1. 在 `/scrm` 触发真实存量外部联系人拉取，核对拉取的真实客户姓名/标签落入 944 线索池。
  2. 创建并批准 1 条含真实门店实拍图的沉默唤醒企业群发，员工在手机端企微收到待确认通知后 1 秒点击「发送」，核对客户微信收到准确图文、系统回采确认率与送达回执；另留 1 名测试员工超 4 小时未确认并验证手机收到轻催应用消息。
  3. 创建并批准 1 条含九宫格实拍图的合规朋友圈任务，员工手机端确认发表后，核对微信个人号可见朋友圈且系统回采发表回执。
  4. 微信个人号在微信客服咨询价格/顾虑并触发 A/B 级推活码，等待预生成完成后扫码添加顾问企微好友，计时并核对 20 秒内收到的欢迎语内容。
- 预期结果：
  1. 存量老客真实拉取并正确归并，0 积分消耗。
  2. 员工手机端准确收到群发与朋友圈待确认任务并 1 秒发出，图文清晰无裂图，回执与轻催状态准确回传。
  3. 微信新加好友在 20 秒内收到携带前序顾虑记忆的个性化欢迎语。
- 验证方式与证据：人工真机验收（留存手机端企微确认截图、微信客户侧接收截图、系统回执界面截图与日志，**严禁以 Mock 测试冒充外网真机验收**）。
- 清理：验收后删除测试朋友圈（可选）、撤销测试群发演示草稿并记录真机联调账号复原状态。

---

## 待确认与补齐事项

1. **第 6 轮 L4 评审有条件通过的 2 项编码门禁（必须先于或随 `T-07B` 落实并附单测）**：
   - **`P1-6A`**：在 `packages/agent-runtime/src/adapters/db-hitl-gate.ts` 与 `apps/api/src/modules/agent/agent-hitl.helpers.ts` 补齐 `isHardRedline: true` 对 L2 渐进授权（`progressiveTrust`）的阻断守卫（对应 `TC-15` 步骤 3）。
   - **`P1-6B`**：为新增 `isWriteExternal: true` 工具显式声明 `recoveryPolicy: 'IDEMPOTENT_REPLAY'`（过 `tool-plane.ts` 启动期 Fail-Fast 门禁），并将 `execute()` 幂等短路统一收口为查库判断草稿 `status !== 'PENDING_APPROVAL'`（对应 `TC-15` 步骤 4）。
2. **开发实施阶段需补齐的自动化测试套件（当前 928 处于 `draft` 尚未编码）**：
   - `T-01`/`T-02`：共享 Schema/错误码/权益单测 + `0061` 迁移与 6 张新表 FORCE RLS 仓储集成测试；
   - `T-03`/`T-04`/`T-05`：覆盖 `TC-01` ~ `TC-14` 及 `Gap-01` ~ `Gap-07`、`Gap-09`、`Gap-10` 的真实 PG 16 + Redis 7 集成测试（非 Mock 计费结算、可控时钟跨月冷却、故障注入暂存箱补偿、并发锁竞态）；
   - `T-06`/`T-07B`：覆盖 `TC-15`（`Gap-08`、`P1-6A`、`P1-6B`）的双入口审批并发、Turn 收口、全路径作废联动与 ToolPlane 注册单测；
   - `T-07A`/`T-08`：3 张新 A2UI 卡片组件单测、`/scrm` 四 Tab 组件单测、`pnpm check:constraints` 全绿及 `web-design-guidelines` 离线逐行审计报告。
3. **测试执行前置环境与账号条件**：
   - 本地真机中间件：启动本地 PostgreSQL 16（`TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`）与 Redis 7（`TEST_REDIS_URL`），执行迁移 `0061` 并确认测试脚本均含 `afterAll` 零残留清理。
   - 外网真机人工验收（`TC-18` / `AC-11`）：需提前准备可用企业微信测试企业自建应用凭证（开通客户联系、企业群发、客户朋友圈、微信客服及自建应用消息权限）以及测试员工手机与微信个人号。
