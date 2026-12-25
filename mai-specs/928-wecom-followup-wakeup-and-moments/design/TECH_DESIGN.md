# 企微智能沉默唤醒、合规朋友圈养熟与私域反哺闭环 技术方案

> Feature：928 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-24 定稿） | Profile：`standard` | 风险分级：`L4` | 模板：[mai-specs/_templates/TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main @ 601c191` | 状态：已按第 5 轮 L4 评审意见修订（待第 6 轮复核）

[返回需求简报](../BRIEF.md) · [查看供评审代码设计附录](CODE_DESIGN.md) · [L4 独立评审报告](../review/design_review.md)

---

## 需求依据与验收

本方案严格承接 [spec/PRD.md](../spec/PRD.md) 的全部功能需求（`FR-01` ~ `FR-12`）、930 增量变更（`930-FR-07`、`930-FR-08`、`930-TRIAL`）、12 条业务规则（`BR-01` ~ `BR-12`）、5 条非功能约束（`NFR-01` ~ `NFR-05`）与 11 条验收标准（`AC-01` ~ `AC-11`），静态高保真原型为 [spec/prototype/index.html](../spec/prototype/index.html)。

> **第 5 轮 L4 评审修订说明**：本版已在前 4 轮基础上完整吸收 [design_review.md §7](../review/design_review.md) 全部 **1 项 P0（`P0-5A` `/scrm` 收敛 `hitl_approvals` 固定锁序、返回值强校验、`signalTurn` + `appendEventsAtomic` + `AgentCoordinator` 真实链路与 `execute()` 幂等短路）**、**2 项 P1（`P1-5A` `db-hitl-gate.ts` 事务内回填挂点 + `isHardRedline: true` + `cardKind`/`STORE_TARGETED_HITL_TOOLS`；`P1-5B` 同会话替换与取消 Turn 作废联动草稿 `CANCELLED` + 禁用 `APPROVED_WITH_EDITS`）** 及 **2 项 P2（`P2-5A` `downloadAssetBuffer` 扩展 `providerCode`；`P2-5B` `wecomActionJobRepository.lockByIdempotencyKeyForUpdate` 四列命中唯一索引）**，代码基线对齐 `main @ 601c191`。

### L4 风险分级与六大业务不变量映射

| 不变量 ID | 不可破坏的业务条件 | 核心保证机制 | 关联 AC | 责任模块 |
|---|---|---|---|---|
| **INV-01** | **跨域隔离与单源线索**：严禁另建平行客户表或直查直写 944/976/934/931/932 物理表 | 经 944 `LeadIngestPort.ingestLeadsBatch` / `LeadNurtureQueryPort`（含 `appendNurtureActivitiesBatch`）、976 `WecomKbFeedbackPort`（装配层桥接 `KbManagementService.submitQaBatch`）、934 `GeoAnchorService.appendFaqDraft`、931 `ViralRadarService.createObjectionTopicDraft`、932 `WecomAssetSearchPort.resolveAssetsForWecomDispatch` 公开端口交互 | AC-01, AC-06 | `core-domains/wecom`, `lead`, `geo`, `viral`, `kb`, `assets` |
| **INV-02** | **企微官方限额、实时媒体复核与 980 合规硬闸**：群发日 1 / 月 4 / 跨月 3 天冷却 + 互斥归组；朋友圈按员工实际下发日（东八区）日限 3 条；草稿仅存 `assetId`，下发实时校验 `light === 'PASS'` 再传企微临时媒体；文案 100% 过 980 | `wecom_wakeup_recipients` 物理唯一索引 `(tenant_id, campaign_id, external_userid)` + 部分频控索引 `(tenant_id, external_userid, touched_at DESC) WHERE receipt_status IN ('QUEUED','DELIVERED')`；审批锁内二次频控复核；朋友圈按 `dispatched_date_key` 统计员工日限；`resolveAssetsForWecomDispatch` + `uploadTempMedia`；每次生成/微调必经 `WecomComplianceGuardPort.checkFields` | AC-02, AC-03, AC-04 | `core-domains/wecom`, `compliance`, `assets` |
| **INV-03** | **应急透支严守边界、绝对 0 透支与余额 ≥ 0 最前置**：`-50` 透支仅限 930 客服实时回复；928 4 类 AI 生成严禁透支且余额/账户状态预检最前置 | 独立 `assertWecomNurtureCreditOrThrow` 只读查 `CreditQueryPort.getSpendableSummary` 断言 `status === 'ACTIVE'` 且 `>= estimatedPoints && >= 0`；按分组/条数动态上浮预冻基线 + 严格 `maxOutputTokens`；`estimateAndHold` 硬编码 `allowOverdraft: false`；**扩展 `credit-commit.service.ts`（方案 A）**令 `capOverdraftAtLimit && !hold.allowOverdraft` 时极端尾差由平台吸收（`finalOverdraftDelta = 0`） | AC-02, AC-05, AC-07 | `core-domains/wecom`, `billing`, `credit` |
| **INV-04** | **20 秒欢迎语硬窗零阻塞、首加命中与落库一致**：`add_external_contact` 回调严禁同步等待 LLM；新加好友未落本地表时在 800ms 冷查预算内取 `unionid` 命中记忆草稿；未命中/过期/超时均零延迟降级回 930 模板且落库正文与实发一致 | 推活码/AB 级意向时异步预生成写 Redis（TTL 72h）；`executeWelcomeJob` 本地未命中且套餐允许、剩余窗口 `> 5s` 时在 `800ms` 硬超时内调一次 `getExternalContactDetail` 取 `unionid`，再 `withRedisTimeout(redis.getdel(key), 250, op)` 原子消费；持久化实发正文供 `executeIngestJob` 一致落库 | AC-05 | `core-domains/wecom`, `job-worker` |
| **INV-05** | **多租户隔离、配额防超发、撤权最高优先与回执补偿闭环**：全表显式 `tenantId` + FORCE RLS；解绑/撤权不等待长任务锁立即生效；并发审批不超月度配额；外部受理写库失败不重发 | `createTenantScope(tx, tenantId)` + `0061` 迁移 FORCE RLS；**解绑/撤权短 PG 事务直接置 `DISCONNECTED` + 清凭证 + 停同步/946**；审批短锁仅占配额置 `DISPATCHING`，外调移出长锁且每批前执行轻量 PG 只读状态复核；`withLock` 显式启 `autoRenew: true`；`RedisKeys.externalOperationReceipt`（TTL 24h）+ `wecom.nurture_receipt_poll` 滞留恢复与 952 `recovery_cases` 闭环 | AC-01, AC-07, AC-08 | `db`, `core-domains/wecom`, `subscription`, `job-worker` |
| **INV-06** | **五类 A2UI 契约防漂移、双入口审批双向同步与双 UI 门禁**：3 张新卡严格收口五类 `LiquidActionKind`，`/workbench` 与 `/scrm` 审批终态双向同步不复活且零死锁；全端零 `Drawer`、零紫色、零原生控件 | `a2ui-catalog.ts` + `a2ui-actions.ts` + `WorkbenchPage.tsx`（3 个 `modalKind` 复用 `/scrm` 弹窗）+ `useWorkbenchController.ts`（1 个 `DIRECT_API` handler：`wecom.feedback.ignore`）；`db-hitl-gate.ts` 事务内 `onApprovalCreatedInTx` 回填 `approvalId` 且两外发工具 `isHardRedline: true`；`/scrm` 按 `hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}` 与 `hitl_approvals` → `wecom_connections` → 草稿表固定锁序收敛，强校验 `transitionFromPending` 非空并经 `WecomHitlSyncPort` 复用 `agentSignalRepository.signalTurn` + `agentEventRepository.appendEventsAtomic` + `AgentCoordinator`；全部作废路径（驳回/惰性过期/扫盘过期/同会话替换/取消 Turn）同步置草稿 `CANCELLED` 且禁 `APPROVED_WITH_EDITS`（P0-5A/P1-5A/P1-5B）；`errors.ts` `PORTAL_FORBIDDEN_KEEP_CODES` 登记配额/套餐 403；`pnpm check:constraints`（U1–U5/U7/U8/T1–T4）+ `web-design-guidelines` 离线审计 | AC-09, AC-10 | `shared`, `ui`, `web-merchant`, `agent-worker`, `api` |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：在完全复用 Feature 930 企微接入底座（连接凭证、成员、企业标签、`unionid` 身份收敛、20s 欢迎语队列、`/scrm` 壳层与 `sys_wecom` 能力包）的前提下，以最小增量闭环交付四大核心能力：① 存量外部联系人 0 积分批量断点同步；② 智能沉默唤醒（东八区防骚扰频控 + ≤ 5 互斥分组 + L2 审批 + 员工手机 1 秒确认 + 回执与 0 积分超时轻催）；③ 合规朋友圈养熟排期与回执；④ AI 动态记忆欢迎语预生成与私域盲区/`LOST` 抗拒点一键反哺 976/934/931。
- **MVP 复用与减法原则**：
  - 复用 `packages/db/src/schema/wecom.ts` 现有 10 张表与 `wecomConnectionRepository.lockActiveByTenant` 锁机制，不另建平行客户主表、不自建审批引擎（复用 `hitl_approvals`）、不自建定时调度框架（复用 946 `proactive_routines` + BullMQ `JOB_QUEUES`）。
  - 复用 `packages/compliance`（文本 0 积分 DFA）与 `packages/core-domains/src/assets/distribution.ts`（932 实拍图召回与新增 `resolveAssetsForWecomDispatch` 批量合规复核 + 存储键解析，经 `ObjectStoragePort` 读取二进制；**不经过硬拒 `assets` 域的 `file-query.port.ts`**）。
  - 复用 `packages/billing` 的 `PLAN_CATALOG`、`MeteringService` 与 `CreditQueryPort`，严禁复制计费逻辑。
  - **MVP 减法（P2-03）**：① 后端不对 `TRIAL` 构造沙箱假数据，统一返回 `WECOM_PLAN_REQUIRED`（403，保留在当前页不跳 `/forbidden`），由前端 `ScrmPage.tsx` / `ScrmTrialSandbox.tsx` 承接纯前端静态沙箱；② 工作台 3 个 `INSPECT_NAV` Modal 直接复用 `/scrm` 同款弹窗组件，不维护双份弹窗。
  - 遵循 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与公用设计真源 [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)：所有前端视图仅使用 `@lingshu/ui` 语义原语与居中 `Modal`（零 `Drawer`、零原生表单控件、零硬编码颜色/圆角/阴影），编码与评审须通过 `web-design-guidelines` 离线逐行审计。
- **明确不做**：企微侧边栏 H5 与客户群活码/群发（Feature C）、代开发 `prod` 服务商协议栈、任何非官方外挂 Hook/RPA。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["前端与对话入口"]
        SCRM["/scrm 四 Tab 轻工作台<br/>养熟与复盘(唤醒/朋友圈/反哺) + Modal"]
        WB["/workbench AI 总管家<br/>3 张新 A2UI 卡 + 复用 /scrm Modal"]
        CRM["/crm 线索详情时间轴<br/>只读唤醒动态 + /scrm 深链"]
    end

    subgraph Runtime["控制面与执行进程"]
        API["apps/api<br/>/api/v1/merchant/scrm/*"]
        AGW["apps/agent-worker<br/>sys_wecom 7 工具 + HITL 卡构建器"]
        JBW["apps/job-worker<br/>wecom_welcome / async_workload / maintenance"]
    end

    subgraph Core["packages/core-domains/src/wecom (928 增量服务)"]
        SYNC["WecomContactSyncService<br/>5000上限逐页自续投 + 批量入池"]
        WAKE["WecomWakeupService<br/>东八区频控/互斥分桶/短锁派发/回执/轻催"]
        MOM["WecomMomentsService<br/>周排期/员工实际日限3条/实时媒体复核"]
        MEM["WecomWelcomeMemoryService<br/>A/B推码异步预生成 + 800ms冷查兜底"]
        FBK["WecomFeedbackService<br/>盲区&LOST聚类 + 幂等一键反哺"]
    end

    subgraph Deps["既有复用底座与上下游端口"]
        GW["WecomGatewayPort (Prod/Mock)<br/>+8 个企微官方合规 API"]
        BILL["billing + credit (方案A绝对0透支)<br/>PLAN_CATALOG / 余额>=0且ACTIVE预检"]
        COMP["980 Compliance + 932 Assets<br/>resolveAssetsForWecomDispatch + COS"]
        CROSS["944 Lead(批量入池/活动) / 976 KB Port /<br/>934 GEO / 931 Viral / 946 Routine / 952 Recovery"]
    end

    SCRM --> API
    CRM --> API
    WB --> AGW
    API --> Core
    AGW --> Core
    JBW --> Core
    Core --> GW
    Core --> BILL
    Core --> COMP
    Core --> CROSS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：新增逐客明细表 `wecom_wakeup_recipients` + 部分频控索引，且主表 `groups_json` 仅存摘要** | ① 物理唯一索引 `(tenant_id, campaign_id, external_userid)` 锁死单客互斥归组（BR-05）；② 部分索引 `(tenant_id, external_userid, touched_at DESC) WHERE receipt_status IN ('QUEUED','DELIVERED')` 一次查询同时覆盖东八区当日 1 次、当月 4 次与**跨月 3 天冷却窗**；③ `groups_json` 不冗余全量客户数组，消除大 JSON 写放大与列表传输开销。 | 多 1 张明细表；备选为 JSONB 展开或按 `sent_month_key` 建索引，前者千客扫描退化、后者月初 1~3 日跨月冷却漏判。 | 已修订（待复评） | §2.1.1 / [CODE_DESIGN.md §1](CODE_DESIGN.md) |
| **D-02：解绑优先短事务 + 审批短锁占配额 + 外调移出长锁每批查库** | 采纳 L4 主审裁决：解绑/撤权/门店冻结最高优先级不抢长任务锁，直接短 PG 事务置 `DISCONNECTED`；审批短锁仅在毫秒内完成「复核连接/配额/二次频控 + 置 `DISPATCHING`」；外调（上传媒体 + 企微接口）移出连接锁，采用任务级托管锁（`autoRenew: true`）且每批外调前做轻量 PG 只读状态复核。 | 外调期增加每批 1 次毫秒级只读查库；换取紧急解绑永不 409 阻塞且撤权即时阻断在途剩余外发。 | 已修订（待复评） | §2.1.2 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D-03：928 绝对 0 透支（P0-01 方案 A：动态高预冻 + `commitHold` 平台吸收极端尾差）** | ① 预检校验 `status === 'ACTIVE'` 且余额 `>= estimatedPoints && >= 0`；② 按分组数/条数动态上浮预冻基线并限制 `maxOutputTokens`；③ 扩展 `credit-commit.service.ts`，当 `capOverdraftAtLimit && !hold.allowOverdraft && plan.overdraftDelta > 0` 时由平台吸收极小尾差（`finalOverdraftDelta = 0`），严守第三会计恒等式与 INV-03 绝对 0 透支红线。 | 极少数实耗略超预冻且余额归零时平台吸收几分钱尾差；备选 B（放任记入 `overdraft_points`）会直接击穿 PRD BR-03 禁透支红线。 | **已确认（方案 A）** | §2.3.6 / [CODE_DESIGN.md §2](CODE_DESIGN.md) |
| **D-04：20s 欢迎语窗「本地查 → 800ms 冷查 `unionid` → 250ms `getdel`」+ 实发正文回写** | 解决高优 `WELCOME` 早于 `INGEST` 导致新客本地无 `unionid` 命中率为 0% 的阻断缺陷：本地未命中且套餐允许、距 20s 截止 `> 5s` 时，在 800ms 硬超时内调一次 `getExternalContactDetail` 取 `unionid`，再 `withRedisTimeout(getdel, 250, op)`；同时将实发文本回写供 `executeIngestJob` 一致落库 `wecom_messages`。 | 首次扫码冷查增加 ≤ 800ms（仍在 NFR-01 ≤ 1s 冷查预算与 20s 窗口内）；任意超时零等待降级回 0 积分模板。 | 已修订（待复评） | §2.3.4 / [CODE_DESIGN.md §5](CODE_DESIGN.md) |
| **D-05：外部受理回执暂存箱（TTL 24h）+ 轮询补偿 + 952 `recovery_cases` 闭环** | 企微受理成功但本地写库失败时，写入确定性键 `RedisKeys.externalOperationReceipt(tenantId, dispatchId/taskId, claimId)`（TTL 24h）；`wecom.nurture_receipt_poll` 每 10 分钟扫描滞留超 2 分钟的 `PENDING`/`DISPATCHING` 记录，先查暂存箱幂等回补并删键，超 5 分钟真无回执转 `UNKNOWN` 并登记 952 `recovery_cases`（按对象分流登记 `WECOM_WAKEUP_DISPATCH_UNKNOWN` 核验 `wecom_wakeup_dispatches` 与 `WECOM_MOMENTS_DISPATCH_UNKNOWN` 核验 `wecom_moments_tasks`，`isAnomalyStillPresent` 增补对应分支，P1-4C），绝不重发或退配额；滞留恢复独立查询（唤醒 `dispatches.dispatch_status = 'PENDING'`、朋友圈 `moments_tasks.status = 'DISPATCHING'`，均 `updated_at < now() - 2m`），不与 `last_synced_at ASC` 分页混用以防 `NULLS LAST` 饿死（P1-R4）。 | 增加维护轮询 1 个轻量扫描步骤；彻底消除规则 09 悬挂状态与重复群发风险。 | 已修订（待复核） | §2.1.2 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D-06：存量同步逐页自续投 + 944 批量入池；932 素材经 `resolveAssetsForWecomDispatch` 解析** | 944 新增 `LeadIngestPort.ingestLeadsBatch`（单页 ≤ 100 条按 `externalUserId` 排序一次性 `IN` 查重批量写、`autoHandoff: false`、23505 降级单条重试，单页 SQL ≤ 15 次，P1-4J），`executeSyncStep` 每次仅处理 1~2 页落游标后自续投下一 Job，消除 5,000 人 N+1 事务风暴；932 在 `assets/distribution.ts` 新增 `resolveAssetsForWecomDispatch` 一次性完成归属、`light === 'PASS'`、`storage_files.status = 'CONFIRMED' AND deleted_at IS NULL` 与 `{ providerCode, storageKey }` 解析，经 `storageRegistry.get(providerCode)` 读取二进制，绕开硬拒 `assets` 的 `file-query.port.ts` 并清理 `::` 隐患（P1-4J）。 | 944 与 932 各新增 1 个窄端口方法；完全满足 NFR-02 与 INV-01/INV-02。 | 已修订（待复核） | §2.3.1 / §2.3.2 / [CODE_DESIGN.md §6](CODE_DESIGN.md) |
| **D-07：`/workbench`（`HITL_DECISION`）与 `/scrm`（`POST .../approve`）双入口审批双向同步（P0-4A / P0-5A / P1-5A / P1-5B）** | ① `system-pack-governance.ts` 将 `sys_wecom_prepare_wakeup` / `sys_wecom_prepare_moments` 显式设 `isHardRedline: true`，`db-hitl-gate.ts` 补 `cardKind` 与 `STORE_TARGETED_HITL_TOOLS`，并经 `onApprovalCreatedInTx` 在 `replacePendingAndCreate` 同事务内原子回填 `created.id` 至草稿表且将 `cancelledApprovalIds` 关联草稿置 `CANCELLED`；② `/scrm` 批准/驳回在存在 `approvalId` 时固定锁序 **`hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}`**（PG 事务固定 **`hitl_approvals` → `wecom_connections` → 草稿表**），强校验 `transitionFromPending` 非空（为 `null` 时查最新态：已驳回/过期/作废则在短事务收敛草稿 `CANCELLED` 后抛 409，绝不误下发），经 `WecomHitlSyncPort` 同事务调 `agentSignalRepository.signalTurn`（`resultJson.decidedViaScrm = true`）+ `agentEventRepository.appendEventsAtomic`，提交后调 `AgentCoordinator.publishSessionCommitted` + `publishTurnWake`；③ 工作台 `execute()` 命中 `decidedViaScrm: true` 或草稿已非 `PENDING_APPROVAL` 时幂等短路；④ 全部作废路径（`agent-hitl.service.ts` 驳回/惰性过期、`agent.wait_deadline_sweep` 超时过期、`replacePendingAndCreate` 同会话替换、`agent-turn-control.service.ts` 取消 Turn）均同事务置关联 `PENDING_APPROVAL` 草稿 `CANCELLED`，且 `agent-hitl.service.ts` 对两工具显式拒绝 `APPROVED_WITH_EDITS`（422 `HITL_EDIT_NOT_SUPPORTED`）。 | `/scrm` 与 HITL 框架各增 1 处窄端口/回调，复用 961/962 既有信号与事件协议，无跨层倒依赖；彻底消除 AB-BA 死锁、Turn 悬挂 24h 覆写 `EXPIRED` 与双入口状态撕裂。 | 已修订（待第 6 轮复核） | §2.1.3 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 Schema 文件 `packages/db/src/schema/wecom-nurture.ts`（并从 `packages/db/src/schema/index.ts` 导出）及迁移 `packages/db/migrations/0061_wecom_nurture_and_feedback.sql`（`0060` 已被 `0060_team_invites_idempotency_key.sql` 占用，P1-4A；并在 `0061` 中更新 `proactive_routines.routine_type` 列注释——经核实 `0043` 中该列为普通 `TEXT NOT NULL`，无 DB `CHECK` 约束）。**所有新表强制显式 `tenant_id`、逻辑外键加索引（严禁 `FOREIGN KEY`/`REFERENCES`）、每表每字段带中文 `COMMENT`、启用 `ENABLE + FORCE ROW LEVEL SECURITY`（复用 `0059` 同款 `tenant_isolation` Policy）**。所有日期键（`YYYY-MM-DD`）与月份键（`YYYY-MM`）统一按 **东八区 `Asia/Shanghai`** 计算。

##### A. 既有表轻量增量字段（`packages/db/src/schema/wecom.ts`）

| 表名 | 新增列 | 类型与默认值 | 用途说明 |
|---|---|---|---|
| `wecom_connections` | `auto_wakeup_enabled` | `boolean NOT NULL DEFAULT false` | 沉默唤醒自动巡检开关（联动 946 Routine） |
| `wecom_connections` | `auto_moments_enabled` | `boolean NOT NULL DEFAULT false` | 朋友圈自动周排期开关（联动 946 Routine） |
| `wecom_connections` | `last_contact_sync_at` | `timestamptz NULL` | 最近一次存量外部联系人同步完成时间 |
| `wecom_contact_identities` | `corp_tag_ids_json` | `jsonb NOT NULL DEFAULT '[]'` | 存量同步/打标后的企微企业标签 ID 列表（支撑无对话老客降级按标签分组） |
| `wecom_contact_identities` | `contact_synced_at` | `timestamptz NULL` | 该客户最近一次同步时间 |
| `wecom_contact_identities` | `is_deleted_by_customer` | `boolean NOT NULL DEFAULT false` | 官方回执返回非好友/已删好友标记，后续唤醒前置跳过；**重加好友或存量同步再拉到时自动重置为 `false`** |
| `wecom_sessions` | `contact_way_pushed_at` | `timestamptz NULL` | 930 客服会话推送顾问活码时间（与 A/B 级意向判定双向触发记忆欢迎语预生成，见 P1-08） |

##### B. 新增 6 张核心表

| 表名（ID 前缀） | 核心字段（均含 `tenant_id` / `created_at` / `updated_at`） | 关键索引与唯一约束 |
|---|---|---|
| `wecom_contact_sync_runs` (`wcsync_`) | `connection_id`, `trigger_source ('MANUAL'\|'DAILY_CRON')`, `filter_tag_ids_json`, `status ('RUNNING'\|'PAUSED_RATE_LIMIT'\|'COMPLETED'\|'CAP_REACHED'\|'FAILED'\|'CANCELLED')`, `member_user_ids_json`, `cursor_member_idx`, `cursor_next_page`, `synced_count`, `merged_count`, `skipped_count`, `retry_count (int default 0)`, `next_retry_at (timestamptz)`, `max_cap (5000)`, `last_error_code`, `started_at`, `finished_at`, `created_by_user_id` | `uq_wecom_sync_runs_active_conn (tenant_id, connection_id) WHERE status IN ('RUNNING','PAUSED_RATE_LIMIT')`；`idx_wecom_sync_runs_tenant_created (tenant_id, created_at DESC)`；`idx_wecom_sync_runs_stale_poll (status, updated_at) WHERE status IN ('RUNNING','PAUSED_RATE_LIMIT')`（僵尸恢复） |
| `wecom_wakeup_campaigns` (`wwcamp_`) | `connection_id`, `store_id (null=多店汇总)`, `title`, `trigger_source`, `tiers_json`, `intent_levels_json`, `status ('DRAFT'\|'PENDING_APPROVAL'\|'DISPATCHING'\|'SENT'\|'PARTIAL_FAILED'\|'FAILED'\|'UNKNOWN'\|'CANCELLED')`, `eligible_count`, `skipped_summary_json`, `groups_json`（**≤5 组摘要：`groupKey/label/reasonBasis/text/assetIds/customerCount`，不存全量客户数组**）, `approval_id`, `quota_consumed (bool)`, `quota_month_key ('YYYY-MM' 东八区)`, `total_staff_count`, `confirmed_staff_count`, `delivered_customer_count`, `replied_72h_count`, `progressed_72h_count`, `dispatched_at`, `last_receipt_synced_at`, `created_by_user_id`, `approved_by_user_id`, `idempotency_key` | `uq_wecom_wakeup_campaigns_tenant_idem (tenant_id, idempotency_key)`；`idx_wecom_wakeup_campaigns_quota (tenant_id, quota_month_key, quota_consumed)`；`idx_wecom_wakeup_campaigns_list (tenant_id, status, created_at DESC)` |
| `wecom_wakeup_dispatches` (`wwdisp_`) | `campaign_id`, `connection_id`, `group_key`, `wecom_userid`, `staff_name`, `wecom_msgid`, `claim_id (text 确定性回执键)`, `target_count`, `dispatch_status ('PENDING'\|'DISPATCHED'\|'CONFIRMED'\|'PARTIAL_REJECTED'\|'FAILED'\|'UNKNOWN'\|'STAFF_RESIGNED')`, `sent_count`, `rejected_count`, `last_nudged_at`, `nudge_count`, `dispatched_at`, `confirmed_at`, `last_synced_at` | `uq_wecom_wakeup_dispatches_key (tenant_id, campaign_id, group_key, wecom_userid)`；`idx_wecom_wakeup_dispatches_poll_active (dispatch_status, last_synced_at) WHERE dispatch_status IN ('PENDING','DISPATCHED')`（平台只读回采/滞留恢复部分索引） |
| `wecom_wakeup_recipients` (`wwrcpt_`) | `campaign_id`, `dispatch_id`, `group_key`, `lead_id`, `external_userid`, `wecom_userid`, `sent_month_key ('YYYY-MM' 东八区)`, `sent_date_key ('YYYY-MM-DD' 东八区)`, `receipt_status ('QUEUED'\|'DELIVERED'\|'REJECTED_MONTHLY_LIMIT'\|'REJECTED_DAILY_LIMIT'\|'REJECTED_NOT_FRIEND'\|'FAILED')`, `reject_reason_text`, `touched_at`, `replied_within_72h (bool)`, `progressed_within_72h (bool)` | **`uq_wecom_wakeup_recipients_camp_ext (tenant_id, campaign_id, external_userid)`（DB 级单客互斥锁）**；**`idx_wecom_wakeup_recipients_freq (tenant_id, external_userid, touched_at DESC) WHERE receipt_status IN ('QUEUED','DELIVERED')`（东八区日/月/跨月3天冷却一索引全覆盖）**；`idx_wecom_wakeup_recipients_dispatch (tenant_id, dispatch_id)`；`idx_wecom_wakeup_recipients_72h (tenant_id, lead_id, touched_at)` |
| `wecom_moments_tasks` (`wmom_`) | `connection_id`, `store_id`, `batch_key`, `trigger_source`, `rhythm (WecomMomentsRhythm)`, `scheduled_date ('YYYY-MM-DD' 东八区草稿排期日)`, **`dispatched_date_key ('YYYY-MM-DD' 东八区实际下发日，用于员工日限3条校验)`**, `content_text`, `asset_ids_json (0~9 AssetId[])`, `target_wecom_user_ids_json`, `visible_tag_ids_json`, `compliance_status`, `compliance_summary`, `status ('DRAFT'\|'PENDING_APPROVAL'\|'DISPATCHING'\|'SENT'\|'PARTIAL_FAILED'\|'FAILED'\|'UNKNOWN'\|'CANCELLED')`, `approval_id`, `claim_id`, `wecom_job_id`, `wecom_moment_id`, `quota_consumed (bool)`, `quota_month_key ('YYYY-MM' 东八区)`, `total_staff_count`, `published_staff_count`, `visible_customer_count`, `staff_results_json`（列表查询显式 `.select(...)` 投影排除，P2-4E）, `dispatched_at`, `last_receipt_synced_at`, `created_by_user_id`, `approved_by_user_id`, `idempotency_key` | `uq_wecom_moments_tasks_tenant_idem (tenant_id, idempotency_key)`；`idx_wecom_moments_tasks_quota (tenant_id, quota_month_key, quota_consumed)`；`idx_wecom_moments_tasks_dispatch_date (tenant_id, dispatched_date_key, status) WHERE dispatched_date_key IS NOT NULL`（部分索引，P2-4E）；`idx_wecom_moments_tasks_poll_active (status, last_synced_at) WHERE status IN ('DISPATCHING','SENT','PARTIAL_FAILED')` |
| `wecom_feedback_insights` (`wfbk_`) | `store_id`, `kind (WecomFeedbackKind)`, `cluster_fingerprint`, `window_start_at`, `window_end_at`, `title`, `hit_count`, `masked_sample_quotes_json`, `suggested_target`, `suggested_title`, `suggested_content`, `status ('PENDING'\|'FEEDBACK_APPLIED'\|'IGNORED')`, `applied_targets_json`, `ignored_at` | `uq_wecom_feedback_insights_fp (tenant_id, kind, cluster_fingerprint, window_end_at)`；`idx_wecom_feedback_insights_list (tenant_id, status, hit_count DESC)` |

> 完整 Drizzle 类型骨架、Branded ID（`IdFactory` 新增 6 枚前缀）与新增 `RedisKeys` 注册清单见 [CODE_DESIGN.md §1](CODE_DESIGN.md)。

#### 2.1.2 数据流与状态机设计

##### A. 沉默唤醒 & 朋友圈统一任务状态机与异常恢复（遵守规则 09）

```mermaid
stateDiagram-v2
    [*] --> DRAFT : 商家起草 / 946 自动巡检生成
    DRAFT --> PENDING_APPROVAL : 提交 L2 HITL 审批(已过980合规)
    PENDING_APPROVAL --> CANCELLED : 老板/店长驳回或取消(不扣配额)
    PENDING_APPROVAL --> DISPATCHING : 短锁事务复核连接/配额/二次频控/员工实际日限3条\n写入 claim_id + quotaConsumed=true
    DISPATCHING --> SENT : 全部员工子任务官方受理成功
    DISPATCHING --> PARTIAL_FAILED : 部分员工受理成功、部分失败\n(不退配额; 失败dispatch关联recipients置FAILED)
    DISPATCHING --> FAILED : 全部员工子任务均失败\n(事务释放 quotaConsumed=false, recipients置FAILED)
    DISPATCHING --> UNKNOWN : 外调结果未知且滞留>5min无暂存回执\n(登记952 recovery_cases, 绝不重发或退配额)
    UNKNOWN --> SENT : 人工/952核查确认已受理并回补
    SENT --> SENT : 定时回采回执 / 72h归因 / 0积分轻催
    PARTIAL_FAILED --> PARTIAL_FAILED : 定时回采已成功子任务回执
```

**异常与恢复矩阵（L4 必核边界）**：
1. **外部已受理但本地写库失败（P0-04 / 规则 09 闭环）**：
   - 进入 `DISPATCHING` 时为每条 `dispatch`（或朋友圈 `task`）生成确定性 `claim_id`；
   - `add_msg_template` / `add_moment_task` 返回官方 `msgid` / `jobid` 后，若 DB 提交异常，立即写入租户隔离暂存箱 `RedisKeys.externalOperationReceipt(tenantId, dispatchIdOrTaskId, claimId)`（**TTL `86400s` = 24h**）并短退避重试一次；
   - `wecom.nurture_receipt_poll`（每 10 分钟）执行**滞留恢复子步骤**：扫描 `dispatch_status = 'PENDING'` 或朋友圈 `status = 'DISPATCHING'` 且 `updated_at < now() - 2 minutes` 的记录，先读暂存箱，命中则幂等回补 `wecomMsgId`/`wecomJobId`、推进状态并删除暂存键；若滞留 `> 5 minutes` 仍无暂存回执，置为 `UNKNOWN` 并向 952 `recovery_cases` 登记核查工单，**绝不重发官方接口、绝不自动退回配额**。
2. **解绑/撤权最高优先级与外调失权即时阻断（P0-03 主审裁决 / AC-08）**：
   - `wecom-connection.service.ts` 解绑/撤权/门店冻结**绝不等待长任务锁**，直接走短 PG 事务：置 `conn.status = 'DISCONNECTED'` + 清密文凭证 + 将活跃同步置 `CANCELLED` + 调用 `proactiveRoutineService.pauseRoutinesByTypesForSystem` 暂停 946 关联巡检；
   - 唤醒/朋友圈审批下发的连接短锁（`wecom:conn-write:${connectionId}`，`ttlMs: 15_000, autoRenew: true, maxDurationMs: 30_000`）+ PG `wecom_connections` `FOR UPDATE` 行锁**仅覆盖毫秒级状态变更事务**（复核连接/门店/员工 + 占配额 + 唤醒二次频控过滤 / 朋友圈实际下发日 3 条校验 + 置 `DISPATCHING`）；
   - 实际外调（932 媒体校验、`uploadTempMedia`、`addMsgTemplate`/`addMomentTask`）移出连接锁，在任务级锁（`autoRenew: true, maxDurationMs: 120_000`）内按批次执行，**每批外调前执行轻量 PG 只读状态复核**（连接 `ACTIVE` + 门店非 `FROZEN` + 目标员工 `isActive`），失权立即终止剩余批次。
3. **整批全败 vs 部分成功（AC-03 / P1-03）**：单条 `dispatch` 外调失败时，**同事务将关联 `wecom_wakeup_recipients.receipt_status` 置为 `'FAILED'`**（确保不误占官方频控）；若 `succeededDispatchCount === 0` 则主任务置 `FAILED` 并重置 `quotaConsumed = false` 退回当月配额；若 `succeededDispatchCount > 0` 则保留 `quotaConsumed = true` 并落库 `PARTIAL_FAILED`。
4. **跨租户定时任务隔离与防惊群（P1-04 / P1-05）**：
   - `wecom.nurture_receipt_poll`（每 10 分钟）与 `wecom.contact_sync_daily`（每日 03:30）遵循 `recovery-scan.job.ts` 范式：`withPlatformAdminTransaction` 只读枚举待处理记录（单轮 ≤ 200、仅限 72h 内未终态、按 `last_synced_at ASC, id ASC` 稳定分页），再按 `tenantId` 有界并发（≤ 5）进入 `withTenantTransaction` 执行并推进 `last_synced_at`；
   - `wecom.contact_sync_daily` 按 `delayMs = (hash(connectionId) % 3600) * 1000` 在 03:30–04:30 内错峰投递 `wecom.contact_sync_step`；
   - 维护轮询同步扫描僵尸 `RUNNING`（`updated_at < now() - 5 minutes` 且无活跃锁）与到期 `PAUSED_RATE_LIMIT` 同步任务，自动续投（超 3 次置 `FAILED`）；同步游标与终态更新强带 `WHERE status IN ('RUNNING', 'PAUSED_RATE_LIMIT')`，防止覆写已撤权的 `CANCELLED`。

##### B. AI 动态记忆欢迎语竞态兜底流（INV-04 / P0-02 / NFR-01）

```mermaid
sequenceDiagram
    participant KF as 930 微信客服 (session-host / enrich)
    participant Q as BullMQ async_workload
    participant MEM as WecomWelcomeMemoryService
    participant RDS as Redis (TTL 72h)
    participant WH as add_external_contact (20s 硬窗)
    participant WLC as WecomWelcomeService (wecom_welcome)
    participant GW as WecomGatewayPort (800ms 冷查)

    KF->>Q: 推活码(contact_way_pushed_at) & A/B意向 -> 幂等入队 wecom.welcome_memory_prepare
    Q->>MEM: 余额 >= 0 且 ACTIVE 只读预检 (allowOverdraft=false, 方案A)
    alt 余额充足
        MEM->>MEM: LLM(限maxOutputTokens)生成 + 980合规检查
        MEM->>RDS: SET ls:{tid}:wecom:welcome-memory:{unionid} EX 259200
    else 余额不足或合规不通过
        MEM-->>Q: 静默跳过/丢弃并留审计日志
    end

    WH->>WLC: 受理回调(冻结0积分模板快照) -> wecom_welcome 队列
    WLC->>WLC: 查本地 wecomIdentityRepository 获取 unionid
    alt 本地未命中 & 套餐允许 & 剩余窗口 > 5s
        WLC->>GW: getExternalContactDetail (800ms 硬超时)
    end
    alt 拿到 unionid
        WLC->>RDS: withRedisTimeout(GETDEL key, 250ms, op)
    end
    alt 命中且合规
        WLC->>WLC: 毫秒级调 send_welcome_msg (记忆版) 并持久化实发正文
    else 未命中 / 过期 / 超时 / 秒加未就绪
        WLC->>WLC: 零等待降级调 send_welcome_msg (冻结的0积分模板版) 并持久化实发正文
    end
    Note over WLC: 后续 executeIngestJob 读取实发正文落库 wecom_messages 保证一致
```

#### 2.1.3 接口设计

##### A. 商家端 HTTP API（挂载于 `apps/api/src/modules/wecom/`，统一前缀 `/api/v1/merchant/scrm`）

所有接口均强制经 `TenantContext` 鉴权 + 门店范围校验 + 既有 `ROLE_PERMISSIONS` 校验（不新增权限码）；`TRIAL` 租户调真实接口统一返回 `WECOM_PLAN_REQUIRED`（403，已登记 `PORTAL_FORBIDDEN_KEEP_CODES`，不跳 `/forbidden`，前端展示静态沙箱与升级引导）：

| 方法与路径 | 所需权限码 / 角色门禁 | 套餐/门禁 | 核心职责与幂等说明 |
|---|---|---|---|
| `POST /scrm/contacts/sync` | `connector.manage` | `allowExternalContactSync` | 启动存量外部联系人同步（可选 `filterTagIds`），0 积分，防并发重跑 |
| `GET /scrm/contacts/sync/latest` | `lead.view` | `allowRealBinding` | 查询最近一次同步任务状态、进度（新增/合并/跳过）、是否达 5,000 上限 |
| `GET /scrm/nurture/overview` | `lead.view` | `allowRealBinding`（TRIAL 返回 `WECOM_PLAN_REQUIRED`） | **`ScrmPage.tsx` 沿用实时 `overview.isTrialSandbox` 短路，仅在 `!overview.isTrialSandbox` 时挂载 `ScrmNurtureTab` 并请求本接口（P1-R3/P2-4C）**；返回沉默 3/7/15 天雷达计数（0 积分）、本月唤醒/朋友圈配额余量、员工确认率、自动巡检/周排期开关状态 |
| `GET /scrm/wakeup/campaigns` | `lead.view` | `allowRealBinding` | 分页列表（支持 `storeId`、`status` 筛选；`groups_json` 仅返回摘要） |
| `POST /scrm/wakeup/campaigns/draft` | `content.generate` | `LITE`+，余额 ≥ 0 且 `ACTIVE` 最前置 | 扫描静默线索 + 东八区防骚扰过滤 + AI ≤ 5 互斥分组话术 + 932 实拍图召回 + 980 合规校验（`idempotencyKey` 幂等） |
| `GET /scrm/wakeup/campaigns/:id` | `lead.view` | `allowRealBinding` | 详情 + 逐员工回执 + 拒发原因 + 72h 转化统计 |
| `PATCH /scrm/wakeup/campaigns/:id` | `content.generate` | 仅 `DRAFT`/`PENDING_APPROVAL` | 行内微调分组勾选、话术、0~9 张实拍图（实时复过 980 合规与 932 素材态） |
| `POST /scrm/wakeup/campaigns/:id/approve` | `content.publish` | 仅老板/店长；月度配额防超发 | L2 批准下发至员工手机；请求体统一 `{ decision: 'APPROVED' \| 'REJECTED', reason?, idempotencyKey }`，`REJECTED` 仅置 `CANCELLED` 不占配额；若草稿关联 `approvalId`，按 `hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}` 固定锁序经 `WecomHitlSyncPort` 强校验 `transitionFromPending` + `signalTurn(decidedViaScrm: true)` + `appendEventsAtomic` 并于提交后调 `AgentCoordinator` 唤醒/推送（P0-5A/P1-R3） |
| `POST /scrm/wakeup/campaigns/:id/nudge` | `content.publish` | `allowStaffNudge`（`PRO`+） | 对超 4h 未确认员工发 0 积分企微应用消息轻催（单员工 12h 冷却防刷屏） |
| `GET /scrm/moments/tasks` | `lead.view` | `allowRealBinding` | 周排期与历史朋友圈列表（投影排除 `staff_results_json`；`ENTERPRISE` 附跨门店执行排行） |
| `POST /scrm/moments/tasks/draft` | `content.generate` | `LITE`+，余额 ≥ 0 且 `ACTIVE` 最前置 | 起草单条或一周朋友圈排期（联动 947/976/931/932 + 980 合规） |
| `PATCH /scrm/moments/tasks/:id` | `content.generate` | 仅 `DRAFT`/`PENDING_APPROVAL` | 行内微调文案、0~9 张实拍图、排期日期（含顺延次日）与目标员工 |
| `POST /scrm/moments/tasks/:id/approve` | `content.publish` | 仅老板/店长；员工实际下发日限 3 条校验 | L2 批准下发 `add_moment_task`；请求体同唤醒 `{ decision, reason?, idempotencyKey }`，`REJECTED` 驳回取消；若关联 `approvalId` 同唤醒走 `hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}` 固定锁序 + `WecomHitlSyncPort` 强校验收敛与 `AgentCoordinator` 推送（P0-5A/P1-R3）（超日限返回 409 `WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED` + 冲突员工名单 `COPY-205`） |
| `POST /scrm/moments/tasks/:id/nudge` | `content.publish` | `allowStaffNudge`（`PRO`+） | 对超 4h 未发表员工发 0 积分轻催（12h 冷却） |
| `PUT /scrm/nurture/automation` | **`canManageTenantConfig`（仅 `tenant_owner` 或单店 `store_manager`，P1-02）** | `allowAutoWakeupRoutine` / `allowAutoMomentsSchedule` | 复用 `@lingshu/shared` `assertWecomTenantConfigPermission({ role: ctx.role, activeStoreCount })`（P2-4A）；切换自动沉默巡检与朋友圈周排期开关（单店 `store_manager` 以 `scope: 'STORE', storeId: activeStoreId` 创建 946 Routine，`tenant_owner` 为 `scope: 'TENANT'`，P1-4D） |
| `GET /scrm/feedback/insights` | `lead.view` | `LITE` 仅返回 Top 3 只读；`PRO`+ 全量 | 查询近 7/30 天高频未答盲区与 `LOST` 抗拒点列表 |
| `GET /scrm/feedback/insights/:id` | `lead.view` | `allowRealBinding`（P1-4E） | 查询单条洞察详情（供工作台 `INSPECT_NAV: wecom_feedback_apply_confirm` 复用 `ScrmFeedbackApplyModal` 弹窗拉取详情） |
| `POST /scrm/feedback/insights/refresh` | `content.generate` | `PRO`+，余额 ≥ 0 且 `ACTIVE` 最前置，冷却 30 分钟 | 手动触发近 7 天盲区与抗拒点重新聚类 |
| `POST /scrm/feedback/insights/:id/apply` | `kb.manage` (976) / `content.generate` (934/931) | `FULL_WITH_FEEDBACK`（`PRO`+） | 居中确认弹窗提交一键反哺（`target: 'KB_QA' \| 'GEO_FAQ_DRAFT' \| 'VIRAL_TOPIC_DRAFT'` + `storeId?` + `idempotencyKey` 幂等） |
| `POST /scrm/feedback/insights/:id/ignore` | `content.generate` | `FULL_WITH_FEEDBACK`（`PRO`+） | 标记洞察为 `IGNORED` 原地收敛 |

##### B. `WecomGatewayPort` 新增 8 个企微官方接口（Prod + Mock 双实现）

位于 `packages/core-domains/src/wecom/ports.ts`，同步实现于 `adapters/wecom-prod.gateway.ts`（显式 8s 超时 + 支持透传 `AbortSignal` 以满足 800ms 冷查超时 + 频控码 `45009/45033` 指数退避）与 `adapters/wecom-mock.gateway.ts`（支持注入分页、频控、部分拒发与超时模拟）：

1. `batchGetExternalContactsByUser(tenantId, connectionId, creds, input: { userIds: readonly string[]; cursor?: string; limit?: number })` → `externalcontact/batch/get_by_user`
2. `addMsgTemplate(tenantId, connectionId, creds, input: { senderWecomUserId; externalUserIds; text; attachments?: readonly WecomImageAttachment[] })` → `externalcontact/add_msg_template`
3. `getGroupmsgTask(tenantId, connectionId, creds, input: { msgid; cursor?; limit? })` → `externalcontact/get_groupmsg_task`
4. `getGroupmsgSendResult(tenantId, connectionId, creds, input: { msgid; userId; cursor?; limit? })` → `externalcontact/get_groupmsg_send_result`
5. `addMomentTask(tenantId, connectionId, creds, input: { text; attachments?: readonly WecomImageAttachment[]; visibleRange: { senderUserIds; externalTagIds? } })` → `externalcontact/add_moment_task`
6. `getMomentTaskResult(tenantId, connectionId, creds, input: { jobId })` → `externalcontact/get_moment_task_result`
7. `getMomentSendResult(tenantId, connectionId, creds, input: { momentId; userId; cursor?; limit? })` → `externalcontact/get_moment_send_result`
8. 复用既有 `getExternalContactDetail`（支持可选 `signal?: AbortSignal`）、`uploadTempMedia`、`sendAppMessage`、`sendWelcomeMsg`。

##### C. 总管家 `sys_wecom` 扩展工具、3 张新 A2UI 业务卡与工作台宿主接线（P0-07）

- `apps/agent-worker/src/system-packs/sys-wecom.pack.ts` 新增 **7 个工具**：
  - 只读（3 个）：`sys_wecom_wakeup_radar`（沉默商机雷达）、`sys_wecom_nurture_receipts`（唤醒与朋友圈执行回执）、`sys_wecom_feedback_summary`（盲区与抗拒点摘要，输出 `wecom_feedback_digest` 卡）。
  - L2 写工具（4 个）：`sys_wecom_prepare_wakeup`（输出 `wecom_wakeup_confirm` 卡，`system-pack-governance.ts` 设 `isHardRedline: true`，经 `db-hitl-gate.ts` `onApprovalCreatedInTx` 同事务回填 `approvalId` 至草稿表，P1-5A；`execute()` 命中 `decidedViaScrm: true` 或草稿非 `PENDING_APPROVAL` 时幂等短路，P0-5A）、`sys_wecom_prepare_moments`（输出 `wecom_moments_confirm` 卡，同上 `isHardRedline: true` + `onApprovalCreatedInTx` 回填 + `execute()` 短路）、`sys_wecom_trigger_contact_sync`（0 积分触发存量同步，确认卡**复用既有 `system_op_confirm`**）、**`sys_wecom_nudge_unconfirmed_staff`（0 积分一键轻催超 4h 未确认员工，补齐 FR-09）**。
- `packages/shared/src/a2ui-catalog.ts` & `a2ui-actions.ts`：
  - 新增组件名：`wecom_wakeup_confirm`、`wecom_moments_confirm`（均加入 `HITL_CONVERGEABLE_CARD_COMPONENTS`）、`wecom_feedback_digest`，全部带 `.strict()` Props Zod Schema（见 [CODE_DESIGN.md §8](CODE_DESIGN.md)）：两张审批卡 `resolvedState` 必须为 `HitlApprovalResolvedStateSchema.optional()`、`approvalId: startsWith('hitl_')`，并含 `cannotDecideReason` / `complianceSummary`（P0-R2）；`wecom_feedback_digest.kind` 使用共享 `WecomFeedbackKindSchema`（`'KF_BLIND_SPOT' | 'LOST_OBJECTION'`，P1-R1）；3 张卡均声明 `allowedActionKinds`（两张审批卡为 `['HITL_DECISION', 'INSPECT_NAV']`，摘要卡为 `['INSPECT_NAV', 'DIRECT_API']`，P1-4E/P1-4F/P2-R1）。
  - 新增 `A2UI_DIRECT_API_KEYS`：仅新增 **`wecom.feedback.ignore`**（移除绕过确认弹窗的 `wecom.feedback.apply` 以及与审批卡生命周期错位的 `wecom.wakeup.nudge`/`wecom.moments.nudge`；反哺统一走 `INSPECT_NAV` 弹窗确认，工作台轻催统一由 `sys_wecom_nudge_unconfirmed_staff` 工具与详情弹窗承接，P1-4E/P1-4F）。
  - 新增 `LIQUID_INSPECT_MODAL_KINDS`：`wecom_wakeup_detail`、`wecom_moments_detail`、`wecom_feedback_apply_confirm`。
- **工作台宿主完整接线（P0-07 / P2-03 / P1-4E / P1-4F）**：
  - `apps/web-merchant/src/pages/WorkbenchPage.tsx`：挂载 `wecom_wakeup_detail` / `wecom_moments_detail` / `wecom_feedback_apply_confirm` 三个 `modalKind`，**直接复用 `/scrm` 同款弹窗组件**（`ScrmWakeupDetailModal` / `ScrmMomentsModal` / `ScrmFeedbackApplyModal`，其中反哺弹窗通过 `GET /scrm/feedback/insights/:id` 按 ID 拉取单条详情）；
  - `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`：注册 1 个 `DIRECT_API` handler（`wecom.feedback.ignore`），调用 `scrm.api.ts` 并局部刷新卡片状态。

---

### 2.2 配置与契约变更

无新增外部密钥或配置中心项，复用既有企微凭证加密信封与常量配置。新增以下常量、错误码、枚举与 Seed 数据：

| 配置项 | 来源文件 | 默认值 / 行为 | 生效时机 |
|---|---|---|---|
| 错误码与 403 原位拦截白名单（P0-06） | `packages/shared/src/errors.ts` | 仅新增 `WECOM_CONNECTION_INACTIVE`、`WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED`（`PLAN_QUOTA_EXCEEDED`、`WECOM_PLAN_REQUIRED`、`GEO_ANCHOR_NOT_FOUND` 已存在于 `ErrorCode`，P2-R1）；将 `PLAN_QUOTA_EXCEEDED`、`WECOM_PLAN_REQUIRED` 加入 `PORTAL_FORBIDDEN_KEEP_CODES` | 代码发布即时生效 |
| 枚举增量（P0-06 / P1-01 / P1-07 / P2-4B） | `packages/shared/src/kb.ts`, `lead.ts`, `proactive-routine.ts`, `proactive-routine-labels.ts`, `tenant.ts` | `KbSourceChannelSchema` 增补 `'wecom_feedback'`；`LEAD_ACTIVITY_TYPES` 增补 `'WECOM_WAKEUP_SENT'`/`'WECOM_WAKEUP_REPLIED'`；直接在既有 `ROUTINE_TYPES` 追加 3 个值（`WECOM_WAKEUP_SCAN` / `WECOM_MOMENTS_SCHEDULE` / `WECOM_FEEDBACK_CLUSTER`，经核实 `0043` 表无 DB CHECK 约束，仅 `0061` 更新列注释），`getRoutineKindByType` 归入 `'SCHEDULED'`，**同步在 `proactive-routine-labels.ts` 补齐 3 项中文标签（穷尽 `Record<RoutineType, string>` 防编译报错，P2-4B）**；`RedisKeys` 注册 `wecomWelcomeMemory`、`wecomFeedbackRefreshCooldown` | 代码发布即时生效 |
| `PLAN_CATALOG[planCode].wecom` 新增 9 项权益字段 | `packages/billing/src/domain/plans.ts` & `packages/shared/src/wecom.ts` | 按 PRD §8.2 A 表精确赋值 | 代码发布即时生效 |
| 4 项新 `MeterKey` 费率种子（P2-01） | `packages/billing/src/domain/catalog-seed-data.ts` | `wecom.wakeup_draft` / `wecom.moments_draft` / `wecom.feedback_cluster` / `wecom.welcome_memory_draft`，**复用 `asset.understand` 父单聚合结构（`mode: 'FLAT_UNIT'`, `unitCostMicros: 0, pointsPerUnit: 1`）**；调用统一为 `estimateAndHold({ estimatedUsage: { mode: 'FLAT_UNIT', quantity }, allowOverdraft: false })` → 子 LLM `AGGREGATE_TO_PARENT`（限 `maxOutputTokens`）→ `settleAggregatedCommit({ capOverdraftAtLimit: true })`，**严禁 `LLM_TOKEN` 入参与 `settleCommit`**（P0-R1）；方案 A 平台吸收极端尾差 | 启动 seed / 迁移生效 |
| BullMQ 新增 Job 与定时调度（须同步更新 `ASYNC_WORKLOAD_JOB_NAMES` / `ASYNC_WORKLOAD_JOB_NAME_VALUES` / `REQUIRED_QUEUE_JOB_HANDLERS`；两个定时任务另入 `MAINTENANCE_JOB_NAMES` / `MAINTENANCE_JOB_NAME_VALUES` / `MAINTENANCE_JOB_DEFINITIONS`，P1-4I；自续投 `idempotencyKey = wcsync:{runId}:{memberIdx}:{cursor}` 确定性去重） | `packages/shared/src/jobs.ts` & `apps/job-worker/src/worker-app.ts` | `wecom.contact_sync_step` / `wecom.welcome_memory_prepare` / `wecom.entitlement_reconcile`（`async_workload`）；`wecom.nurture_receipt_poll`（每 10 分钟，含暂存箱补偿 + 僵尸同步恢复）、`wecom.contact_sync_daily`（每日 03:30 错峰 0~3600s 入队） | `job-worker` 启动生效 |

---

### 2.3 分模块详细设计

#### 2.3.1 存量外部联系人合规同步（`WecomContactSyncService`，FR-01 / P0-05 / P1-05）

- **文件**：`packages/core-domains/src/wecom/services/wecom-contact-sync.service.ts`（新增）
- **核心链路**：
  1. 启动前校验套餐 `allowExternalContactSync`、`conn.status === 'ACTIVE'`，写入 `wecom_contact_sync_runs`（`uq_wecom_sync_runs_active_conn` 防并发重跑），快照当前 `isActive = true` 成员列表并投递 `wecom.contact_sync_step`。
  2. **逐页短任务 + 批量入池（消除 N+1 风暴）**：`executeSyncStep` 持任务级锁（`ttlMs: 30_000, autoRenew: true, maxDurationMs: 120_000`），**单次 Job 仅执行 1~2 页（≤ 200 条）**：
     - 每页外调前执行轻量 PG 只读状态复核（确认 `conn.status === 'ACTIVE'` 且 `run.status IN ('RUNNING', 'PAUSED_RATE_LIMIT')`）；
     - 调 `batchGetExternalContactsByUser(userIds[memberIdx..+20], cursor, limit=min(100, remainingCap))`；
     - 在单事务内调用 `upsertSyncedContactsBatch` 批量 upsert `wecom_contact_identities`（同步写入 `corpTagIdsJson`、`contactSyncedAt`，并**重置 `isDeletedByCustomer = false`**），再调用 **944 新增 `LeadIngestPort.ingestLeadsBatch(ctx, pageItems)`** 单事务批量查重入池；**严禁逐条循环**：单页 ≤ 100 人按 `externalUserId` 排序防死锁，一次性 `IN` 查重 + 批量 `INSERT ... ON CONFLICT`（`autoHandoff: false`），遇 `23505` 唯一冲突降级单条重试，单页 SQL ≤ 15 次（P1-4J）；
     - 用条件更新 `WHERE id = $1 AND tenant_id = $2 AND status IN ('RUNNING', 'PAUSED_RATE_LIMIT')` 推进 `cursorMemberIdx`/`cursorNextPage` 与计数；未结束且未达 5,000 上限时自续投下一个 `wecom.contact_sync_step` 并释放锁。
  3. **5,000 封顶、频控退避与僵尸恢复**：达 5,000 上限置 `CAP_REACHED`（`COPY-202`）；遇企微频控置 `PAUSED_RATE_LIMIT` + `nextRetryAt` 并延迟续投；维护轮询自动恢复超 5 分钟无更新且无活跃锁的僵尸 `RUNNING` 任务。

#### 2.3.2 智能沉默唤醒与回执轻催（`WecomWakeupService`，FR-02 / FR-03）

- **文件**：`packages/core-domains/src/wecom/services/wecom-wakeup.service.ts`（新增）
- **核心链路**：
  1. **0 积分商机扫描（东八区口径）**：调 944 `LeadNurtureQueryPort.listSilentWecomLeads`，再单条批量 SQL 查 `wecom_wakeup_recipients`（利用部分索引 `touched_at >= min(shanghaiMonthStart, now - 3d)` 一次精准覆盖当日 ≥ 1 / 本月 ≥ 4 / 跨月 3 天冷却窗）与 `wecom_contact_identities`（跳过 `isDeletedByCustomer = true` 或离职员工）。
  2. **余额 ≥ 0 且 `ACTIVE` 最前置预检**：`eligible.length === 0` 直接返回；否则按预估分组数动态计算预冻点数，执行 `assertWecomNurtureCreditOrThrow`（账户冻结抛 `CREDIT_ACCOUNT_FROZEN`，余额不足抛 `AppError.insufficientCredits`）。
  3. **互斥分桶与素材召回**：有历史顾虑按顾虑聚类，无对话老客降级按「企微企业标签 + 沉默梯队」分桶；上限 ≤ 5 组，`Set<externalUserId>` 强互斥；LLM 生成限制 `maxOutputTokens`；经 932 `WecomAssetSearchPort.searchStorePhotos` 召回 `PASS` 实拍图；文案经 `WecomComplianceGuardPort.checkFields` 过 980 合规；`groups_json` 仅存分组摘要（不存全量客户）。
  4. **L2 审批短锁与外调解耦**：
     - 审批短锁（若关联 `approvalId` 且非 `fromHitlResume`，先持 `hitl:decide:${approvalId}` 再持 `wecom:conn-write:${connectionId}`；PG 事务内固定按 **`hitl_approvals` → `wecom_connections` → 草稿表** 锁序）内先经 `WecomHitlSyncPort.syncScrmDecisionInTx` 强校验 `transitionFromPending` 非空（为 `null` 时查最新态，已驳回/过期/作废则在短事务将草稿置 `CANCELLED` 后抛 409 阻断下发），再复核连接/门店/员工、月度配额、**二次过滤东八区频控与冷却窗**，原子置 `DISPATCHING` + `quotaConsumed = true` + 写 `wecom_wakeup_dispatches`（含 `claimId`）与 `wecom_wakeup_recipients`（唯一索引锁死互斥），同事务调 `agentSignalRepository.signalTurn`（`resultJson.decidedViaScrm = true`）与 `agentEventRepository.appendEventsAtomic`，提交后经 `WecomHitlSyncPort.publishAfterCommit` 调 `AgentCoordinator.publishSessionCommitted` + `publishTurnWake`（P0-5A）；
     - 释放连接锁后，经 932 **`resolveAssetsForWecomDispatch`** 批量复核 `assetIds` 均为 `PASS` 且关联 `storage_files.status = 'CONFIRMED' AND deleted_at IS NULL`，返回 `{ assetId, providerCode, storageKey, mimeType, fileSize }[]`（**纯 COS 对象键，严禁含 `::` 复合键**），通过扩展后的 `WecomAssetSearchPort.downloadAssetBuffer(storageKey, providerCode)`（P2-5A）按 `storageRegistry.get(providerCode)` 读取二进制并 `uploadTempMedia`（并顺手清理 `worker-app.ts` 既有 `::` 隐患，P1-R9/P1-4J）；按 `(groupKey, wecomUserId)` 有界并发（≤ 3）调 `addMsgTemplate`，**每批前复核 PG 连接/门店/员工有效态**；
     - 撤权/连接失效时将**当前批起全部剩余未执行 `dispatches` 与 `recipients`** 置 `FAILED`（P1-R5）；单条 `dispatch` 失败同事务置关联 `recipients.receipt_status = 'FAILED'`；每次更新 `dispatch` 终态后聚合收敛 `campaign` 主单终态（外调崩溃/失锁不再永久卡 `DISPATCHING`）；受理成功但写库失败落 `RedisKeys.externalOperationReceipt`（TTL 24h）；全败回滚 `quotaConsumed = false`。
  5. **回执回采、72h 归因与 0 积分轻催**：`wecom.nurture_receipt_poll` 平台枚举后按租户隔离回采 `getGroupmsgTask` / `getGroupmsgSendResult`，对 72h 内 `DELIVERED` 客户批量调 944 `countLeadEngagementAfter` 并经 `appendNurtureActivitiesBatch` 写入 `/crm` 时间轴；超 4h 未确认员工支持 0 积分轻催（12h 冷却）。

#### 2.3.3 合规朋友圈养熟排期与回执（`WecomMomentsService`，FR-04 / FR-05）

- **文件**：`packages/core-domains/src/wecom/services/wecom-moments.service.ts`（新增）
- **核心链路**：
  1. **余额 ≥ 0 且 `ACTIVE` 最前置预检** → 按拟生成条数动态计算预冻基线 + `maxOutputTokens` 限制 → 联动 947/976/931/932 生成文案与实拍图 `assetIds`（0~9 张）→ 全量过 980 合规。
  2. **按员工实际下发日（东八区）日限 3 条硬门禁（P1-03）**：审批短锁内按**当日东八区实际下发日 `dispatchedDateKey`**（而非草稿 `scheduledDate`）统计状态为 `DISPATCHING`/`SENT`/`PARTIAL_FAILED`/`UNKNOWN` 的任务中各目标员工当日已占条数；任一员工 ≥ 3 条抛 `WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED`（409）并附冲突员工名单与顺延次日建议。
  3. **实时媒体复核与外调解耦**：释放连接锁后，经 `resolveAssetsForWecomDispatch` 复核非 `BLOCKED` + `uploadTempMedia`，外调前复核 PG 连接/门店/员工有效态再调 `addMomentTask`；写库失败落 24h 暂存箱；定时回采 `getMomentTaskResult` → `getMomentSendResult`，支持超 4h 0 积分轻催与 `ENTERPRISE` 跨门店执行排行。

#### 2.3.4 AI 动态记忆欢迎语预生成与 20 秒窗零阻塞降级（`WecomWelcomeMemoryService`，FR-06 / P0-02 / P1-08）

- **文件**：`packages/core-domains/src/wecom/services/wecom-welcome-memory.service.ts`（新增）+ 改造 `wecom-welcome.service.ts`、`wecom-session-host.service.ts`、`wecom-tag-enrich.service.ts`
- **双向触发与幂等防重（P1-08 / P1-4G）**：
  - `wecom-session-host.service.ts` 推活码时更新 `wecom_sessions.contact_way_pushed_at = now()`，若本会话已判定 A/B 意向且套餐 `allowDynamicMemoryWelcome === true`，以绑定本次推码时间戳的幂等键 **`wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt.getTime()}`** 入队 `wecom.welcome_memory_prepare`（支持 72h 内二次推码覆盖缓存并重置 TTL，P1-4G）；
  - `wecom-tag-enrich.service.ts` 判定 A/B 意向后，若 `contact_way_pushed_at IS NOT NULL`，以相同幂等键 `wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt.getTime()}` 入队 `wecom.welcome_memory_prepare`（避免同次推码双向重复触发）。
- **异步预生成**：只读预检 `status === 'ACTIVE'` 且余额 ≥ 0（`allowOverdraft: false` + 方案 A），限制 `maxOutputTokens`，过 980 合规后写入 `RedisKeys.wecomWelcomeMemory(tenantId, unionid)`（TTL `259200s` = 72h）。
- **20s 回调消费与落库一致（P0-02 / P1-4B）**：
  - `executeWelcomeJob` 先查本地 `wecomIdentityRepository.findByContactExternalUserId(tx, tenantId, connectionId, contactExternalUserId)`（真实参数顺序，P1-R9/N1）；若未命中 `unionid`，且套餐 `allowDynamicMemoryWelcome === true` 且距 `expiresAt` 剩余 `> 5s`，在 **`800ms` 硬超时**内调 `gateway.getExternalContactDetail` 取 `unionid`；
  - 拿到 `unionid` 后执行 `withRedisTimeout(redis.getdel(key), 250, 'wecom.welcome_memory_getdel')`；任意未命中/超时/异常零等待降级回冻结的 0 积分模板；
  - **并发乱序一致性与行锁串行化（P1-R6 / P1-4B / P2-5B）**：`wecom_action_jobs` 无独立结果列，发送成功后复用加密 `snapshotCipher`；同时将 `wecom_messages.wecom_msg_id` 统一为确定性 **`welcome_receipt:${baseKey}`**（替代原 `welcome_receipt:${claimed.id}`），且 `executeWelcomeJob` 与 `executeIngestJob` 提交事务均先通过 **`wecomActionJobRepository.lockByIdempotencyKeyForUpdate(tx, tenantId, connectionId, 'WELCOME', 'welcome:' + baseKey)`**（四列精准命中唯一索引 `uq_wecom_action_jobs_conn_kind_idem`，P2-5B）执行 `SELECT ... FOR UPDATE` 串行化（消除 READ COMMITTED 并发丢更新竞态）：
    - `executeWelcomeJob` 持锁写回 `{ sentWelcomeText, welcomeSource }` 至 `snapshotCipher`（清 `welcomeCode`），若实发 `DYNAMIC_MEMORY` 则按 `wecom_msg_id = welcome_receipt:${baseKey}` 幂等更新已落库的 `wecom_messages.content_text` 与 `wecom_sessions.last_message_preview`；
    - `executeIngestJob` 持锁读取同 `baseKey` WELCOME 快照的 `sentWelcomeText` 落库（未发送则落模板正文），并重置 `isDeletedByCustomer = false`。

#### 2.3.5 私域盲区与 `LOST` 抗拒点聚类及一键反哺（`WecomFeedbackService`，FR-07 / FR-08 / P0-06 / P1-07）

- **文件**：`packages/core-domains/src/wecom/services/wecom-feedback.service.ts`（新增）
- **聚类输入**：只读拉取近 7/30 天 930 `wecom_sessions` 转人工脱敏提问 + 944 `LeadNurtureQueryPort.listLostObjectionsForFeedback` 的 `LOST` 抗拒原因；入 LLM 前强制正则脱敏手机号/身份证/企微 Secret（NFR-04）；手动刷新走 `RedisKeys.wecomFeedbackRefreshCooldown(tenantId)` 30 分钟冷却。
- **一键反哺（幂等防重 + 严格跨域 Port）**：
  - 按 `(insightId, target)` 检查 `appliedTargetsJson` 与 `idempotencyKey`，重复提交直接返回既有引用与深链；
  - `KB_QA`：过 980 合规（`BLOCK` 抛 `AppError.complianceBlocked`）→ 经 **`WecomKbFeedbackPort.submitQaBatch(ctx, { storeId?, items, sourceChannel: 'wecom_feedback' })`**（装配层桥接 976 `KbManagementService.submitQaBatch(ctx, kbId, body)`，由装配层解析 `kbId`：店长仅选本店 `STORE_SCOPED` 库，老板优先门店库否则默认 `TENANT_GLOBAL`；无可用库抛 `KB_NOT_FOUND`，原洞察保持 `PENDING`，P1-R8；测试验证按异步 `kb.ingest-document` 消费完成后断言，P2-4F）直接生效；
  - `GEO_FAQ_DRAFT`：调 934 `GeoAnchorService.appendFaqDraft`（多店老板对 `storeId = null` 洞察反哺时弹窗必选目标门店并默认预选主门店，后端缺省兜底主门店，P2-4F；强校验目标门店存在活跃名片页否则抛 `GEO_ANCHOR_NOT_FOUND`、校验门店未 `FROZEN` 与门店归属、同步更新 `complianceState` 与乐观锁 `snapshotVersion + 1`，仅写草稿不自动发布线上页）；
  - `VIRAL_TOPIC_DRAFT`：调 931 `ViralRadarService.createObjectionTopicDraft` 写入破抗拒选题草稿池（同上，多店 `storeId = null` 洞察由弹窗预选主门店/后端兜底主门店，P2-4F）。

#### 2.3.6 四档商业化权益、绝对 0 透支结算与降级/撤权联锁（FR-11 / FR-12 / P0-01 / P1-01）

- **绝对 0 透支结算（P0-01 方案 A）**：修改 `packages/core-domains/src/credit/credit-commit.service.ts`，当 `input.capOverdraftAtLimit === true && !hold.allowOverdraft && plan.overdraftDelta > 0` 时，置 `platformAbsorbedPoints = plan.overdraftDelta`、`finalOverdraftDelta = 0`（保持 `ledger.deltaPoints = -(bucketDeductedSum + finalOverdraftDelta)` 会计恒等式守恒）。928 全部 4 类 AI 生成调用 `estimateAndHold`（`FLAT_UNIT`）传 `allowOverdraft: false`，统一经 `settleAggregatedCommit` 传 `capOverdraftAtLimit: true` 结算（`settleCommit` 不透传该参数，禁用，P0-R1）。
- **946 自动巡检集成（P1-01 / P1-R2 / P1-4D / P2-4D）**：`proactive-routine.ts` 在既有 `ROUTINE_TYPES` 追加 `WECOM_WAKEUP_SCAN` / `WECOM_MOMENTS_SCHEDULE` / `WECOM_FEEDBACK_CLUSTER`（`proactive-routine-labels.ts` 同步补齐中文标签，P2-4B），归入 `getRoutineKindByType → 'SCHEDULED'`；因 `ProactiveCreditQueryPort.getAccountSummary` 不返回冻结态 `status`，`proactive-routine.executor.ts` 与 `proactive-routine.service.ts#resumeRoutine`（P2-4D）均对这 3 类**跳过 50 点门槛与通用余额预检**，改由装配层注入的 `wecomNurtureRoutineTrigger` 内部复用 `checkWecomNurtureCreditPrecheck`（`status === 'ACTIVE' && spendable >= estimatedPoints && >= 0`），不通过回传 `{ skippedCredit: true }`，executor 记为跳过而非失败。单店 `store_manager` 在 `PUT /scrm/nurture/automation` 开启巡检时，以 `scope: 'STORE', storeId: activeStoreId` 创建 Routine（`tenant_owner` 为 `scope: 'TENANT'`），避免首次调度因 `verifyOwnerAndScopeInTx` 触发 `PERMISSION_REVOKED` 自动暂停（P1-4D）。
- **`WecomModelPort` 扩展（P1-R7 / P1-4H）**：`wecom/ports.ts` 新增 `draftWakeupGroups` / `draftMomentsPosts` / `clusterFeedbackInsights` / `draftWelcomeMemory` 4 方法，计费上下文统一使用既有 **`WecomAggregatedBillingRef`**（`{ mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`）并带 `maxOutputTokens`；`apps/api` 与 `apps/job-worker`（`worker-app.ts` 现有适配器需补透传 `maxOutputTokens` 至 `modelRuntime.client.chat.invoke`）各补装配实现。
- **降级与撤权联锁（P0-03 / P1-01）**：
  - `ProactiveRoutineService` 新增系统级方法 `pauseRoutinesByTypesForSystem(tx, tenantId, routineTypes, reason)`（无需人态权限上下文）；
  - `onTenantLifecycleChanged` 触发 `wecom.entitlement_reconcile`：降级导致自动巡检/周排期权限变为 `false` 时，调用 `pauseRoutinesByTypesForSystem` 暂停 946 Routine + 关 `wecom_connections` 开关 + 发 `AUTO_PAUSED` 播报（`COPY-211`）；
  - 解绑/撤权/门店冻结在短 PG 事务内直接置 `DISCONNECTED` + 清凭证 + 取消活跃同步 + 暂停 946 Routine，不等待任何长任务锁。

#### 2.3.7 前端 `/scrm` 四 Tab、`/crm` 时间轴与总管家 A2UI（FR-09 / FR-10 / UI-01 / P1-02 / P1-08）

- **UI 规范与双门禁核查**：严格对照 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) 与公用真源 [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) 及原型 [spec/prototype/index.html](../spec/prototype/index.html)：
  - 全部交互控件均复用 `@lingshu/ui`，**严禁原生 `<button>/<input>/<select>/<textarea>`、严禁 `Drawer`、严禁颜色/圆角/阴影类（门禁 U4）**；
  - 列表/弹窗以可读业务名称为主行，不裸露内部 ID；单店折叠门店筛选器与跨店排行；
  - **角色权限细节（P1-02）**：`store_operator` 置灰审批下发按钮并提示；`store_operator` 在反哺视图中按 `kb.manage` 精准置灰「沉淀至知识库」按钮；多店 `store_manager` 隐藏/置灰租户级自动化开关（仅 `tenant_owner` 或单店 `store_manager` 可改）；
  - **审批弹窗本地上传直入 932（P1-08）**：`ScrmWakeupApprovalModal` 与 `ScrmMomentsModal` 在用户具备 `asset.manage` 权限时展示复用 `@lingshu/ui` `FileUploader` 的「本地上传实拍图」入口，直调 932 上传接口入库；新上传图片处于「合规体检中」时前端展示状态标签并禁用提交下发，体检 `PASS` 后自动解锁；
  - **工作台复用弹窗与 `TRIAL` 纯前端沙箱（P2-03）**：`WorkbenchPage.tsx` 的 3 个 `modalKind` 直接复用 `ScrmWakeupDetailModal` / `ScrmMomentsModal` / `ScrmFeedbackApplyModal`；`TRIAL` 租户由 `ScrmTrialSandbox.tsx` 纯前端静态呈现「养熟与复盘效果预览」。
- **文件组织**：
  - `packages/ui/src/ai/wecom-cards.tsx`：新增 `WecomWakeupConfirmCard`、`WecomMomentsConfirmCard`、`WecomFeedbackDigestCard`，登记至 `a2ui-business-cards.tsx` 与 `apps/web-admin/src/gallery/registry.ts`（U5）。
  - `apps/web-merchant/src/pages/scrm/`：修改 `ScrmPage.tsx`（3 Tab → 4 Tab + `?tab=nurture&view=` 深链）、`ScrmSettingsTab.tsx`（存量同步卡片）、`ScrmTrialSandbox.tsx`、`scrm.api.ts`；新增 `ScrmNurtureTab.tsx`、`ScrmWakeupView.tsx`、`ScrmWakeupApprovalModal.tsx`、`ScrmWakeupDetailModal.tsx`、`ScrmMomentsView.tsx`、`ScrmMomentsModal.tsx`、`ScrmFeedbackView.tsx`、`ScrmFeedbackApplyModal.tsx`、`ScrmContactSyncModal.tsx`（单文件均 ≤ 300 行）。
  - `apps/web-merchant/src/pages/WorkbenchPage.tsx` & `workbench/useWorkbenchController.ts`：补齐 3 个 `modalKind` 与 1 个 `DIRECT_API` handler（`wecom.feedback.ignore`）接线（P1-4E/P1-4F）。
  - `apps/web-merchant/src/pages/crm/LeadDetailModal.tsx`：时间轴增加 `WECOM_WAKEUP_SENT` / `WECOM_WAKEUP_REPLIED` 只读条目渲染与 `/scrm?tab=nurture&view=wakeup` 深链。

---

### 2.4 供评审的代码设计（for review check）

详尽的代码骨架、真实源码对齐签名、核心不变量分支与重点 Review 问题已同步更新至同目录附录：**[CODE_DESIGN.md](CODE_DESIGN.md)**。

主文评审重点索引：
1. **数据模型、Branded ID、部分频控索引与 `RedisKeys` 注册**：[CODE_DESIGN.md §1](CODE_DESIGN.md#1-数据模型branded-id-与-rediskeys-骨架)
2. **余额 ≥ 0 且 `ACTIVE` 最前置预检 + 方案 A 绝对 0 透支结算**：[CODE_DESIGN.md §2](CODE_DESIGN.md#2-余额--0-最前置预检与方案-a-绝对-0-透支硬隔离)
3. **沉默唤醒互斥分桶、短锁占配额、撤权优先与回执暂存箱补偿**：[CODE_DESIGN.md §3](CODE_DESIGN.md#3-沉默唤醒互斥分桶短锁占配额撤权优先与回执补偿)
4. **朋友圈按员工实际下发日（东八区）日限 3 条与 932 批量媒体复核**：[CODE_DESIGN.md §4](CODE_DESIGN.md#4-朋友圈按员工实际下发日限-3-条与实时媒体复核)
5. **20 秒欢迎语窗 800ms 冷查 `unionid` + `getdel` 零阻塞降级与落库一致**：[CODE_DESIGN.md §5](CODE_DESIGN.md#5-20-秒欢迎语窗冷查-unionid零阻塞降级与落库一致)
6. **存量外部联系人逐页自续投、944 批量入池与僵尸恢复**：[CODE_DESIGN.md §6](CODE_DESIGN.md#6-存量外部联系人逐页自续投与批量入池)
7. **私域盲区一键反哺幂等分发（`WecomKbFeedbackPort` / 934 / 931）**：[CODE_DESIGN.md §7](CODE_DESIGN.md#7-私域盲区一键反哺幂等分发)
8. **3 张新 A2UI 业务卡 `.strict()` Props Zod Schema、五类动作与宿主接线**：[CODE_DESIGN.md §8](CODE_DESIGN.md#8-a2ui-业务卡契约props-schema-与宿主接线)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：高并发审批下发突破月度配额或穿透已撤权连接** | `LITE` 发出第 5 次唤醒，或企微解绑瞬间仍外发客户群发（INV-05） | 解绑最高优先短事务直接置 `DISCONNECTED`；审批短锁 + `wecom_connections` `FOR UPDATE` 串行占配额；外调每批前复核 PG 连接/门店/员工有效态 | 真机 PG+Redis 并发审批与解绑竞态集成测试（AC-07/AC-08） |
| **R-02：企微官方受理成功但本地写库失败导致重复推群发** | 员工手机收到 2 条重复企业群发，触发客诉（规则 09） | 确定性 `claimId` 写 `RedisKeys.externalOperationReceipt`（TTL 24h）；`wecom.nurture_receipt_poll` 扫描滞留 >2m 幂等回补，>5m 无回执转 `UNKNOWN` 登记 952 `recovery_cases`，绝不重发或退配额 | 注入写库故障的真机补偿闭环集成测试 |
| **R-03：新加好友本地无 `unionid` 或 Redis 抖动拖慢 20 秒窗** | 记忆欢迎语命中率为 0% 或超过 20s 导致新客收不到欢迎语（INV-04） | 本地未命中且剩余 >5s 时 800ms 硬超时冷查 `getExternalContactDetail`；`withRedisTimeout(getdel, 250, op)` 原子消费；任意超时零等待降级回冻结模板并回写实发正文 | 真机 PG+Redis 集成测试模拟冷查命中/超时/未就绪/落库一致（AC-05） |
| **R-04：实耗超预估导致 `commitHold` 记入透支负债** | 0 余额或低余额租户在 928 产生额外欠费（INV-03） | 预检校验 `status === 'ACTIVE'` 且余额 ≥ 动态预冻基线；`maxOutputTokens` 封顶；方案 A 扩展 `commitHold` 在 `!allowOverdraft && capOverdraftAtLimit` 时由平台吸收尾差（`finalOverdraftDelta = 0`） | 余额 5 点实耗 18 点 & 冻结账户预检真机集成测试（AC-02/AC-05） |
| **R-05：跨月 3 天冷却窗漏判、跨日审批或 932 素材变 `BLOCKED`** | 月初重复打扰客户、员工超日限 3 条或外发违规图（INV-02） | 东八区口径 + 部分频控索引按 `touched_at` 查询；审批锁内二次频控过滤；朋友圈按实际下发日 `dispatched_date_key` 校验；下发前调 `resolveAssetsForWecomDispatch` 复核 `PASS` | 跨月冷却（3/30→4/1）、跨日审批与素材变 `BLOCKED` 集成测试（AC-03/AC-04） |
| **R-06：存量同步 5,000 人 N+1 超时或崩溃滞留僵尸 `RUNNING`** | 同步超时、重复线索或永久锁死连接（NFR-02） | 944 `ingestLeadsBatch` 单页批量入池 + 每次 Job 1~2 页自续投；维护轮询自动恢复超 5m 僵尸 `RUNNING`；游标更新带乐观状态条件防覆写 `CANCELLED` | 跨 3 页跨成员批次分页 + SQL 次数断言 + 崩溃恢复集成测试（AC-01） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 配套上线顺序 |
|---|---|---|---|
| **930 已有企微表与历史数据** | 完全兼容。`wecom_connections`、`wecom_contact_identities`、`wecom_sessions` 新增列均带安全默认值或可空；6 张新表独立建表启用 FORCE RLS。 | 无 breaking change | 先执行 DB 迁移 `0061`，再滚动发布 `job-worker` / `agent-worker` / `api` / `web-merchant` |
| **995 积分结算 `commitHold`（方案 A）** | 完全向后兼容。仅在调用方显式传 `capOverdraftAtLimit: true` 且 `hold.allowOverdraft === false` 时启用平台吸收尾差，既有 `allowOverdraft: true` 或未传 `capOverdraftAtLimit` 路径行为不变。 | 无 | 随 `core-domains` 同版本发布 |
| **930 20 秒欢迎语队列（`wecom_welcome`）** | 完全兼容。`WelcomeJobSnapshot` 保持原结构，仅在消费端增加记忆缓存探查与实发文本持久化，未命中退回原逻辑。 | 无 | `job-worker` 发布后即对 `PRO/ENTERPRISE` 生效 |
| **`/scrm` 路由与书签** | 完全兼容。原 `?tab=hosting\|codes\|settings` 保持原行为，新增 `?tab=nurture&view=wakeup\|moments\|feedback`。 | 无 | 随 `web-merchant` 发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T-01：共享契约、错误码、权益与计费种子** | `shared`, `billing` (D-03, INV-03, INV-06, P0-06, P1-01, P1-07, P2-01, P1-4I, P2-4B) | 修改：`packages/shared/src/ids.ts`, `errors.ts`（+2 错误码 + `PORTAL_FORBIDDEN_KEEP_CODES`）, `tenant.ts`（+`RedisKeys`）, `kb.ts`（+`'wecom_feedback'`）, `lead.ts`（+2 活动类型）, `wecom.ts`, `wecom-api.ts`, `jobs.ts`（同步更新 `ASYNC_WORKLOAD_JOB_NAMES`/`ASYNC_WORKLOAD_JOB_NAME_VALUES`/`REQUIRED_QUEUE_JOB_HANDLERS`/`MAINTENANCE_JOB_NAMES`/`MAINTENANCE_JOB_NAME_VALUES`/`MAINTENANCE_JOB_DEFINITIONS`）, `proactive-routine.ts`（+3 类型归 `SCHEDULED`）, `proactive-routine-labels.ts`（+3 中文标签）, `a2ui-catalog.ts`, `a2ui-actions.ts`（`A2UI_DIRECT_API_KEYS` 仅增 `wecom.feedback.ignore`）；`packages/billing/src/domain/plans.ts`, `catalog-seed-data.ts`（复用 `asset.understand` 父单结构） | 无 | 新增枚举/DTO/错误码/3 张 A2UI `.strict()` Schema/4 项 `MeterKey`/9 项 `wecom` 权益字段；单测通过 |
| **T-02：DB Schema、迁移与仓储** | `db` (D-01, INV-02, INV-05, P1-03, P1-04, P1-08, P1-4A, P1-4J, P1-5A, P1-5B, P2-4E, P2-5B) | 新增：`packages/db/src/schema/wecom-nurture.ts`, `packages/db/migrations/0061_wecom_nurture_and_feedback.sql`（含更新 `proactive_routines.routine_type` 列注释）, `packages/db/src/repositories/wecom-nurture.repository.ts`（含 `upsertSyncedContactsBatch` 批量排序查重写入，单页 SQL ≤ 15 次；朋友圈列表 `.select(...)` 排除 `staff_results_json`；`cancelPendingDraftsByApprovalIdsInTx` 批量作废草稿）；修改：`packages/db/src/schema/wecom.ts`（含 `wecom_sessions.contact_way_pushed_at`）, `packages/db/src/repositories/wecom-action-job.repository.ts`（新增四列 `lockByIdempotencyKeyForUpdate` 命中唯一索引，P2-5B）, `packages/db/src/repositories/hitl-approval.repo.ts`（`replacePendingAndCreate` 增返 `cancelledApprovalIds`；新增 `cancelPendingByTurnIdReturningIds` 兼容保留原 `cancelPendingByTurnId`，P1-5A/P1-5B）, `schema/index.ts`, `repositories/index.ts` | T-01 | 6 张新表 + 7 个增量列 + 中文 COMMENT + FORCE RLS + 部分频控索引/朋友圈部分下发日索引/跨租户回采索引；迁移可重复验证 |
| **T-03：上下游窄端口与方案 A 结算扩展** | `core-domains` (INV-01, INV-03, P0-01, P0-05, P0-5A, P1-01, P1-07, P1-4C, P1-4H, P1-4J, P2-4D, P2-5A) | 新增：`packages/core-domains/src/lead/lead-nurture-query.port.ts`；修改：`credit/credit-commit.service.ts`（方案 A 绝对 0 透支）, `lead/ports.ts` & `lead-ingest.service.ts`（`ingestLeadsBatch` 禁逐条循环、`autoHandoff: false`、23505 降级单条重试 + `appendNurtureActivitiesBatch`）, `assets/distribution.ts`（`resolveAssetsForWecomDispatch` 返回 `{ assetId, providerCode, storageKey, mimeType, fileSize }[]` 且过滤 `storage_files.status = 'CONFIRMED' AND deleted_at IS NULL`）, `geo/services/geo-anchor.service.ts`（`appendFaqDraft` 含无页/冻结/乐观锁）, `viral/services/viral-radar.service.ts`（`createObjectionTopicDraft`, `listTopConvertingHooks`）, `agent-ops/proactive-routine.service.ts`（`pauseRoutinesByTypesForSystem` + `resumeRoutine` 对 3 类企微 Routine 豁免 50 点门槛）, `wecom/ports.ts`（+`WecomKbFeedbackPort` 含 `storeId?`、+`WecomModelPort` 4 个 928 方法统一使用 `WecomAggregatedBillingRef`、+`WecomHitlSyncPort` 隔离 HITL 双向同步、+`WecomAssetSearchPort.downloadAssetBuffer(storageKey, providerCode?)` 透传存储厂商，P0-5A/P2-5A）；`packages/db/src/repositories/recovery-audit.repository.ts`（`isAnomalyStillPresent` 新增 `WECOM_WAKEUP_DISPATCH_UNKNOWN` 与 `WECOM_MOMENTS_DISPATCH_UNKNOWN` 双分支） | T-01, T-02 | 跨域全部经公开 Port/Service，无直查物理表；方案 A 结算与各端口单测通过 |
| **T-04：企微网关 Prod/Mock 8 接口扩展** | `core-domains/wecom` (INV-02, P0-02) | 修改：`packages/core-domains/src/wecom/ports.ts`, `adapters/wecom-prod.gateway.ts`（支持 `AbortSignal` 800ms 冷查与 8s 默认超时）, `adapters/wecom-mock.gateway.ts` | T-01 | 8 个官方合规 API 双适配器实现（含分页/频控/部分拒发/冷查超时模拟）；单测通过 |
| **T-05：928 核心域服务实现（5 服务 + 930 增量）** | `core-domains/wecom` (D-02~D-07, P0-5A, P1-4B, P1-4G, P2-5A, P2-5B) | 新增：`wecom-credit-precheck.helper.ts`, `wecom-contact-sync.service.ts`, `wecom-wakeup.service.ts`（固定锁序 `hitl:decide` → `wecom:conn-write` / `hitl_approvals` → `wecom_connections` → 草稿表，强校验 `transitionFromPending` 非空 + `WecomHitlSyncPort`）, `wecom-moments.service.ts`（同上）, `wecom-welcome-memory.service.ts`, `wecom-feedback.service.ts`；修改：`wecom-welcome.service.ts`（800ms 冷查 + `welcome_receipt:${baseKey}` 统一键 + 四列 `lockByIdempotencyKeyForUpdate` 串行化 + 重置 `isDeletedByCustomer`）, `wecom-session-host.service.ts`（推码时间戳幂等键）, `wecom-tag-enrich.service.ts`, `wecom-connection.service.ts`（解绑优先短事务）, `index.ts` | T-02, T-03, T-04 | 覆盖 FR-01~FR-08/FR-11~FR-12；本地真机 PG 16 + Redis 7 集成测试覆盖 AC-01~AC-08 全正反例（含方案 A 0 透支、跨月冷却、暂存箱补偿、解绑竞态、冷查与行锁一致欢迎语）且测试数据零残留 |
| **T-06：API 路由、HITL 双向同步、Job Worker 与 946 巡检/降级联锁** | `api`, `job-worker`, `agent-ops` (P0-5A, P1-5B, P0-04, P1-01, P1-02, P1-04, P1-05, P1-4D, P1-4E, P1-4J) | 新增：`apps/api/src/modules/wecom/wecom-nurture.routes.ts`（含 `GET /scrm/feedback/insights/:id`、`PUT /scrm/nurture/automation` 单店 `store_manager` `scope: 'STORE'`）；修改：`apps/api/src/modules/wecom/index.ts`（补全全量 928 服务与端口装配：`WecomModelPort`、`WecomKbFeedbackPort`、`WecomAssetSearchPort`、`LeadNurtureQueryPort`、`GeoAnchorService`、`ViralRadarService`、`ProactiveRoutineService`、基于 `hitlApprovalRepository`/`agentSignalRepository`/`agentThreadRepository`/`agentEventRepository`/`AgentCoordinator` 的 **`WecomHitlSyncPort`**）, `apps/api/src/modules/agent/agent-hitl.service.ts`（① 驳回/惰性过期同事务置关联 928 草稿 `CANCELLED`；② 对 `sys_wecom_prepare_wakeup`/`moments` 显式拒绝 `APPROVED_WITH_EDITS` 返回 422 `HITL_EDIT_NOT_SUPPORTED`，P1-5B）, `apps/api/src/modules/agent/agent-turn-control.service.ts`（调用 `cancelPendingByTurnIdReturningIds` 同事务置关联 928 草稿 `CANCELLED`，P1-5B）, `apps/api` 与 `apps/job-worker` 双端 `createProactiveRoutineExecutor`（注入 `wecomNurtureRoutineTrigger`）, `apps/job-worker/src/handlers/wecom.handlers.ts`（平台只读枚举回采、24h 暂存箱恢复、僵尸同步恢复、03:30 错峰入队）及 `agent-wait-deadline-sweep.handler.ts`（超时批量过期同事务置草稿 `CANCELLED`）, `apps/job-worker/src/worker-app.ts`（补 `WecomModelPort` 装配与 `maxOutputTokens` 透传、`downloadAssetBuffer(storageKey, providerCode)` 按 `storageRegistry.get(providerCode)` 读媒体并清理 `::` 隐患）, `packages/core-domains/src/agent-ops/proactive-routine.executor.ts`（3 类企微 RoutineType 跳过 50 点门槛，由 `wecomNurtureRoutineTrigger` 复用 `checkWecomNurtureCreditPrecheck`） | T-05 | 20 个 `/api/v1/merchant/scrm/*` 路由权限完备（含 `assertWecomTenantConfigPermission({ role, activeStoreCount })`）；双入口审批并发无死锁与 Turn 收口、全路径作废联动、定时回采/恢复/错峰/降级暂停真机集成通过 |
| **T-07A：3 张 A2UI 业务卡与画廊登记（可与 T-05/T-06 并行，P2-02）** | `ui`, `web-admin` (INV-06) | 修改：`packages/ui/src/ai/wecom-cards.tsx`, `packages/ui/src/ai/a2ui-business-cards.tsx`, `apps/web-admin/src/gallery/registry.ts` | T-01 | 3 张 A2UI 卡严格遵循五类动作与审批终态收敛防复活；通过 U5/U7/U8 |
| **T-07B：总管家 `sys_wecom` 7 工具与 HITL 门禁挂点** | `agent-runtime`, `agent-worker` (P0-07, P0-5A, P1-5A, P1-5B, FR-09) | 修改：`packages/agent-runtime/src/core/system-pack-governance.ts`（新增 4 写工具治理定义，其中 `sys_wecom_prepare_wakeup`/`moments` 显式 `isHardRedline: true`）, `packages/agent-runtime/src/adapters/db-hitl-gate.ts`（`HitlCustomCardResult.cardKind` 增补 2 枚、`STORE_TARGETED_HITL_TOOLS` 增补 2 工具、`createDbHitlGateAdapter` 增补可选 `onApprovalCreatedInTx` 回调，P1-5A）, `apps/agent-worker/src/system-packs/sys-wecom.pack.ts`（新增 7 工具；`execute()` 命中 `decidedViaScrm: true` 或草稿非 `PENDING_APPROVAL` 时幂等短路，P0-5A）, `apps/agent-worker/src/worker.ts`（注入 `onApprovalCreatedInTx`：同事务回填 `created.id` 至草稿表并将 `cancelledApprovalIds` 关联草稿置 `CANCELLED`，P1-5A/P1-5B） | T-06, T-07A | 7 个新工具（含 `sys_wecom_nudge_unconfirmed_staff`；同步确认复用 `system_op_confirm`）；外发工具禁渐进降级；通过 AC-09 |
| **T-08：`/scrm` 四 Tab、工作台宿主接线与 `/crm` 时间轴** | `web-merchant` (UI-01, INV-06, P0-07, P1-08, P2-03, P1-4E, P1-4F, P2-4C, P2-4F) | 修改：`apps/web-merchant/src/pages/scrm/ScrmPage.tsx`（沿用实时 `overview.isTrialSandbox` 短路，仅 `!overview.isTrialSandbox` 挂载 `ScrmNurtureTab` 并请求 `/scrm/nurture/overview`）, `ScrmSettingsTab.tsx`, `ScrmTrialSandbox.tsx`, `scrm.api.ts`, `WorkbenchPage.tsx`（3 个 `modalKind` 复用 `/scrm` 弹窗，反哺弹窗支持按 ID 拉取详情及多店 `storeId = null` 洞察必选/预选主门店）, `workbench/useWorkbenchController.ts`（注册 1 个 `DIRECT_API` handler：`wecom.feedback.ignore`）, `crm/LeadDetailModal.tsx`；新增：`ScrmNurtureTab.tsx` 及 8 个子视图/弹窗（含 `FileUploader` 直入 932 与合规体检态控制） | T-06, T-07A | 对照 V4 真源与原型还原；零 `Drawer`、零原生控件；组件单测 + `pnpm check:constraints` 全绿 + `web-design-guidelines` 离线逐行审计 0 P0/P1（AC-10） |
| **T-09：业务测试计划缺口补齐与人工真机清单** | `mai-specs/928` (AC-11) | 建议在复评通过后由编排者调用 `my-create-test-plan` 产出 `test/TEST_PLAN.md`（纳入评审报告累计 **10 项**高风险缺口用例：跨月冷却、暂存箱补偿+952 `wwdisp_`/`wmom_` 关单、934 无名片页、跨 3 页同步防 N+1 与游标幂等、方案 A 真实端到端结算、932 `providerCode` 读取+`WELCOME`/`INGEST` 四列行锁串行一致、双入口审批并发零死锁与 Turn 立即退出 `WAITING` + `wait_deadline_sweep` 不覆写 `EXPIRED` + 同会话替换/取消 Turn 作废联动 + 拒 `APPROVED_WITH_EDITS`、单店 `store_manager` 946 自动巡检+冻结跳过、976 异步 `kb.ingest-document` 消费后断言、以及外网企微真机人工验收项 AC-11） | T-08 | 覆盖 10 项高风险边界、`afterAll` 测试数据零残留断言与真机验收 |
