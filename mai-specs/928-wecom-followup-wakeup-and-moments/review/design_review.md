# Feature 928 技术方案设计评审报告（L4 独立评审 · 第 2 轮复评）

> Feature：`928-wecom-followup-wakeup-and-moments` | 评审阶段：Design Review（修订版复评） | 风险分级：`L4` | 代码基线：`main @ a99c780` | 复评日期：2026-12-24
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 有效需求来源：[spec/PRD.md](../spec/PRD.md)

---

## 一、本轮复评总体结论与 L4 元数据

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
