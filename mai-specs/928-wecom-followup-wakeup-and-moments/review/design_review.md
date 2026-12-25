# Feature 928 技术方案设计评审报告（L4 独立评审 · 累计 6 轮）

> Feature：`928-wecom-followup-wakeup-and-moments` | 最新轮次：**第 6 轮 L4 完整独立复评（2026-12-25，代码基线 `main @ 601c191`）** | 风险分级：`L4`
> 最新评审结论：**有条件通过（0 P0 / 2 P1 / 3 P2）**（详见 [第八节](#八第-6-轮-l4-完整独立复评2026-12-25基线-main--601c191)；第 5 轮全部 5 项中 `P0-5A`/`P1-5B`/`P2-5A`/`P2-5B` 已闭环，仅需在编码 `T-07B` 前/中落实 2 项明确源码门禁条件 `P1-6A`/`P1-6B` 即可放行实施）
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[spec/PRD.md](../spec/PRD.md)

---

## 一、第 2 轮复评总体结论与 L4 元数据（历史留档，基线 `main @ a99c780`）

- **复评结论**：**需要修改**（**仅需局部定向契约与边界修订，无需推翻架构**；修订完成后快速复核即可进入编码）
- **核心依据**：
  - 首轮确认的 7 项 P0、8 项 P1 与 3 项 P2 中，核心架构骨架与高风险机制已绝大部分实质闭环（多租户 FORCE RLS、东八区跨月频控部分索引、朋友圈按实际下发日统计、解绑优先短事务 + 审批短锁 + `autoRenew`、24h 回执暂存箱、944 批量入池与活动写入、934 无名片页与乐观锁、`errors.ts` 403 白名单、权限收紧、P2-03 MVP 减法等）。
  - 但经本轮 3 位独立评审者对照真实源码 `main @ a99c780` 逐行反证、并由主审亲自复核源码行号后，仍检出 **2 项 P0 阻断性契约冲突**（运行期必报错或触发 A2UI 卡片降级，分别影响 `INV-03` 与 `INV-06`）及 **9 项 P1 真实源码签名与异常收口缺口**、**1 项 P2 建议**。按 L4 零 P0 纪律，须定点修订上述契约后再放行实施。

### 本轮 L4 独立评审者分工与主审裁决

| 维度 | 内容 |
|---|---|
| **风险分级与依据** | `L4` — 涉及四档套餐商业化配额、算力余额绝对 0 透支资金边界（方案 A）、企微官方批量外发与撤权并发锁、20s 实时回调窗口、批量外部联系人同步多租户隔离及 `/scrm` 双 UI 门禁。 |
| **独立评审者 1（业务契约、权限商业化与 UI/A2UI）** | `architecture-review`（`25872bc6-ef29-4938-9ad4-cf7d7df1599e`）— 结论：**需要修改**（1 P0 / 3 P1 / 1 P2） |
| **独立评审者 2（多租户隔离、并发控制、资金安全与异常恢复）** | `architecture-review`（`e99acbb2-e459-47e4-85a2-dd4ffdfd268c`）— 结论：**有条件通过**（0 P0 / 4 P1） |
| **独立评审者 3（架构复用、跨模块端口真实性、规模性能与测试可信度）** | `architecture-review`（`c5790fea-6f16-4b3c-a7d5-169c1253a9ec`）— 结论：**需要修改**（1 P0 / 5 P1 / 1 P2 + 2 新增测试缺口） |
| **主审源码复核与归并裁决** | 主审已亲自逐行核验 [a2ui-catalog.ts#L115-L150](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/a2ui-catalog.ts#L115-L150)、[wecom.ts#L145-L188](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom.ts#L145-L188)、[catalog-seed-data.ts#L328-L350](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/billing/src/domain/catalog-seed-data.ts#L328-L350)、[metering.service.ts#L205-L345](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/metering.service.ts#L205-L345)、[recovery-audit.repository.ts#L465-L484](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/recovery-audit.repository.ts#L465-L484) 与 [worker-app.ts#L1400-L1440](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1400-L1440)，确认全部 P0/P1 均属实；将评审者 2 的 `settleCommit` 漏传 `capOverdraftAtLimit` 与评审者 3 的 `FLAT_UNIT` vs `LLM_TOKEN` 模式冲突归并为 **`P0-R1`**（统一收口 `FLAT_UNIT` + `settleAggregatedCommit` 一次闭环），将评审者 2/3 关于 `WELCOME` 与 `INGEST` 并发乱序的发现归并为 **`P1-R6`**。 |

---

## 二、本轮新发现与残留问题（按优先级排序）

### P0 阻断性缺陷（2 项，必须修正后放行编码）

| 编号 | 关联不变量 | 问题摘要 | 核心证据（方案与源码） | 触发条件与影响 | 最小可执行修正 |
|---|---|---|---|---|---|
| **P0-R1** | `INV-03` 绝对 0 透支 | **`MeteringService` 计量模式与结算路径自相矛盾：`FLAT_UNIT` 种子 vs `LLM_TOKEN` 入参，且 `settleCommit` 不透传 `capOverdraftAtLimit`** | `TECH_DESIGN.md §2.2 / T-01` 选定复用 `asset.understand` 父单聚合结构（[catalog-seed-data.ts#L333-L342](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/billing/src/domain/catalog-seed-data.ts#L333-L342)，`mode: 'FLAT_UNIT'`）；`CODE_DESIGN.md §2` 却传 `estimatedUsage: { mode: 'LLM_TOKEN', ... }`；且 [metering.service.ts#L211-L227](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/metering.service.ts#L211-L227) 的 `settleCommit` 未透传 `capOverdraftAtLimit`，仅 [metering.service.ts#L318-L335](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/metering.service.ts#L318-L335) 的 `settleAggregatedCommit` 透传 | ① 运行期调用 `estimateAndHold` 时因 `rule.mode ('FLAT_UNIT') !== usage.mode ('LLM_TOKEN')` 直接报错，4 类 AI 生成 100% 不可用；② 若走 `settleCommit` 则方案 A 的 `capOverdraftAtLimit: true` 无法透传至 `commitHold`，击穿 `INV-03` | **【主审裁决】** 统一收口至 978 父单聚合路径：`CODE_DESIGN.md §2` 改为 `estimateAndHold(ctx, { meterKey, estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPoints }, idempotencyKey, allowOverdraft: false })`，子 LLM 调用传 `AGGREGATE_TO_PARENT`，结算统一调 `meteringService.settleAggregatedCommit(ctx, { holdId, actualPoints, costCnyMicros, capOverdraftAtLimit: true, breakdown })` |
| **P0-R2** | `INV-06` / `AC-09` | **`wecom_wakeup_confirm` / `wecom_moments_confirm` 的 `resolvedState` Schema 与 `a2ui-catalog.ts` HITL 收敛协议冲突** | `TECH_DESIGN.md §2.1.3 C` 将两张卡加入 `HITL_CONVERGEABLE_CARD_COMPONENTS`；`CODE_DESIGN.md §8`（L462, L478）却将 `resolvedState` 定义为字符串枚举 `z.enum(['PENDING','APPROVED','REJECTED','EXPIRED']).default('PENDING')`；源码 [a2ui-catalog.ts#L129-L143](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/a2ui-catalog.ts#L129-L143) 对非 `HITL_STRING_RESOLVED_STATE_CARDS` 卡片统一写入对象型 `HitlApprovalResolvedState`（同域 [wecom.ts#L151-L185](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom.ts#L151-L185) 均用 `HitlApprovalResolvedStateSchema.optional()` + `approvalId: z.string().startsWith('hitl_')`） | 商家点击审批或刷新工作台回放历史会话时，SSE reducer 写入对象型 `HitlApprovalResolvedState` 触发 `.strict()` Zod 校验失败，审批卡直接降级或终态无法收敛 | 将 `CODE_DESIGN.md §8` 两张审批卡的 `resolvedState` 改为 `HitlApprovalResolvedStateSchema.optional()`，`approvalId` 对齐 `z.string().startsWith('hitl_')`，并补齐可选 `cannotDecideReason` 与合规绿标 `complianceSummary` |

---

### P1 重要缺陷（9 项，须在修订方案中同步补齐）

| 编号 | 问题摘要 | 核心证据（方案与源码） | 最小可执行修正 |
|---|---|---|---|
| **P1-R1** | `WecomFeedbackDigestCardPropsSchema` 的 `kind` 枚举与 PRD 冲突 | `PRD.md §8.2 C`（L344）定稿 `'KF_BLIND_SPOT' \| 'LOST_OBJECTION'`；`CODE_DESIGN.md §8`（L486）写 `'UNANSWERED_BLIND_SPOT'`，运行期 `.strict()` 必降级 | `CODE_DESIGN.md §8` 直接引用共享 `WecomFeedbackKindSchema`（`'KF_BLIND_SPOT' \| 'LOST_OBJECTION'`） |
| **P1-R2** | 946 企微巡检缺正式 `RoutineType` 枚举名，且 `ProactiveCreditQueryPort` 不返回冻结态 `status` | [proactive-routine.service.ts#L53-L58](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L53-L58) `getAccountSummary` 无 `status` 字段；`TECH_DESIGN.md §2.2 / §2.3.6` 未定义 3 个新 `RoutineType` 枚举名与 trigger 回调端口 | 明确 3 个 `RoutineType` 枚举名（`WECOM_WAKEUP_SCAN` / `WECOM_MOMENTS_SCHEDULE` / `WECOM_FEEDBACK_CLUSTER`）；`executor` 对这 3 类跳过 50 点门槛，由 `wecomNurtureRoutineTrigger` 内部复用 `checkWecomNurtureCreditPrecheck` 回传 `{ skippedCredit: true }` |
| **P1-R3** | 朋友圈审批接口缺少「驳回取消」契约；`TRIAL` 态需避免自动请求 `/scrm/nurture/overview` | `TECH_DESIGN.md §2.1.3 A` 未说明朋友圈驳回请求体；[ScrmPage.tsx#L120](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmPage.tsx#L120) 通过 `overview.isTrialSandbox` 进沙箱，若仍请求 `/scrm/nurture/overview` 会产生多余 403 toast | 明确唤醒与朋友圈审批接口均接受 `{ decision: 'APPROVED' \| 'REJECTED', reason?, idempotencyKey }`；明确 `TRIAL` 租户由 `ScrmPage` 顶层直接进 `ScrmTrialSandbox` 不发 `/scrm/nurture/overview` |
| **P1-R4** | 952 `recovery_cases` 缺 `isAnomalyStillPresent` 核验分支导致工单永不关闭；滞留恢复混入 `last_synced_at ASC` 分页会被饿死 | [recovery-audit.repository.ts#L481-L483](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/recovery-audit.repository.ts#L481-L483) 未知 `kind` 恒返 `true`；`PENDING`/`DISPATCHING` 记录 `last_synced_at IS NULL` 在 `ASC` 下为 `NULLS LAST`，活跃记录 >200 时被饿死 | `T-03/T-06` 登记 `WECOM_NURTURE_DISPATCH_UNKNOWN` 核验分支；滞留恢复子步骤独立按 `WHERE status IN ('PENDING','DISPATCHING') AND updated_at < now() - interval '2 minutes'` 查询 |
| **P1-R5** | Step 2 外调崩溃/失锁后 `campaign.status` 永久卡 `DISPATCHING`；撤权 `break` 仅标记当前 `batch` 漏标后续批次 | `CODE_DESIGN.md §3`（L189-238）`if (!activeState.connectionActive)` 仅标记当前 `batch` 后 `break`，剩余批次滞留 `PENDING` 5 分钟后误报 952 工单；外调崩溃无主单收敛逻辑 | 撤权时将从当前 `batch` 起的**全部剩余未执行 `dispatches` 与 `recipients`** 置 `FAILED`；滞留恢复每次更新 `dispatch` 终态后自动聚合收敛 `campaign` 主单终态 |
| **P1-R6** | `WELCOME`（800ms 冷查）与 `INGEST` 并发乱序写 `wecom_messages` 仍可能正文不一致；`wecom_action_jobs` 缺落盘列说明 | [wecom-welcome.service.ts#L112-L150](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-welcome.service.ts#L112-L150) 双队列并行，[wecom.ts#L313-L348](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/schema/wecom.ts#L313-L348) `wecom_action_jobs` 无独立结果列 | 明确 `executeWelcomeJob` 将 `{ sentWelcomeText, welcomeSource }` 写回 `snapshotCipher`（清 `welcomeCode`）；实发 `DYNAMIC_MEMORY` 时同事务按 `wecom_msg_id` 双向幂等更新已落库的 `wecom_messages.content_text` 与 `wecom_sessions.last_message_preview` |
| **P1-R7** | 缺失 `WecomModelPort` 928 新增 4 类 LLM 方法定义与装配层实现任务 | [ports.ts#L207-L263](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/ports.ts#L207-L263) 仅有 930 的 4 个方法，[worker-app.ts#L1430-L1545](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1430-L1545) 未透传 `maxOutputTokens` | `T-03/T-05` 明确扩展 `WecomModelPort` 新增 4 方法（带 `billingContext` 与 `maxOutputTokens`），`T-06` 增补 `apps/api` 与 `apps/job-worker` 装配层实现 |
| **P1-R8** | `WecomKbFeedbackPort.submitQaBatch` 缺少目标 `kbId` / 门店库解析规则与空库兜底 | [kb-management.service.ts#L653-L678](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L653-L678) 签名为 `submitQaBatch(ctx, kbId, body)` 且 `store_manager` 禁写 `TENANT_GLOBAL` | `WecomKbFeedbackPort.submitQaBatch` 入参增补 `storeId?: StoreId`；明确装配层选库规则（店长仅选本店 `STORE_SCOPED`，老板优先门店库否则默认 `TENANT_GLOBAL`；无可用库抛 `KB_NOT_FOUND` 原洞察保持 `PENDING`） |
| **P1-R9** | 3 处源码级签名与 `::` 存储键暗坑 | ① [worker-app.ts#L1414-L1425](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1414-L1425) 中 `storageKey` 含 `::` 会回落 `fileQueryPort` 必 404；② [wecom-identity.repository.ts#L80-L96](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/wecom-identity.repository.ts#L80-L96) 需第 3 参 `connectionId`；③ [jobs.ts#L630-L635](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L630-L635) `jobQueue.enqueue` 需 `(queueName, jobName, envelope)` | ① 明确 `resolveAssetsForWecomDispatch` 在 932 内部查 `storage_files.object_key` 返回纯 COS 对象键（严禁含 `::`）；② `CODE_DESIGN.md §5` 补第 3 参 `input.connectionId`；③ `CODE_DESIGN.md §6` 补 `JOB_QUEUES.ASYNC_WORKLOAD` 与完整 `JobEnvelope` |

---

### P2 建议（1 项）

| 编号 | 建议内容 | 收益 |
|---|---|---|
| **P2-R1** | ① `PUT /scrm/nurture/automation` 直接复用 `@lingshu/shared` 既有 `assertWecomTenantConfigPermission`；② `errors.ts` 中 `PLAN_QUOTA_EXCEEDED`/`WECOM_PLAN_REQUIRED`/`GEO_ANCHOR_NOT_FOUND` 已在 `ErrorCode` 中，`T-01` 仅需增补 `WECOM_CONNECTION_INACTIVE`、`WECOM_MOMENTS_DAILY_LIMIT_EXCEEDED` 与白名单；③ 为 3 张新 A2UI 卡补齐 `allowedActionKinds` 声明 | 保持与 930 100% 同构，减少重复定义 |

---

## 三、首轮评审发现复核闭环表（保留历史追溯）

| 首轮编号 | 首轮摘要 | 复评状态 | 复核依据 |
|---|---|---|---|
| **P0-01** | `commitHold` 实耗超预估记入透支 | **部分闭环** | 方案 A 修改 `credit-commit.service.ts` 会计恒等式成立；但 `CODE_DESIGN.md §2` 传 `LLM_TOKEN` 且 `settleCommit` 不透传 `capOverdraftAtLimit`（见 **`P0-R1`**） |
| **P0-02** | 20s 欢迎语窗新客无 `unionid` 命中率为 0% | **部分闭环** | 800ms 冷查 + `getdel` 已补齐；补齐 `WELCOME`/`INGEST` 并发乱序双向回写与 `snapshotCipher` 说明（见 **`P1-R6`**）及 `connectionId` 参数（见 **`P1-R9`**） |
| **P0-03** | Redis 锁缺 `autoRenew`、撤权未联锁 | **部分闭环** | 解绑优先短事务 + 审批短锁 + `autoRenew` + 每批查库已闭环；补齐撤权标记全部剩余批次与主单滞留收敛（见 **`P1-R5`**） |
| **P0-04** | 回执暂存箱缺失补偿消费者 | **部分闭环** | 24h 暂存箱 + 轮询补偿已补齐；补齐 952 `isAnomalyStillPresent` 核验分支与防 `NULLS LAST` 饿死独立查询（见 **`P1-R4`**） |
| **P0-05** | 5,000 人同步 N+1 与 932 素材读取冲突 | **部分闭环** | 944 `ingestLeadsBatch` + 逐页自续投已闭环；932 `resolveAssetsForWecomDispatch` 须明确查 `storage_files.object_key` 返回纯 COS 键避开 `::` 暗坑（见 **`P1-R9`**） |
| **P0-06** | 403 白名单与跨包/库签名漂移 | **部分闭环** | `PORTAL_FORBIDDEN_KEEP_CODES`、`AppError`、`withLock`、`withRedisTimeout`、`WecomComplianceGuardPort`、`'wecom_feedback'` 已闭环；残留 `estimateAndHold`（**`P0-R1`**）、`findByContactExternalUserId` / `jobQueue.enqueue`（**`P1-R9`**）与 `WecomModelPort` / `WecomKbFeedbackPort`（**`P1-R7/R8`**） |
| **P0-07** | 工作台 3 卡缺宿主接线与轻催工具 | **部分闭环** | 宿主 3 `modalKind` + 4 `DIRECT_API` handler + 轻催工具已闭环；新补 Schema 存在 `resolvedState` 冲突（**`P0-R2`**）与 `kind` 枚举冲突（**`P1-R1`**） |
| **P1-01** | 946 新巡检分类与无感暂停 | **部分闭环** | `SCHEDULED` 分类与 `pauseRoutinesByTypesForSystem` 已闭环；补齐枚举名与 trigger 内部复用 `checkWecomNurtureCreditPrecheck`（见 **`P1-R2`**） |
| **P1-02** | 自动化开关越权与路由前缀 | **已闭环** | 路由统一 `/api/v1/merchant/scrm/*`，开关收紧至 `canManageTenantConfig`，`kb.manage` 前端置灰明确 |
| **P1-03** | 东八区跨月频控、实际下发日、大 JSON | **已闭环** | `Asia/Shanghai`、部分频控索引、审批二次过滤、朋友圈 `dispatched_date_key`、失败置 `FAILED` 与摘要化全部落位 |
| **P1-04** | 跨租户回采 `PlatformTx` 与错峰 | **已闭环** | 平台只读枚举 + 租户有界并发、`hash % 3600s` 错峰、重加好友重置 `is_deleted_by_customer = false` 均已落位 |
| **P1-05** | 僵尸 `RUNNING` 同步恢复与乐观更新 | **已闭环** | 僵尸扫描索引 + 超 5m 自动续投（≤3 次）+ `WHERE status IN (...)` 乐观条件更新已落位 |
| **P1-06** | 余额预检漏校验 `FROZEN` | **已闭环** | `checkWecomNurtureCreditPrecheck` 校验 `status !== 'ACTIVE'` 抛 `CREDIT_ACCOUNT_FROZEN` |
| **P1-07** | 944 活动写入与 934 `appendFaqDraft` 边界 | **已闭环** | `LEAD_ACTIVITY_TYPES`、`appendNurtureActivitiesBatch`、934 无名片页/冻结/乐观锁全部对齐真实源码 |
| **P1-08** | 漏 `contact_way_pushed_at` 与弹窗上传 932 | **已闭环** | `wecom_sessions.contact_way_pushed_at`、双向防重键及 `FileUploader` 直入 932 + 体检态禁下发已补齐 |
| **P2-01 ~ P2-03** | 种子结构、排期并行、MVP 减法 | **已闭环** | `T-07A/T-07B` 拆分、移除后端 `TRIAL` 沙箱、工作台复用 `/scrm` 弹窗均已落位（P2-01 须同步 `CODE_DESIGN.md §2` 为 `FLAT_UNIT`） |

---

## 四、业务测试缺口汇总（回传编排者，共 6 项）

以下 6 类高风险边界须在方案复评通过后由 `my-create-test-plan` 纳入 `test/TEST_PLAN.md`（前 4 项继承自首轮，后 2 项为本轮新增）：
1. **跨月 3 天防骚扰冷却窗边界反例**：`3/30` 触达、`4/1` 发起唤醒时的拦截断言（AC-03）。
2. **外部已受理但本地写库失败的 24h 回执暂存箱补偿 + 952 `VERIFIED` 关单用例**：验证幂等回补、绝不重发、以及 `WECOM_NURTURE_DISPATCH_UNKNOWN` 人工核销后 `isAnomalyStillPresent === false` 正常关单（AC-03 / `P1-R4`）。
3. **934 目标门店未初始化 GEO 名片页时的反哺异常用例**：验证返回 `GEO_ANCHOR_NOT_FOUND` 且原洞察保持 `PENDING`（AC-06）。
4. **存量同步跨 3 页跨成员批次游标切换与防 N+1 SQL 次数回归**（AC-01）。
5. **【本轮新增】真实 `MeteringService` + `CreditCommitService`（方案 A）端到端测试**：非 mock 跑通 `FLAT_UNIT` 父单预冻 → `settleAggregatedCommit(capOverdraftAtLimit: true)`，验证余额 5 点实耗 18 点时 `overdraft_points === 0`、`platformAbsorbedPoints === 13` 且第三会计恒等式守恒（AC-02 / `P0-R1`）。
6. **【本轮新增】真实 `bizDomain === 'assets'` 的 932 媒体复核与二进制读取 + `INGEST` 早于 `WELCOME` 乱序一致性测试**：验证 `resolveAssetsForWecomDispatch` 返回纯 COS 键绕开 `fileQueryPort` 404，以及乱序时 `wecom_messages` 正文最终一致（AC-04 / AC-05 / `P1-R6` / `P1-R9`）。

---

## 五、第 3 轮复评与复评后补修闭环（2026-12-24）

> 评审对象：按第 2 轮复评修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md)（新增 §9） | 独立复评者：`architecture-review`（`11aa7e7a-fef8-4633-9a87-b027e9020093`）

### 5.1 复评结论与核验边界

- **复评结论**：**有条件通过（0 P0）** — 第 2 轮检出的 2 项 P0 已全部闭环；复评新检出 3 项 P1（`P1-N1`~`P1-N3`）与 3 项 P2（`P2-N1`~`P2-N3`），均已于复评后在 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` 中定点补修完毕（补修后未再发起完整第 4 轮复评，编码前由实现侧抽查确认即可）。
- **未核验边界说明（编码前须确认）**：
  - `proactive-routine.executor.ts` 对 3 类企微巡检跳过 50 点门槛的具体实现位置；
  - `apps/job-worker/src/worker-app.ts` 现有 LLM 适配器细节；
  - `proactive_routines` 表是否存在针对 `routine_type` 的 DB `CHECK` 约束（若有，须在迁移 `0060` 同步放开）。

### 5.2 第 2 轮问题复核结果

| 编号 | 摘要 | 复评状态 | 核心源码证据 |
|---|---|---|---|
| **P0-R1** | `FLAT_UNIT` 预冻 + `settleAggregatedCommit(capOverdraftAtLimit: true)` | **已闭环** | [catalog-pricing.types.ts#L117-L127](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts#L117-L127)、[#L156-L168](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts#L156-L168)、[metering.service.ts#L318-L324](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/metering.service.ts#L318-L324)、[credit-commit.service.ts#L92](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/credit/credit-commit.service.ts#L92)、[credit-query.port.ts#L22-L31](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/credit/credit-query.port.ts#L22-L31) |
| **P0-R2** | 审批卡 `resolvedState` 对齐 `HitlApprovalResolvedStateSchema` | **已闭环** | [wecom.ts#L3](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom.ts#L3)、[#L151-L156](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom.ts#L151-L156) |
| **P1-R1** | `WecomFeedbackKindSchema` 枚举对齐 | **复评后补齐** | 枚举值已对齐；补修明确将 `WecomFeedbackKindSchema` 与 3 张新卡 Schema 统一落位 `packages/shared/src/wecom.ts`（见 `P2-N2`） |
| **P1-R2** | 946 新增 3 个巡检类型与冻结态预检 | **复评后补齐** | [proactive-routine.ts#L24-L32](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/proactive-routine.ts#L24-L32)、[proactive-routine.service.ts#L53-L58](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L53-L58)；补修统一直接追加至 `ROUTINE_TYPES`（见 `P1-N3`） |
| **P1-R3** | 朋友圈审批驳回契约与 `TRIAL` 跳过 overview | **已闭环（设计层）** | `CODE_DESIGN.md §9` 统一 `WecomNurtureApproveBodySchema`，`TECH_DESIGN.md §2.1.3 A` 与 `T-08` 对齐 |
| **P1-R4** | 952 `isAnomalyStillPresent` 分支与独立滞留查询 | **已闭环** | 独立 SQL 与核验分支已补齐；补修进一步区分两表列名（见 `P2-N3`） |
| **P1-R5** | 撤权标记全部剩余批次与主单终态收敛 | **已闭环** | `CODE_DESIGN.md §3` 已补 `markRemainingDispatchesFailed` 与 `finalizeCampaignStatus` |
| **P1-R6** | `WELCOME` 与 `INGEST` 并发乱序双向幂等 | **已闭环** | `snapshotCipher` 回写 + 按 `wecom_msg_id` 双向幂等更新 |
| **P1-R7** | `WecomModelPort` 扩展 4 方法与装配任务 | **已闭环（设计层）** | `CODE_DESIGN.md §9` 与 `T-03`/`T-06` 已补齐 |
| **P1-R8** | `submitQaBatch` 选库规则与 `KB_NOT_FOUND` 兜底 | **已闭环** | `CODE_DESIGN.md §7` 与 `TECH_DESIGN.md §2.3.5` 已补齐 |
| **P1-R9** | 纯 COS 键、`findByContactExternalUserId`、`enqueue` | **复评后补齐** | 纯 COS 键已闭环；参数顺序与 `JobEnvelope` 字面量见 `P1-N1`/`P1-N2` |
| **P2-R1** | 复用既有错误码/权限断言与 `allowedActionKinds` | **已闭环** | 两份设计文档已同步 |

### 5.3 第 3 轮新发现与复评后补修清单

| 编号 | 问题摘要 | 源码证据 | 复评后补修结果 |
|---|---|---|---|
| **P1-N1** | `findByContactExternalUserId` 第 3/4 参顺序写反（编译必错） | [wecom-identity.repository.ts#L80-L86](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/wecom-identity.repository.ts#L80-L86) 真实签名为 `(tx, tenantId, connectionId, contactExternalUserId)` | **已修正**：`CODE_DESIGN.md §5` 与 `TECH_DESIGN.md §2.3.4` 均已改为正确顺序 |
| **P1-N2** | `buildJobEnvelope` 不存在且信封缺必填字段；新增 Job 名未说明注册清单 | [jobs.ts#L555-L564](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L555-L564)、[#L673-L680](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L673-L680) | **已修正**：`CODE_DESIGN.md §6` 改为完整 `JobEnvelope` 字面量 + 确定性游标键 `wcsync:${runId}:${memberIdx}:${nextCursor ?? 'start'}`；`TECH_DESIGN.md §2.2` 补齐 `ASYNC_WORKLOAD_JOB_NAMES` / `ASYNC_WORKLOAD_JOB_NAME_VALUES` / `JOB_QUEUE_JOB_NAMES` 与 `MAINTENANCE_JOB_NAMES` / `MAINTENANCE_JOB_DEFINITIONS` 登记要求 |
| **P1-N3** | `ROUTINE_TYPES` 与新建常量 `WECOM_NURTURE_ROUTINE_TYPES` 并存冲突 | [proactive-routine.ts#L24-L32](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/proactive-routine.ts#L24-L32) | **已修正（含 `P2-N1`）**：删除平行常量，统一在 `ROUTINE_TYPES` 末尾追加 3 个枚举值，并注明在迁移 `0060` 核对/更新 `proactive_routines` DB `CHECK` 约束 |
| **P2-N2** | 3 张新卡 Schema 与 `WecomFeedbackKindSchema` 落位不明确 | [wecom.ts#L145-L188](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom.ts#L145-L188) | **已修正**：`CODE_DESIGN.md §8` 明确定义于 `packages/shared/src/wecom.ts`，由 `a2ui-catalog.ts` 引用注册 |
| **P2-N3** | 滞留恢复条件混写两表列名 | `wecom_wakeup_dispatches.dispatch_status` vs `wecom_moments_tasks.status` | **已修正**：`TECH_DESIGN.md` 与 `CODE_DESIGN.md §3` 均按两表实际列名分开表述 |

### 5.4 第 3 轮新增业务测试缺口（累计 7 项）

7. **【第 3 轮新增】存量同步逐页自续投幂等测试**：验证同一游标 `(runId, memberIdx, nextCursor)` 重复入队时，经确定性 `idempotencyKey` 去重仅执行一次，不重复计数或重复入池（AC-01 / `P1-N2`）。

---

## 六、第 4 轮 L4 完整独立复评（2026-12-25，基线 `main @ 601c191`）

> 触发原因：第 3 轮仅由 1 位评审者复核且留有 3 处未核验边界，且其后方案进行了定点补修、主干代码基线已由 `a99c780` 演进至 `601c191`。本轮按 L4 治理契约重新派发 **3 位独立只读 `architecture-review` 评审者** 对照最新源码 `main @ 601c191` 全量反证，并由主审逐项复核源码行号后裁决。

### 6.1 总体结论与 L4 独立评审者分工

- **本轮结论**：**需要修改**（**1 项 P0 阻断缺陷 / 10 项 P1 重要源码与并发缺口 / 6 项 P2 建议**；架构骨架、资金方案 A 绝对 0 透支、多租户 FORCE RLS、解绑优先短事务、UI/UX 双门禁与历史 3 处未核验边界均已证实稳固，无需推翻架构，定点修订上述契约后复核即可放行编码）。
- **第 3 轮未核验边界闭环结果**：
  1. `proactive_routines.routine_type`（[0043_proactive_routines_and_broadcasts.sql#L13](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/migrations/0043_proactive_routines_and_broadcasts.sql#L13)）：确认为普通 `TEXT NOT NULL`，**无 DB `CHECK` 约束**，追加 3 个枚举无 DDL 破坏风险；
  2. `proactive-routine.executor.ts`（[proactive-routine.executor.ts#L359-L361](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.executor.ts#L359-L361)）：`skipCreditGate` 可安全扩展覆盖 3 类企微 Routine，但检出单店 `store_manager` 作用域冲突（`P1-4D`）与 `resumeRoutine` 50 点门槛残留（`P2-4D`）；
  3. `apps/job-worker/src/worker-app.ts`（[worker-app.ts#L1403-L1550](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1403-L1550)）：核实 `downloadAssetBuffer` 仅在无 `::` 时走默认存储，检出多厂商 `providerCode` 路由缺失与既有 `::` 复合键隐患（`P1-4J`），以及 `WecomModelPort` 真实计费类型应为 `WecomAggregatedBillingRef`（`P1-4H`）。

| 维度 | 内容 |
|---|---|
| **风险分级与基线** | `L4` / `main @ 601c191` |
| **独立评审者 1（业务契约、权限商业化与 UI/A2UI）** | `architecture-review`（`8e333131-2a1a-4464-b43f-f8b94b9eacaa`）— 结论：**需要修改**（1 P0 / 3 P1 / 3 P2） |
| **独立评审者 2（多租户隔离、并发控制、资金安全与异常恢复）** | `architecture-review`（`4d846159-67b7-4f26-a97e-651ab15824e0`）— 结论：**有条件通过**（0 P0 / 4 P1 / 2 P2） |
| **独立评审者 3（架构复用、跨模块端口真实性、规模性能与测试可信度）** | `architecture-review`（`44a5e96a-539d-4d52-ac81-9604a3a7e4e1`）— 结论：**有条件通过**（0 P0 / 4 P1 / 3 P2） |
| **主审源码复核与归并裁决** | 主审已亲自核验 [sys-wecom.pack.ts#L120-L265](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom.pack.ts#L120-L265)、[wecom-welcome.service.ts#L65-L170](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-welcome.service.ts#L65-L170)、[#L295-L327](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-welcome.service.ts#L295-L327)、[proactive-routine.service.ts#L270-L305](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L270-L305)、[proactive-routine.executor.ts#L350-L415](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.executor.ts#L350-L415)、[proactive-routine-labels.ts#L16-L24](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/proactive-routine-labels.ts#L16-L24)、[wecom/ports.ts#L190-L265](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/ports.ts#L190-L265)、[jobs.ts#L180-L245](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L180-L245)、[recovery-audit.repository.ts#L455-L484](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/recovery-audit.repository.ts#L455-L484) 与 [0060_team_invites_idempotency_key.sql](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/migrations/0060_team_invites_idempotency_key.sql)，确认全部 P0/P1 属实；将评审者 2/3 关于 `WecomAggregatedBillingRef` 的发现归并为 `P1-4H`，将 932 存储路由、装配清单与 5,000 人批处理 SQL 边界归并为 `P1-4J`。 |

---

### 6.2 P0 阻断性缺陷（1 项，必须修订后放行编码）

| 编号 | 关联不变量 | 问题摘要 | 核心证据（方案与源码） | 触发条件与影响 | 最小可执行修正 |
|---|---|---|---|---|---|
| **P0-4A** | `INV-06` / `BR-12` / `AC-09` | **`/workbench`（`HITL_DECISION`）与 `/scrm`（`POST .../approve`）双入口审批状态未双向同步** | `TECH_DESIGN.md §2.1.3 A/C` 同时在 `/scrm` 与工作台暴露唤醒/朋友圈审批；`CODE_DESIGN.md §3` 审批事务未同步收敛 `hitl_approvals`；源码 [sys-wecom.pack.ts#L127-L260](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom.pack.ts#L127-L260) 中 930 工具是在批准后才建实体，而 928 草稿审批前已落库 `PENDING_APPROVAL` | ① 商家在 `/scrm` 批准或驳回后，关联 `hitl_approvals` 仍为 `PENDING`，回 `/workbench` 刷新卡片复活待审且角标不消退；② 商家在 `/workbench` 或 `/approvals` 驳回/过期时框架不调用工具 `execute()`，草稿表永久滞留 `PENDING_APPROVAL` 且可在 `/scrm` 被误点批准下发 | 1）明确 `sys_wecom_prepare_wakeup` / `sys_wecom_prepare_moments` 创建 `hitl_approvals` 时将 `approvalId` 回填草稿表；2）`/scrm` 审批事务内若存在 `approvalId` 同步收敛 `hitl_approvals` 为 `APPROVED`/`REJECTED` 并推送 `card/state_updated`；3）在 `hitl_approvals` 驳回/过期收口处同步将关联草稿置 `CANCELLED` |

---

### 6.3 P1 重要缺陷（10 项，须在修订方案中同步补齐）

| 编号 | 问题摘要 | 核心证据（方案与源码） | 最小可执行修正 |
|---|---|---|---|
| **P1-4A** | 迁移序号 `0060` 已被主干占用 | `TECH_DESIGN.md §2.1.1 / T-02` 指定 `0060_wecom_nurture_and_feedback.sql`；`main @ 601c191` 已存在 [0060_team_invites_idempotency_key.sql](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/migrations/0060_team_invites_idempotency_key.sql) | 重编号为 `0061_wecom_nurture_and_feedback.sql`（并在其中更新 `proactive_routines.routine_type` 列注释） |
| **P1-4B** | `WELCOME` 与 `INGEST` 并发乱序存在 `wecom_msg_id` 键不匹配与 READ COMMITTED 丢更新竞态 | [wecom-welcome.service.ts#L74,L129,L147,L313-L321](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-welcome.service.ts#L313-L321) 写入 `wecom_msg_id` 为 `welcome_receipt:${claimed.id}`（非 `baseKey`）；两事务并发提交无行锁串行化时 `UPDATE` 命中 0 行且 `INSERT` 落旧模板 | 统一 `wecom_msg_id` 为确定性 `welcome_receipt:${baseKey}`（或按 `ingest:${baseKey}` 查 `ingestJob.id`），且 `executeWelcomeJob` 与 `executeIngestJob` 提交事务均先对同一条 `WELCOME` job 行执行 `SELECT ... FOR UPDATE` 串行化 |
| **P1-4C** | 952 `isAnomalyStillPresent` 遗漏 `wecom_moments_tasks`（`wmom_*`）核验分支 | `CODE_DESIGN.md §3`（L382-384）仅查 `wecom_wakeup_dispatches`，遗漏 `wmom_*`；[recovery-audit.repository.ts#L455-L484](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/recovery-audit.repository.ts#L455-L484) 未知/空行将致朋友圈 `UNKNOWN` 案件误关单或永不关单 | 按 `objectId` 前缀分流（`wwdisp_` 查 `wecom_wakeup_dispatches`、`wmom_` 查 `wecom_moments_tasks`）或拆为 `WECOM_WAKEUP_DISPATCH_UNKNOWN` / `WECOM_MOMENTS_DISPATCH_UNKNOWN` 两个独立 `kind` |
| **P1-4D** | 单店 `store_manager` 开启租户级 946 自动巡检首次调度即触发 `PERMISSION_REVOKED` 自动暂停 | [proactive-routine.service.ts#L284-L286](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L284-L286) `verifyOwnerAndScopeInTx` 禁止 `store_manager` 运行 `scope === 'TENANT'` 任务 | `PUT /scrm/nurture/automation` 在操作人为单店 `store_manager` 时，以 `scope: 'STORE', storeId: activeStoreId` 创建 946 Routine（或归属活跃 `tenant_owner`） |
| **P1-4E** | `wecom.feedback.apply` 注册为 `DIRECT_API` 绕过居中确认弹窗（违背 `FR-08`/`BR-09`），且复用弹窗缺单条洞察接口 | `CODE_DESIGN.md §8` 同时注册 `DIRECT_API: 'wecom.feedback.apply'` 与 `INSPECT_NAV: 'wecom_feedback_apply_confirm'`；`TECH_DESIGN.md §2.1.3 A` 无 `GET /scrm/feedback/insights/:id` | 移除 `A2UI_DIRECT_API_KEYS` 中的 `'wecom.feedback.apply'`，统一走 `INSPECT_NAV` 唤起确认弹窗，并在 §2.1.3 A 补 `GET /scrm/feedback/insights/:id` |
| **P1-4F** | `wecom.wakeup.nudge` / `wecom.moments.nudge` 在审批卡 Props 无承接字段且生命周期错位 | `CODE_DESIGN.md §8` 两张审批卡均无 `unconfirmedStaffCount`/`canNudge`；审批前未下发、审批后立即收敛且未满 4h 轻催门槛 | 按 MVP 减法从 `A2UI_DIRECT_API_KEYS` 移除两项，工作台轻催统一由 `sys_wecom_nudge_unconfirmed_staff` 工具及 `INSPECT_NAV` 弹窗承接（或改为在回执卡/收敛态补齐字段） |
| **P1-4G** | 记忆欢迎语静态幂等键阻断 72h 内二次推码覆盖与 TTL 重置（违背 `FR-06`/`BR-08`） | `TECH_DESIGN.md §2.3.4` 使用静态 `wecom_welcome_mem:${sessionId}:${unionid}`，同会话二次推码被队列去重丢弃 | 改为绑定本次推码时间戳 `wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt.getTime()}` |
| **P1-4H** | `WecomModelPort` 扩展 4 方法计费参数类型与字段名与真实源码不匹配 | `CODE_DESIGN.md §9` 写 `BillingCallContext` 与 `billingContext.aggregation`；真实源码 [wecom/ports.ts#L202-L206](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/ports.ts#L202-L206) 为 `WecomAggregatedBillingRef`（字段为 `mode: 'AGGREGATE_TO_PARENT'`、`parentBizKey`、`parentHoldId`） | 统一使用 `WecomAggregatedBillingRef` 并透传 `maxOutputTokens` 至 `modelRuntime.client.chat.invoke` |
| **P1-4I** | `packages/shared/src/jobs.ts` 常量名有误且漏列 `MAINTENANCE_JOB_NAME_VALUES` | `TECH_DESIGN.md §2.2` 写 `JOB_QUEUE_JOB_NAMES`（不存在）；真实源码 [jobs.ts#L183-L239](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L183-L239) 为 `REQUIRED_QUEUE_JOB_HANDLERS` 与 `MAINTENANCE_JOB_NAME_VALUES` | 更正 `TECH_DESIGN.md §2.2` / `T-01` 为 `REQUIRED_QUEUE_JOB_HANDLERS` 并显式要求同步更新 `MAINTENANCE_JOB_NAME_VALUES` |
| **P1-4J** | 932 存储路由缺 `providerCode`、`apps/api` 与 `proactiveRoutineExecutor` 装配清单漏项、5,000 人批处理防 N+1 缺 SQL 边界 | [storage.ts#L20-L37](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/schema/storage.ts#L20-L37) 含 `providerCode`/`status`/`deletedAt`；[worker-app.ts#L1410-L1421](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1410-L1421) 仅调 `getDefault()` 且保留 `::` 隐患；`T-06` 未列双端 `createProactiveRoutineExecutor` 注入 `wecomNurtureRoutineTrigger` 与 `apps/api/src/modules/wecom/index.ts` 依赖补齐；`lead-ingest.service.ts` 现有批量为逐条循环 | ① `resolveAssetsForWecomDispatch` 返回 `{ assetId, providerCode, storageKey, mimeType, fileSize }[]` 并过滤 `status = 'CONFIRMED' AND deleted_at IS NULL`，按 `storageRegistry.get(providerCode)` 读取并顺手清理 `::` 隐患；② `T-06` 补齐 `apps/api` 模块全量依赖及双端 `wecomNurtureRoutineTrigger` 注入；③ `T-02/T-03` 明确 `upsertSyncedContactsBatch` 与 `ingestLeadsBatch` 禁逐条循环，单页 ≤100 人一次性 `IN` 查重批量写（`autoHandoff: false`，按 `externalUserId` 排序防死锁 + 23505 降级单条重试，单页 SQL ≤15 次） |

---

### 6.4 P2 建议（6 项，建议随修订顺手收口）

| 编号 | 建议内容 | 源码证据 |
|---|---|---|
| **P2-4A** | `assertWecomTenantConfigPermission` 传 `{ role: ctx.role, activeStoreCount }`（非 `(ctx)`） | [wecom-helpers.ts#L218-L226](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/wecom-helpers.ts#L218-L226) |
| **P2-4B** | `T-01` 补 `packages/shared/src/proactive-routine-labels.ts` 3 项中文标签（穷尽 `Record<RoutineType, string>` 防编译报错），并修正 `+5 错误码` 笔误为 `+2 错误码` | [proactive-routine-labels.ts#L16-L24](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/proactive-routine-labels.ts#L16-L24) |
| **P2-4C** | `ScrmPage.tsx` 的 `TRIAL` 短路判定沿用实时 `overview.isTrialSandbox`，仅在 `!overview.isTrialSandbox` 时挂载 `ScrmNurtureTab` 并请求 `/scrm/nurture/overview` | [ScrmPage.tsx#L126-L128](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmPage.tsx#L126-L128) |
| **P2-4D** | `proactive-routine.service.ts#resumeRoutine` 对 3 类企微 `RoutineType` 同步豁免 50 点门槛，与执行器保持一致 | [proactive-routine.service.ts#L489-L504](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L489-L504) |
| **P2-4E** | `idx_wecom_moments_tasks_dispatch_date` 改为部分索引 `WHERE dispatched_date_key IS NOT NULL`，列表查询显式 `.select(...)` 排除 `staff_results_json` | `TECH_DESIGN.md §2.1.1` |
| **P2-4F** | 多店老板对 `storeId = null` 洞察反哺 931/934 时提供默认主门店兜底或弹窗必选门店；976 反哺测试按异步 `kb.ingest-document` 消费后验证 | [viral-radar.service.ts#L13-L24](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-radar.service.ts#L13-L24)、[kb-management.service.ts#L658-L694](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/services/kb-management.service.ts#L658-L694) |

---

### 6.5 第 4 轮新增业务测试缺口（累计 10 项，供编排者安排 `my-create-test-plan`）

8. **【第 4 轮新增】`/workbench` 与 `/scrm` 双入口审批双向同步测试**：验证 `/scrm` 批准/驳回同步收敛 `hitl_approvals`（工作台刷新不复活），以及工作台驳回/过期同步置草稿 `CANCELLED`（AC-09 / `P0-4A`）。
9. **【第 4 轮新增】`WELCOME`/`INGEST` 并发提交行锁串行化与 `welcome_receipt` 键对齐一致性测试**：验证两任务并发提交下 `wecom_messages` 永久与实发记忆欢迎语一致（AC-05 / `P1-4B`）。
10. **【第 4 轮新增】单店 `store_manager` 946 自动巡检首次执行 + 冻结账户 `SKIPPED_CREDIT` + 952 `wmom_*` 关单 + `afterAll` 零残留断言**（`P1-4C`/`P1-4D`/`P2-4F`）。

---

## 七、第 5 轮 L4 完整独立复评（2026-12-25，基线 `main @ 601c191`）

> 触发原因：复核第 4 轮 `P0-4A`、`P1-4A~P1-4J` 与 `P2-4A~P2-4F` 共 17 项修订在 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` 中的闭环情况。按 L4 治理契约并行派发 **3 位独立只读 `architecture-review` 评审者** 对照最新源码 `main @ 601c191` 全量复核，并由主审亲自核验新增发现的源码行号后裁决。

### 7.1 总体结论与 L4 独立评审者分工

- **本轮结论**：**需要修改**（**1 项 P0 / 2 项 P1 / 2 项 P2**）
- **核心依据**：
  - **16/17 项已 100% 实质闭环**：第 4 轮全部 10 项 P1（`P1-4A`~`P1-4J`）与全部 6 项 P2（`P2-4A`~`P2-4F`）均已精准对齐真实源码与 PRD，且多租户隔离（FORCE RLS）、资金方案 A 绝对 0 透支、解绑优先短事务与跨文档一致性均保持完好，无新增架构性风险。
  - **唯一残留缺口集中于 `P0-4A`（部分闭环）**：评审者 1 与评审者 2 独立对照真实 `agent-hitl.service.ts`、`db-hitl-gate.ts`、`hitl-approval.repo.ts` 与 `agent-wait-deadline-sweep.handler.ts` 反证发现，当前 `/scrm` 收敛 `hitl_approvals` 的写法存在 **AB-BA 死锁、忽略 `transitionFromPending` 返回值致误下发、引用不存在的 `cardStateBroadcaster` 且遗漏 `agentSignalRepository.signalTurn`（导致工作台 Turn 卡 `WAITING` 24h 后被扫盘覆写为 `EXPIRED`）**（归并为 `P0-5A`），并伴随 `db-hitl-gate.ts` 回填挂点/`isHardRedline`（`P1-5A`）及 `hitl_approvals` 其余作废路径与禁用 `APPROVED_WITH_EDITS` 缺口（`P1-5B`）。定点修正 `P0-5A` / `P1-5A` / `P1-5B` 后即可放行编码。

| 维度 | 内容 |
|---|---|
| **风险分级与基线** | `L4` / `main @ 601c191` |
| **独立评审者 1（业务契约、权限商业化与 UI/A2UI）** | `architecture-review`（`8f0eb5b5-989e-4c05-b07e-aafc046351db`）— 结论：**需要修改**（1 P0 / 1 P1，其余 7 项已闭环） |
| **独立评审者 2（多租户隔离、并发控制、资金安全与异常恢复）** | `architecture-review`（`3687eade-7052-40be-a8a3-7303aa679568`）— 结论：**需要修改**（1 P0 / 1 P1 / 1 P2，其余 5 项与核心防线全部通过） |
| **独立评审者 3（架构复用、跨模块端口真实性、规模性能与测试可信度）** | `architecture-review`（`35eeb346-237e-4860-9da3-c276d9676663`）— 结论：**通过**（0 P0 / 0 P1 / 1 P2，跨文档零漂移） |
| **主审源码复核与归并裁决** | 主审已亲自核验 [agent-hitl.service.ts#L760-L995](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L760-L995)、[hitl-approval.repo.ts#L93-L140,L287-L377](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/hitl-approval.repo.ts#L287-L377)、[db-hitl-gate.ts#L135-L190](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L135-L190) 与 [wecom/ports.ts#L255-L273](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/ports.ts#L255-L273)，确认全部新发现均属实；将评审者 1/2 对 `P0-4A` 的阻断发现归并为 `P0-5A`，两项 P1 分列为 `P1-5A`（`db-hitl-gate.ts` 挂点与 `isHardRedline`）与 `P1-5B`（其余作废路径与禁 `APPROVED_WITH_EDITS`），两项编码期建议记为 `P2-5A` / `P2-5B`。 |

---

### 7.2 第 4 轮 17 项修订闭环复核总表

| 第 4 轮编号 | 复核状态 | 闭环依据简述 |
|---|---|---|
| **P0-4A** | **部分闭环** | 双向同步方向已补齐，但 `/scrm` 侧落位存在源码级契约与并发缺陷，拆分为 **`P0-5A`**、**`P1-5A`**、**`P1-5B`** |
| **P1-4A** | **已闭环** | 全文统一重编号为 `0061_wecom_nurture_and_feedback.sql`（无冲突）并注明更新 `proactive_routines.routine_type` 列注释 |
| **P1-4B** | **已闭环** | 统一 `wecom_msg_id = welcome_receipt:${baseKey}` + `WELCOME` job 行 `SELECT ... FOR UPDATE` 串行化，无 AB-BA 死锁（编码期顺手补索引四列见 `P2-5B`） |
| **P1-4C** | **已闭环** | 拆分为 `WECOM_WAKEUP_DISPATCH_UNKNOWN` 与 `WECOM_MOMENTS_DISPATCH_UNKNOWN` 双分支核验 |
| **P1-4D** | **已闭环** | 单店 `store_manager` 以 `scope: 'STORE', storeId: activeStoreId` 创建 946 Routine，`tenant_owner` 为 `scope: 'TENANT'` |
| **P1-4E** | **已闭环** | 移除 `A2UI_DIRECT_API_KEYS` 中的 `wecom.feedback.apply`，统一走 `INSPECT_NAV` 居中弹窗并补 `GET /scrm/feedback/insights/:id` |
| **P1-4F** | **已闭环** | 移除 `wecom.wakeup.nudge` / `wecom.moments.nudge`（仅增 `wecom.feedback.ignore`），审批卡 `allowedActionKinds` 收口为 `['HITL_DECISION', 'INSPECT_NAV']` |
| **P1-4G** | **已闭环** | 记忆欢迎语幂等键改为 `wecom_welcome_mem:${sessionId}:${unionid}:${contactWayPushedAt.getTime()}`，支持 72h 内二次推码覆盖与 TTL 重置 |
| **P1-4H** | **已闭环** | `WecomModelPort` 4 方法统一改用 `WecomAggregatedBillingRef` 并透传 `maxOutputTokens` 至 `modelRuntime.client.chat.invoke` |
| **P1-4I** | **已闭环** | 更正为 `REQUIRED_QUEUE_JOB_HANDLERS` 并同步列出 `MAINTENANCE_JOB_NAME_VALUES` 等 6 组真实常量 |
| **P1-4J** | **已闭环** | `resolveAssetsForWecomDispatch` 返回 `{ providerCode, storageKey }` 过滤 `CONFIRMED` & `deleted_at IS NULL` 并清理 `::`；`T-06` 补齐 `apps/api` 与双端 `createProactiveRoutineExecutor` 装配；`T-02/T-03` 明确单页 ≤100 人排序批量写、禁逐条循环、`autoHandoff: false` 与 23505 降级单条重试（单页 SQL ≤15 次） |
| **P2-4A ~ P2-4F** | **全部已闭环** | `assertWecomTenantConfigPermission({ role, activeStoreCount })`、`proactive-routine-labels.ts` 3 标签 + `+2 错误码`、`ScrmPage` 实时 `overview.isTrialSandbox` 短路、`resumeRoutine` 豁免 50 点、`idx_wecom_moments_tasks_dispatch_date` 部分索引 + 排除 `staff_results_json`、多店 `storeId = null` 反哺预选/兜底主门店及 976 异步验证均已对齐 |

---

### 7.3 本轮检出残留与新发现（全部源于 `P0-4A` 落位，按优先级排序）

#### P0 阻断性缺陷（1 项，必须修正后放行编码）

| 编号 | 关联不变量 | 问题摘要 | 核心证据（方案与源码） | 触发条件与影响 | 最小可执行修正 |
|---|---|---|---|---|---|
| **P0-5A** | `INV-06` / `AC-09` | **`/scrm` 收敛 `hitl_approvals` 存在 AB-BA 死锁、漏检 `transitionFromPending` 返回值致误下发、引用不存在的 `cardStateBroadcaster` 且遗漏 `agentSignalRepository.signalTurn` 致 Turn 悬挂 24h 被覆写为 `EXPIRED`** | 方案：`CODE_DESIGN.md §3`（L155-190）先锁 `wecom_connections` → `campaigns` 再 `transitionFromPending`（无 `hitl:decide:${approvalId}` 锁、不检返回值、调不存在的 `cardStateBroadcaster`）。<br/>源码：[agent-hitl.service.ts#L838-L1005](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L838-L1005)（真实链路为同事务 `transitionFromPending` → `agentSignalRepository.signalTurn` → `agentEventRepository.appendEventsAtomic` 写 `card/state_updated` + `turn/state_changed`，提交后 `coordinator.publishSessionCommitted` + `publishTurnWake`）；[agent-wait-deadline-sweep.handler.ts#L100-L235](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L100-L235) 按 `agent_ledger_entries.status === 'WAITING'` 触发 24h 扫盘 | ① `/scrm` 批准与 `/workbench` 驳回/过期并发时构成 `campaigns ↔ hitl_approvals` AB-BA 死锁（`40P01`）；② `transitionFromPending` 返 `null` 未拦截，已驳回/过期草稿仍会被误下发；③ 漏调 `signalTurn` 致工作台 Turn 永久卡 `WAITING`，24h 后扫盘向已批准会话覆写 `card/state_updated(EXPIRED)` | ① 存在 `approvalId` 时 `/scrm` 批准/驳回统一按 **`hitl:decide:${approvalId}` → `wecom:conn-write:${connectionId}`** 持锁，PG 事务按 **`hitl_approvals` → `wecom_connections` → 草稿表** 固定锁序；② 强校验 `transitionFromPending` 非空（为 `null` 时查最新状态，已驳回/过期/作废抛 409 并收敛草稿 `CANCELLED`；仅 `fromHitlResume: true` 或同 `idempotencyKey` 重放跳过跃迁）；③ 移除不存在的 `cardStateBroadcaster`，同事务调 `agentSignalRepository.signalTurn`（`resultJson` 带 `decidedViaScrm: true`）+ `agentEventRepository.appendEventsAtomic`，提交后调 `coordinator.publishSessionCommitted` + `publishTurnWake`；④ `sys_wecom_prepare_wakeup`/`moments` 的 `execute()` 命中 `decidedViaScrm: true` 或草稿已非 `PENDING_APPROVAL` 时幂等短路返回摘要 |

#### P1 重要缺陷（2 项，须随 `P0-5A` 同步修订）

| 编号 | 问题摘要 | 核心证据（方案与源码） | 最小可执行修正 |
|---|---|---|---|
| **P1-5A** | **`db-hitl-gate.ts` 中 `approvalId` 事务内回填挂点、外发工具 `isHardRedline: true` 与 `HitlCustomCardResult.cardKind` 联合类型未落位** | [db-hitl-gate.ts#L135-L190,L269-L360](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L135-L190)：`customCardBuilder` 为事务外只读调用；未设 `isHardRedline: true` 可被渐进授权降级自动执行；`HitlCustomCardResult.cardKind` 缺 `'wecom_wakeup_confirm' \| 'wecom_moments_confirm'` 且 `STORE_TARGETED_HITL_TOOLS` 缺两工具 | ① `system-pack-governance.ts` 将两工具显式设 `isHardRedline: true`；② `db-hitl-gate.ts` 补齐 `HitlCustomCardResult.cardKind` 联合类型与 `STORE_TARGETED_HITL_TOOLS`；③ `createDbHitlGateAdapter` 增补可选 `onApprovalCreatedInTx(tx, ctx, { created, cancelledApprovalIds })` 回调，在 `replacePendingAndCreate` 同事务内原子回填 `created.id` 至草稿表 |
| **P1-5B** | **`hitl_approvals` 其余 2 处作废路径（同会话替换、取消 Turn）未联动草稿 `CANCELLED`，且未禁用 `APPROVED_WITH_EDITS`** | [hitl-approval.repo.ts#L97-L115](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/hitl-approval.repo.ts#L97-L115)（`replacePendingAndCreate`）与 [#L354-L372](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/hitl-approval.repo.ts#L354-L372)（`cancelPendingByTurnId`）会置旧单 `CANCELLED`；[agent-hitl.service.ts#L760-L790](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L760-L790) 未禁止两工具走 `APPROVED_WITH_EDITS` | ① 在 `onApprovalCreatedInTx`（处理 `cancelledApprovalIds`）与 `cancelPendingByTurnId` 收口处同事务将关联 `PENDING_APPROVAL` 草稿置 `CANCELLED`；② `agent-hitl.service.ts` 对 `sys_wecom_prepare_wakeup` / `sys_wecom_prepare_moments` 显式拒绝 `APPROVED_WITH_EDITS`（返回 422 `HITL_EDIT_NOT_SUPPORTED`，引导至详情弹窗编辑草稿后再批准） |

#### P2 编码期建议（2 项，非阻断）

| 编号 | 建议内容 | 源码证据 |
|---|---|---|
| **P2-5A** | `WecomAssetSearchPort.downloadAssetBuffer` 签名扩展为 `(storageKey: string, providerCode?: StorageProviderCode)`，便于服务层透传 `resolveAssetsForWecomDispatch` 返回的 `providerCode` 至装配层 `storageRegistry.get(providerCode)` | [wecom/ports.ts#L266-L272](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/ports.ts#L266-L272) |
| **P2-5B** | `wecomActionJobRepository` 新增 `lockByIdempotencyKeyForUpdate(tx, tenantId, connectionId, kind, idempotencyKey)`，补齐四列命中唯一索引 `uq_wecom_action_jobs_conn_kind_idem` | [wecom.ts#L339-L344](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/schema/wecom.ts#L339-L344) |

---

### 7.4 业务测试缺口补充（扩充第 8 项，总数维持 10 项）

- **扩充第 8 项（双入口并发竞态与 Turn 收口集成测试，对应 `P0-5A` / `P1-5A` / `P1-5B`）**：
  1. `/scrm` 批准与 `/workbench` 驳回 / 惰性过期并发执行，断言零 PG 死锁（`40P01`）、仅一方胜出，已驳回/过期/作废草稿绝不触发 `addMsgTemplate`/`addMomentTask`；
  2. `/scrm` 批准或驳回后，断言关联 `agent_turns` 与 `agent_ledger_entries` 立即退出 `WAITING`，且随后触发 `agent.wait_deadline_sweep` 不会向 `agent_events` 写入 `EXPIRED` 覆写已批准卡片。

---

## 八、第 6 轮 L4 完整独立复评（2026-12-25，基线 `main @ 601c191`）

> 触发原因：复核第 5 轮 `P0-5A`、`P1-5A`、`P1-5B`、`P2-5A`、`P2-5B` 共 5 项修订在 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 中的闭环情况。按 L4 治理契约并行派发 **3 位独立只读 `architecture-review` 评审者** 对照最新源码 `main @ 601c191` 全量复核，并由主审亲自核验新增发现的源码行号后裁决。

### 8.1 总体结论与 L4 独立评审者分工

- **本轮结论**：**有条件通过（0 P0 / 2 P1 / 3 P2）**
- **核心依据**：
  - **实现零 P0**：第 5 轮唯一阻断项 `P0-5A`（`/scrm` 与 `hitl_approvals` 固定分布式锁序与 PG 锁序、`transitionFromPending` 强校验防误下发、`WecomHitlSyncPort` 复用 `signalTurn` + `appendEventsAtomic` + `AgentCoordinator` 零倒依赖）、`P1-5B`（同会话替换与取消 Turn 联动草稿 `CANCELLED` + 禁用 `APPROVED_WITH_EDITS`）、`P2-5A` 与 `P2-5B` 均已实质闭环；方案 A 绝对 0 透支、多租户 FORCE RLS、跨文档一致性与 UI 双门禁保持完好。
  - **放行前提（2 项 P1 条件，负责人：研发实施侧，验证方式：`T-07B` 单元测试与 `agent-worker` 启动期 ToolPlane 注册测试）**：
    1. **`P1-6A`**：在 `db-hitl-gate.ts` 与 `agent-hitl.helpers.ts` 补齐 `isHardRedline: true` 对 L2 渐进授权（`progressiveTrust`）的阻断守卫，防止外发工具连续批准 3 次后静默降级为 `ALLOW`；
    2. **`P1-6B`**：为新增 `isWriteExternal: true` 工具显式声明 `recoveryPolicy: 'IDEMPOTENT_REPLAY'`（过 `tool-plane.ts` 启动期 Fail-Fast 门禁），并将 `execute()` 幂等短路收口为直接查库判断草稿 `status !== 'PENDING_APPROVAL'`（`resultJson.decidedViaScrm: true` 保留作审计标记，免改动 `ToolExecuteContext` 与 `turn-recovery-signals.ts`，或显式补 3 行透传）。

| 维度 | 内容 |
|---|---|
| **风险分级与基线** | `L4` / `main @ 601c191` |
| **独立评审者 1（业务契约、权限商业化与 UI/A2UI）** | `architecture-review`（`4305efbe-38dc-4567-9af3-73663652feeb`）— 结论：**有条件通过**（0 P0 / 2 P1 / 2 P2） |
| **独立评审者 2（多租户隔离、并发控制、资金安全与异常恢复）** | `architecture-review`（`f82ce24b-9130-4229-a57f-4c7d4ec54c51`）— 结论：**通过**（0 P0 / 0 P1 / 2 P2） |
| **独立评审者 3（架构复用、跨模块端口真实性、规模性能与测试可信度）** | `architecture-review`（`8eece41c-f7ac-4467-99af-d6ec1f10452a`）— 结论：**通过**（0 P0 / 0 P1 / 2 P2） |
| **主审源码复核与归并裁决** | 主审已亲自核验 [agent-hitl.helpers.ts#L75-L83](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.helpers.ts#L75-L83)、[db-hitl-gate.ts#L347-L359](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L347-L359)、[tool-plane.ts#L179-L188](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L179-L188) 与 [turn-recovery-signals.ts#L455-L459](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery-signals.ts#L455-L459)，确认评审者 1 检出的 `P1-6A` / `P1-6B` 全部属实；将三位评审者共同指出的 `decidedViaScrm` 透传偏差归入 `P1-6B`（采纳 MVP 简化方案：以查库草稿状态 `!== 'PENDING_APPROVAL'` 作为唯一短路条件，保留 `decidedViaScrm` 作审计字段），将评审者 1/2 共同指出的 `listApprovals` 批量过期收敛合并为 `P2-6B`，保留 `worker-app.ts` 路径提示（`P2-6A`）与 `INSPECT_NAV` 传参约定（`P2-6C`）。 |

---

### 8.2 第 5 轮 5 项修订闭环复核总表

| 第 5 轮编号 | 复核状态 | 闭环依据简述 |
|---|---|---|
| **P0-5A** | **已闭环（附 1 处短路条件收口见 `P1-6B`）** | 分布式锁序 `hitl:decide` → `wecom:conn-write` 与 PG 锁序 `hitl_approvals` → `wecom_connections` → 草稿表经全入口矩阵验证零 AB-BA 死锁；`transitionFromPending` 返回 `null` 时短事务提交收敛 `CANCELLED` 后事务外抛 409 防误下发；`WecomHitlSyncPort` 零倒依赖且精准对齐 `signalTurn` + `appendEventsAtomic` + `AgentCoordinator`，彻底阻断 24h 扫盘覆写 `EXPIRED`。 |
| **P1-5A** | **部分闭环（补渐进授权守卫见 `P1-6A`）** | `HitlCustomCardResult.cardKind`、`STORE_TARGETED_HITL_TOOLS`、`onApprovalCreatedInTx` 与 `replacePendingAndCreate` 增返 `cancelledApprovalIds` 100% 向后兼容；仅需补齐 `isHardRedline` 对 L2 `progressiveTrust` 的阻断守卫（`P1-6A`）及 `recoveryPolicy` 显式声明（`P1-6B`）。 |
| **P1-5B** | **已闭环** | `onApprovalCreatedInTx` 同会话替换、`cancelPendingByTurnIdReturningIds` 取消 Turn、`agent-hitl.service.ts` 驳回/惰性过期与 `wait_deadline_sweep` 超时过期全路径覆盖；`agent-hitl.service.ts` 拒绝两工具 `APPROVED_WITH_EDITS` 返回 422 `HITL_EDIT_NOT_SUPPORTED` 与既有模式完全同构。 |
| **P2-5A** | **已闭环** | `WecomAssetSearchPort.downloadAssetBuffer(storageKey, providerCode?)` 可选第 2 参 100% 向后兼容，直通 `storageRegistry.get(providerCode)`。 |
| **P2-5B** | **已闭环** | `wecomActionJobRepository.lockByIdempotencyKeyForUpdate(tx, tenantId, connectionId, kind, idempotencyKey)` 四列精准命中 `uq_wecom_action_jobs_conn_kind_idem` 唯一索引。 |

---

### 8.3 有条件通过的前置条件（2 项 P1）与编码期建议（3 项 P2）

#### P1 放行前置条件（2 项，编码 `T-07B` 必须落实并附单测）

| 编号 | 关联不变量 | 问题摘要 | 核心源码证据 | 必须落实动作与验证方式 |
|---|---|---|---|---|
| **P1-6A** | `INV-06` / `BR-02` | **`isHardRedline: true` 当前未阻断 L2 渐进授权（`progressiveTrust`）自动降级为 `ALLOW`** | [db-hitl-gate.ts#L347-L359](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L347-L359) 未判断 `!hardRedline`；[agent-hitl.helpers.ts#L75-L83](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.helpers.ts#L75-L83) `updateProgressiveTrustInTx` 仅排除 `L3` 与 `agent.temp_hire` | `T-07B` 同步修改：① `db-hitl-gate.ts` 将 `!hardRedline` 纳入 `upgradedToAuto` 与 `progressiveTrust` 信号守卫；② `agent-hitl.helpers.ts`（或 `agent-hitl.service.ts#L868` 调用处）对 `isHardRedline === true` 工具跳过渐进授权计数。<br/>**验证**：`T-07B` 单测断言 `sys_wecom_prepare_wakeup`/`moments` 连续原样批准 3 次后第 4 次仍强制弹 L2 审批卡。 |
| **P1-6B** | `INV-06` / `P0-5A` | **新增 `isWriteExternal: true` 工具须显式声明 `recoveryPolicy` 过 ToolPlane 启动门禁；`execute()` 短路条件收口为查库草稿态** | [tool-plane.ts#L179-L188](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts#L179-L188) 对未声明非 `SAFE_RETRY` `recoveryPolicy` 的外部写工具启动期 `throw new Error`；[turn-recovery-signals.ts#L455-L459](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/turn-recovery-signals.ts#L455-L459) `approvedHitlContext` 未透传 `decidedViaScrm` | ① `T-07B` 为 `sys_wecom_prepare_wakeup` / `sys_wecom_prepare_moments` / `sys_wecom_nudge_unconfirmed_staff` 等 `isWriteExternal: true` 工具显式声明 `recoveryPolicy: 'IDEMPOTENT_REPLAY'`；② `execute()` 统一以查库草稿 `status !== 'PENDING_APPROVAL'` 作为唯一幂等短路条件（`resultJson.decidedViaScrm = true` 保留作审计字段，免改 `ToolExecuteContext`）。<br/>**验证**：`agent-worker` ToolPlane 注册单测 + 双入口审批集成测试通过。 |

#### P2 编码期建议（3 项，非阻断，实施时顺手落位）

| 编号 | 建议内容 | 源码证据 |
|---|---|---|
| **P2-6A** | `T-07B` 注入 `onApprovalCreatedInTx` 与补齐 `wecomPackDeps` 928 服务装配的真实入口文件为 `apps/agent-worker/src/worker-app.ts`（代码基线不存在 `worker.ts`） | [apps/agent-worker/src/worker-app.ts#L884-L917](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L884-L917) |
| **P2-6B** | `agent-hitl.service.ts#listApprovals` 事务内调用 `markExpiredBatch(tx, ctx.tenantId, overdueIds, now)` 时，顺带同事务调用 `wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, overdueIds, now)`，消除审批列表刷新后 `/scrm` 列表的瞬时不一致 | [apps/api/src/modules/agent/agent-hitl.service.ts#L221-L240](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L221-L240) |
| **P2-6C** | `wecom_feedback_digest` 卡触发 `INSPECT_NAV` 打开 `wecom_feedback_apply_confirm` 时，遵循 `a2ui-actions.ts` `.strict()` 目标结构仅传 `{ modalKind: 'wecom_feedback_apply_confirm', refId: insightId }`，`ScrmFeedbackApplyModal` 拉取详情后默认选中 `insight.suggestedTarget` 并允许弹窗内切换目标 | [packages/shared/src/a2ui-actions.ts#L116-L120](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/a2ui-actions.ts#L116-L120) |

