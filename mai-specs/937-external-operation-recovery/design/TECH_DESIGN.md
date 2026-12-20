# P07 外部调用与异步任务恢复 技术方案

> Feature：937 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@950650b` | 风险等级：L4 | 状态：已通过 L4 三路独立方案评审

[返回需求简报](../BRIEF.md) · [产品需求文档](../spec/PRD.md) · [方案评审记录](../review/design_review.md)

## 需求依据与验收

- **有效需求源**：[PRD](../spec/PRD.md)（FR-01 ~ FR-07、BR-01 ~ BR-06、NFR-01 ~ NFR-02、AC-01 ~ AC-08）。
- **核心不变量**：
  1. **先留证后外调（BR-01）**：外调前必须在 PG 事务内将 `dispatch_state.phase` 置 `SENDING`、写入唯一 `claimId` 并绑定 `holdId`；
  2. **禁盲目切备与自动解冻（BR-02）**：进入 `SENDING` 后，除明确上游拒绝（`UPSTREAM_REJECTED`）外，严禁切换备候选、严禁在自动化路径释放 `holdId`；
  3. **本地故障不误计上游熔断（BR-03）**：`POST_RECEIPT_PERSIST` 及 PG/Redis 本地异常（`LOCAL_PERSISTENCE_FAILURE`）`countsAsCircuitFailure = false`；
  4. **至多一次有效结算（BR-04）**：转存产物与用量先于 `settleCommit` 落库，`settleCommit` 成功后先独立持久化 `settlement` 凭据（含 `ledgerId`），重放/重复回调不重复扣费、不重复转存、不误伤延迟同步协议；
  5. **真 `UNKNOWN` 强制转人工（BR-05）**：自动化路径永不释放 `UNKNOWN` 冻结；超宽限期由 952 `recovery_cases` 统一登记，仅平台管理员（`admin.model_gateway.manage`）带 `evidenceRef` + `reason` 三态裁决，先释冻再落终态并自动推进 `REQUEST_REVIEW`；
  6. **终态不可逆与迟到成功留证（BR-06）**：`TIMEOUT` 后收到迟到成功不逆转终态，租户事务记录 `lateOutcome`，统一由 `recovery-scan.job` 登记 `recovery_cases`。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **MVP 最小复杂度**：**零新建物理表、零新增第三方 npm 依赖**，仅新增 1 条极稀疏部分索引迁移（`0049_model_async_recovery_index.sql`，零物理外键、全中文注释）避免 `TIMEOUT` 历史表全表扫描；复用 940 既有 `model_async_jobs.dispatch_state` JSONB 列、`@lingshu/redis` 与 952 `recovery_cases`。
- **公共契约精炼解耦**：
  - `@lingshu/shared/src/external-operation.ts` 仅放真正跨业务域通用的精炼原语（5 态枚举、三态错误归类、通用结算进度、泛型回执信封 `ExternalOperationReceiptEnvelope<TPayload>`、`ResolveUnknownDispatchCommandSchema` 与 `RedisKeys.externalOperationReceipt`）；
  - 模型特化字段（`modelKey`、`protocol`、`billingMultiplierBps`、`costCnyMicros` 等）及 `READY/SENDING` 映射函数全部下沉至 `@lingshu/model-runtime`；
  - 唯一试点覆盖异步媒体生成（`submitAsyncModelJob` 及 `executeSyncImageWithPlanAFailover` 备渠道 `dashscope_image_async` 异步提交）；`deferred` 同步协议（`image_openai` / `speech.tts`）明确分流不受误伤。
  - **D18 + D23 一并清零（用户 2026-12-20 确认）**：直接复用 `kb-ingest.pipeline.ts` 既有 `READY` 分支独立结算模式收口 `REJECTED_UNSAFE`（T7），并在 `oauth21.service.ts` 补齐连接器归属、授权范围覆盖与凭证存在性三处校验（T8）；D12 已于 941 修复，支付/退款/连接器写/KYB 已于 952 闭环，无需改写。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Shared["@lingshu/shared (跨领域通用契约)"]
        E1["external-operation.ts<br/>5态 / 三态错类 / 泛型回执信封 / 裁决Schema"]
        E2["RedisKeys.externalOperationReceipt<br/>ls:{tenantId}:ext_op:receipt:{opId}:{claimId}"]
    end

    subgraph Runtime["@lingshu/model-runtime (试点引擎)"]
        R1["error-classifier.ts<br/>按 phase 分流: LOCAL / DISPATCH / POLL"]
        R2["async-job-engine.ts<br/>短重试+Redis暂存 / TRANSFERRED落库 / 独立结算"]
        R3["async-dispatch.ts<br/>加锁拾取恢复 / 迟到只读查证 / 管理员三态裁决"]
        R4["model-billing.adapter.ts<br/>releaseConfirmedFailure 兼容 RELEASED/EXPIRED"]
    end

    subgraph Data["@lingshu/db & Redis"]
        D1["model_async_jobs.dispatch_state + 0049 稀疏部分索引"]
        D2["Redis 回执暂存箱 (TTL=maxLifetime+300s)"]
        D3["recovery_cases (952 统一异常案件)"]
    end

    subgraph Entry["apps/api & apps/job-worker"]
        A1["model-runtime-webhook.routes.ts<br/>终态/已有lateOutcome 200短路"]
        A2["POST /api/v1/admin/model-gateway/async-jobs/:jobId/resolve-unknown<br/>权限+裁决+自动联动 REQUEST_REVIEW+审计"]
        W1["recovery-scan.job.ts<br/>统一扫描 UNKNOWN & LATE_SUCCESS 并核验关闭"]
    end

    Shared --> Runtime
    Runtime --> Data
    Entry --> Runtime
    Entry --> Data
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D1：PG 写 `QUEUED` 失败后的回执保护 | 同 `claimId` 3 次短退避写回重试（默认 `[100, 300, 600]ms`，测试可注入）+ Redis 暂存箱（`ls:{tenantId}:ext_op:receipt:{jobId}:{claimId}`，TTL = `maxLifetimeSec + 300s`）+ `recoverUnresolvedDispatch` 加 `model_async_poll:${jobId}` 锁拾取晋升 `QUEUED`。 | 备选：仅进程内重试不写 Redis（PG 瞬断即丢 `vendorTaskId`）。 | 已确认（Stage 0 方案 A） | §2.1.2 / §2.4 |
| D2：真 `UNKNOWN` 转人工与 952 闭环 | 接入 952 `recovery_cases`（`MODEL_ASYNC_DISPATCH_UNKNOWN`）；管理端 `POST /api/v1/admin/model-gateway/async-jobs/:jobId/resolve-unknown`（`admin.model_gateway.manage`）先 `releaseConfirmedFailure` 再落终态，并自动对关联未闭案件发 `REQUEST_REVIEW`，由 `recovery-scan.job` 自动核验关闭。 | 备选：放开 `releaseStuckHoldPlatform`（割裂 952 闭环）。 | 已确认（Stage 0 方案 A + 评审修正） | §2.1.3 / §2.3.3 |
| D3：迟到成功单一归口与转存/结算解耦 | 严守 `TIMEOUT` 不可逆；`processAsyncPollTick` 仅做只读查单并在 `TenantTx` 落 `lateOutcome`，**统一由 `recovery-scan.job` 登记 `MODEL_ASYNC_LATE_SUCCESS`**（消除双写与 `ownerId` 越界）。转存完成后先落 `TRANSFERRING(TRANSFERRED)`，再 `settleCommit` → 落 `settlement` → 终态 `SUCCEEDED`。 | 备选：允许 `TIMEOUT -> SUCCEEDED` 逆转（破坏上游 Agent 语义）。 | 已确认（Stage 0 方案 A + 评审修正） | §2.1.2 / §2.4 |
| D4：极稀疏部分索引（0049 迁移） | 复用 `dispatch_state` JSONB 不新建表，但新增 1 条极稀疏部分索引 `idx_majob_recovery_pending`，彻底杜绝 `recovery-scan.job` 全表扫描历史 `TIMEOUT` 行。 | 备选：零 DDL 全扫 `TIMEOUT`（随历史数据增长必然性能退化）。 | 评审采纳（P1-1） | §2.1.1 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

1. **`@lingshu/shared/src/external-operation.ts`（精炼跨领域通用契约）**：
   ```ts
   export const ExternalOperationPhaseSchema = z.enum([
     'UNSUBMITTED', 'REJECTED', 'ACCEPTED', 'UNKNOWN', 'COMPLETED',
   ]);
   export type ExternalOperationPhase = z.infer<typeof ExternalOperationPhaseSchema>;

   export const ExternalDispatchErrorCategorySchema = z.enum([
     'UPSTREAM_REJECTED', 'UPSTREAM_UNKNOWN', 'LOCAL_PERSISTENCE_FAILURE',
   ]);
   export type ExternalDispatchErrorCategory = z.infer<typeof ExternalDispatchErrorCategorySchema>;

   export const ExternalSettlementStatusSchema = z.enum([
     'UNSETTLED', 'COMMITTED', 'RELEASED', 'INTERRUPTED',
   ]);
   export type ExternalSettlementStatus = z.infer<typeof ExternalSettlementStatusSchema>;

   /** 跨领域通用结算进度（不含模型特化字段） */
   export interface ExternalOperationSettlement {
     readonly status: ExternalSettlementStatus;
     readonly ledgerId?: string | null;
     readonly chargedPoints?: number;
     readonly settledAt?: string;
   }

   /** 跨领域泛型回执暂存信封 */
   export interface ExternalOperationReceiptEnvelope<TPayload = Record<string, unknown>> {
     readonly operationId: string;
     readonly tenantId: string;
     readonly claimId: string;
     readonly attempt: number;
     readonly receiptRef: string;
     readonly payload: TPayload;
     readonly savedAt: string;
   }

   /** 管理员三态裁决命令 SSOT（evidenceRef 与 952 recovery.ts /^[\w:.-]{1,160}$/ 100% 兼容） */
   export const ExternalEvidenceRefSchema = z.string().trim().regex(/^[\w:.-]{3,160}$/, '核实凭证编号仅允许字母、数字及 _ : . -，长度 3~160');
   export const ResolveUnknownDispatchCommandSchema = z.discriminatedUnion('action', [
     z.object({
       action: z.literal('ATTACH_RECEIPT'),
       vendorTaskId: z.string().trim().min(1).max(256),
       evidenceRef: ExternalEvidenceRefSchema,
       reason: z.string().trim().min(3).max(500),
     }),
     z.object({
       action: z.literal('CONFIRM_NOT_ACCEPTED'),
       evidenceRef: ExternalEvidenceRefSchema,
       reason: z.string().trim().min(3).max(500),
     }),
     z.object({
       action: z.literal('MANUAL_CLOSE'),
       evidenceRef: ExternalEvidenceRefSchema,
       reason: z.string().trim().min(3).max(500),
       releaseHold: z.boolean(),
     }),
   ]);
   export type ResolveUnknownDispatchCommand = z.infer<typeof ResolveUnknownDispatchCommandSchema>;
   ```
   - `RedisKeys.externalOperationReceipt(tenantId, operationId, claimId)`：`ls:${tenantId}:ext_op:receipt:${operationId}:${claimId}`。

2. **`model_async_jobs.dispatch_state` 扩展类型（`packages/db/src/schema/model-runtime.ts`）**：
   ```ts
   export interface ModelAsyncSettlementState extends ExternalOperationSettlement {
     readonly computedPoints?: number | null;
     readonly costCnyMicros?: number;
     readonly costUnpriced?: boolean;
   }

   export interface ModelAsyncDispatchState {
     phase: 'READY' | 'SENDING' | 'REJECTED' | 'ACCEPTED' | 'UNKNOWN' | 'COMPLETED';
     attempt: number;
     claimId: string;
     claimedAt: string;
     receiptRef: string | null;
     completedSteps: string[];
     settlement?: ModelAsyncSettlementState;
     lateOutcome?: {
       observedAt: string;
       upstreamStatus: 'SUCCEEDED' | 'FAILED';
       vendorTaskId: string | null;
       rawUnits?: number;
       errorCode?: string;
     };
     manualResolution?: {
       action: 'ATTACH_RECEIPT' | 'CONFIRM_NOT_ACCEPTED' | 'MANUAL_CLOSE';
       actorUserId: string;
       evidenceRef: string;
       reason: string;
       resolvedAt: string;
       releaseHold?: boolean;
     };
   }
   ```

3. **极稀疏部分索引迁移（`packages/db/migrations/0049_model_async_recovery_index.sql`）**：
   ```sql
   -- 937：仅索引待人工核对的异常异步模型作业，避免 recovery-scan.job 全表扫描历史 TIMEOUT 行（零物理外键）
   CREATE INDEX IF NOT EXISTS idx_majob_recovery_pending
     ON model_async_jobs (updated_at)
     WHERE (
       status IN ('PENDING', 'RUNNING', 'TIMEOUT')
       AND (
         dispatch_state IS NULL
         OR dispatch_state->>'phase' IN ('SENDING', 'UNKNOWN')
         OR dispatch_state->'lateOutcome'->>'upstreamStatus' = 'SUCCEEDED'
       )
       AND dispatch_state->'manualResolution' IS NULL
     );
   ```

4. **952 `RecoveryAnomalyKind` 扩展（`packages/db/src/repositories/recovery-audit.repository.ts`）**：
   - `'MODEL_ASYNC_DISPATCH_UNKNOWN'`：命中 `idx_majob_recovery_pending`，扫描：
     - `dispatch_state->'manualResolution' IS NULL` 且 `(dispatch_state IS NULL OR dispatch_state->>'phase' IN ('SENDING', 'UNKNOWN'))` 且 `((status IN ('PENDING', 'RUNNING') AND updated_at < now - 2min) OR status = 'TIMEOUT')`；
     - `evidenceRef = "majob:${id}:dispatch_unknown"`。
   - `'MODEL_ASYNC_LATE_SUCCESS'`：命中 `idx_majob_recovery_pending`，扫描：
     - `status = 'TIMEOUT'` 且 `dispatch_state->'lateOutcome'->>'upstreamStatus' = 'SUCCEEDED'` 且 `dispatch_state->'manualResolution' IS NULL`；
     - `evidenceRef = "majob:${id}:late_success:${vendorTaskId ?? 'none'}"`。
   - `isAnomalyStillPresent(tx: TenantTx, tenantId, kind, objectId)`：强制使用 `tenantWhere(modelAsyncJobs, tenantId, eq(modelAsyncJobs.id, objectId))` 复核，当记录已写入 `manualResolution` 或作业已晋升脱离 `SENDING/UNKNOWN` 时返回 `false`，`recovery-scan.job` 自动核验关闭。

#### 2.1.2 数据流设计（4 条核心链路与并发防护）

1. **链路 A：提交与回执暂存自愈（区分 `deferred` 同步协议与标准异步协议）**
   - **`deferred === true`（`image_openai` / `speech.tts`）明确分流**：此时 `submitToVendor` 不做外调（`vendorTaskId === null`），写 `PENDING -> QUEUED` 前**不设置 `dispatchUnresolved = true`**、不绑定 `modelDispatch`，写 `QUEUED` 保持 `phase: 'READY'`；若 PG 写失败直接按本地失败释放 Hold 与槽位，不进 Redis 暂存箱也不转 `UNKNOWN`。
   - **标准异步协议（含 `executeSyncImageWithPlanAFailover` 备渠道 `dashscope_image_async`）**：
     - 外调前先 `claimDispatch` 落 `SENDING` + `claimId` 并同事务 `bindModelDispatch(holdId, "${jobId}:${attempt}")`，置 `dispatchUnresolved = true`；
     - `submitToVendor` 返回 `vendorTaskId` 后调用 `persistAcceptedReceiptWithRecovery`：
       1. 首次直接写 PG `PENDING -> QUEUED`（`phase: 'ACCEPTED'`，`expectedClaim: state.claimId`）；
       2. 若 PG 抛出本地持久化错误，先写 Redis `ls:{tenantId}:ext_op:receipt:{jobId}:{claimId}`（TTL = `maxLifetimeSec + 300`），再按 `RECEIPT_PERSIST_RETRY_DELAYS_MS`（可注入，默认 `[100, 300, 600]ms`）重试；
       3. 若重试返回 `null`（可能已被巡检并发恢复），调用 `findByIdPlatform` 复查：若已是 `QUEUED/RUNNING/TRANSFERRING/SUCCEEDED` 且 `vendorTaskId === envelope.vendorTaskId`，直接删 Redis Key 并返回该行（**防并发恢复后误抛 409**）；
       4. 若仍失败，抛 `409 Conflict('供应商受理回执已暂存，系统将自动对账恢复，请勿重复提交')`；绝不切备、绝不计熔断、绝不释放 Hold。
   - **巡检拾取恢复（严格锁序 `model_async_reconcile` → `model_async_poll:${job.id}`）**：
     - `reconcileStaleAsyncJobs` 分支 2a 逐条获取 `model_async_poll:${job.id}` 分布式锁，锁内 `findByIdPlatform` 重读最新行并执行双 `checkpoint('remote')` 后调用 `recoverUnresolvedDispatch`；
     - `recoverUnresolvedDispatch` 读 PG `vendorTaskId ?? receiptRef` 或 Redis 同 `claimId` 信封（`JSON.parse` 包裹 `try/catch` 防坏数据中断批次），校验 `operationId === job.id && claimId === state.claimId` 后 CAS 晋升 `QUEUED` + `ACCEPTED`（完整回填 `vendorTaskId`、`providerId`、`modelKey`、`protocol`、`billingMultiplierBps`、`freeOnFailure`、`billingSummaryJson`、`fallbackTraceJson`），删 Redis Key 并 `enqueuePollJob(delayMs: 0)`；
     - 无任何回执时 `SENDING -> UNKNOWN` 并保留冻结，等待 `recovery-scan.job` 登记 `MODEL_ASYNC_DISPATCH_UNKNOWN`。

2. **链路 B：明确拒绝合法切备（修复 995 `pendingFee` 静默拦截）**
   - 外调抛出异常时，调用 `classifyProviderError(err, undefined, 'DISPATCH')`：
     - 仅 `dispatchCategory === 'UPSTREAM_REJECTED'` 允许切备；
     - 释放原 `activeHold` **强制**调用 `deps.billingPort.releaseConfirmedFailure(ctx, activeHold.holdId, "${jobId}:${attempt}", 'SUBMIT_REJECTED')`（严禁调用裸 `releaseHold`，否则会被 `credit-hold.service.ts:332-349` 的 `modelDispatch` 24h 待核窗静默拦截停留在 `HELD`）；
     - 同步调整 `packages/model-runtime/src/adapters/model-billing.adapter.ts:91` 允许 `result.status === 'RELEASED' || result.status === 'EXPIRED'` 均视为释冻幂等成功。

3. **链路 C：转存与结算两段式落库（至多一次结算，杜绝 deferred 死循环）**
   - 在 `processAsyncPollTick` 中：
     - **短路入口**：若 `job.status === 'TRANSFERRING' && job.dispatchState?.completedSteps?.includes('TRANSFERRED')`：
       - 直接跳过 `executePollOrDeferredWorkerTask` 与 `transferAssetsAndModerate`（既避免 `image_openai`/`speech.tts` 重入 `claimDeferred` 死循环至 `TIMEOUT`，也避免标准异步协议二次查单报错误判 `FAILED`）；
       - 若 `dispatchState.settlement?.status === 'COMMITTED'`：直接用已落库产物与 `settlement` 调用 `finalizeJobAsTerminal(SUCCEEDED, dispatchPhase: 'COMPLETED')`；
       - 否则：用已落库的 `usageJson.billedUnits` 直接重放 `settleCommit`（已核实 `credit-commit.service.ts:28-48` 对已 `COMMITTED` Hold 幂等返回原 `ledgerId`）→ 写 `dispatch_state.settlement` → `finalizeJobAsTerminal(SUCCEEDED, dispatchPhase: 'COMPLETED')`。
     - **正常路径**：
       1. `transferAssetsAndModerate` 完成后、`settleCommit` **之前**，调用 `saveProgressPatchPlatform` 一次原子落库 `outputFilesJson`、`resultJson`、`usageJson`（含 `rawUnits`/`billedUnits`）及 `completedSteps: [..., 'TRANSFERRED']`；
       2. 执行 `settleCommit`（或 `calculateSubCallMetering`/`calculatePlatformCost`）；
       3. 立即调用 `saveProgressPatchPlatform` 写入 `dispatch_state.settlement = { status: 'COMMITTED', ledgerId, chargedPoints, ... }`；
       4. 调用 `finalizeJobAsTerminal(SUCCEEDED, dispatchPhase: 'COMPLETED')`。

4. **链路 D：迟到成功留证与 Webhook 终态短路**
   - **`model-runtime-webhook.routes.ts`**：对 `status IN ('SUCCEEDED', 'FAILED', 'CANCELLED')` 或 `status === 'TIMEOUT' && (vendorTaskId === null || dispatchState?.lateOutcome != null)` 直接 200 短路返回，不再压入 BullMQ 队列。
   - **`processAsyncPollTick`**：若 `job.status === 'TIMEOUT' && job.vendorTaskId !== null && !job.dispatchState?.lateOutcome`：
     - 在 `model_async_poll:${jobId}` 锁内，前后执行 `lockHandle.checkpoint('remote')`，调用只读 `pollVendorStatusReadOnly(deps, job)`；
     - 若上游返回 `SUCCEEDED` 或 `FAILED`，在 `withTenantTransaction(deps.db, job.tenantId as TenantId, ...)` 中调用 `modelAsyncJobRepository.recordLateOutcome(tx, tenantId, jobId, lateOutcome)`（保持 `status = 'TIMEOUT'` 不可逆）；
     - `MODEL_ASYNC_LATE_SUCCESS` 案件**统一由 `recovery-scan.job` 扫描登记**，彻底消除双写冲突与 `ownerId` 越界。

#### 2.1.3 接口设计

1. **错误分类器按阶段精确分流（`packages/model-runtime/src/domain/error-classifier.ts`）**：
   - 新增可选第 3 参数 `phase: 'DEFAULT' | 'DISPATCH' | 'POLL' | 'POST_RECEIPT_PERSIST' = 'DEFAULT'`，返回新增 `dispatchCategory: ExternalDispatchErrorCategory`：
     - **最前置检测（置于 `isTimeout` 正则之前）**：若 `phase === 'POST_RECEIPT_PERSIST'` 或命中本地基础设施异常（`LocalPersistenceError` 或 PostgreSQL SQLSTATE `/^(08|23|40|53|57)\w{3}$/` 或 Redis 错误），固定返回 `dispatchCategory: 'LOCAL_PERSISTENCE_FAILURE'`、`retryable: false`、`countsAsCircuitFailure: false`；
     - **扩展传输瞬断正则**：纳入 `socket hang up|UND_ERR_|EPIPE|ENOTFOUND|EAI_AGAIN`；
     - **明确 HTTP 拒绝**（`[400, 401, 403, 422, 429]` 且 `!isTimeout`）：`dispatchCategory: 'UPSTREAM_REJECTED'`；
     - **兜底未知普通异常**：
       - `phase === 'DISPATCH'`：`dispatchCategory: 'UPSTREAM_UNKNOWN'`、`retryable: false`、`countsAsCircuitFailure: false`（禁止切备、禁止误计熔断）；
       - `phase === 'POLL'`：`dispatchCategory: 'UPSTREAM_UNKNOWN'`、`retryable: true`、`countsAsCircuitFailure: false`（查单只读幂等，不误杀已受理作业）；
       - `phase === 'DEFAULT'`（同步/流式/多模态）：**保持既有 `retryable: true` / `countsAsCircuitFailure: true` 语义零回归**。

2. **管理员三态裁决 API 与 952 联动闭环**：
   - **路由**：`POST /api/v1/admin/model-gateway/async-jobs/:jobId/resolve-unknown`（挂载于 `apps/api/src/modules/model-gateway/model-gateway.routes.ts` 既有 `/model-gateway` 下），权限守卫为 `admin.model_gateway.manage`，入参经 `ResolveUnknownDispatchCommandSchema` 校验。
   - **执行顺序（在 `model_async_poll:${jobId}` 分布式锁内，防止先终态后释冻失败导致永久卡冻）**：
     - `ATTACH_RECEIPT`：校验 `status IN ('PENDING', 'RUNNING') && phase IN ('SENDING', 'UNKNOWN')`；CAS 写 `status = 'QUEUED'`、`vendorTaskId`、`phase = 'ACCEPTED'`、`manualResolution`，若 `expiresAt < now + 300s` 则顺延至 `now + 300s`，并 `enqueuePollJob(delayMs: 0)`；
     - `CONFIRM_NOT_ACCEPTED`：校验 `phase IN ('SENDING', 'UNKNOWN') && status IN ('PENDING', 'RUNNING', 'TIMEOUT')`；**先**若 `holdId` 非空则调用 `billingPort.releaseConfirmedFailure(jobCtx, holdId, "${job.id}:${attempt}", command.evidenceRef)`（同 `actionId` 幂等，支持 `RELEASED`/`EXPIRED`），**再** CAS 写 `manualResolution`（非终态同步置 `CANCELLED` + `settlement.status = 'RELEASED'`）并归还并发槽；
     - `MANUAL_CLOSE`：校验 `phase IN ('SENDING', 'UNKNOWN')` 或 `lateOutcome != null`；**先**按 `releaseHold === true` 调 `releaseConfirmedFailure`（或 `false` 调 `markInterrupted`），**再** CAS 写 `manualResolution`（非终态同步置 `FAILED`）并归还并发槽。
   - **自动联动 952 `recovery_cases` 与审计（`model-gateway-observability.helpers.ts`）**：
     - 裁决成功后，在目标租户事务内查询 `objectId = jobId` 且 `kind IN ('MODEL_ASYNC_DISPATCH_UNKNOWN', 'MODEL_ASYNC_LATE_SUCCESS')` 且 `status IN ('OPEN', 'ASSIGNED')` 的案件，自动调用 `recoveryRepository.command(tx, tenantId, { caseId, round, revision, action: 'REQUEST_REVIEW', evidenceRef: command.evidenceRef, idempotencyKey: "resolve:${jobId}:${command.action}:${command.evidenceRef}" }, ctx.userId)`；
     - 写入管理端审计 `auditRepository.append`（`action: 'model_gateway.async_job.resolve_unknown'`，含 `beforeSnapshot` / `afterSnapshot`）。

### 2.2 配置变更

无新增环境变量。`packages/model-runtime/src/core/async-job-helpers.ts` 新增常量（`AsyncEngineDeps` 支持可选覆盖 `receiptPersistRetryDelaysMs` 供测试注入短延迟）：
- `DEFAULT_RECEIPT_PERSIST_RETRY_DELAYS_MS = [100, 300, 600]`
- `RECEIPT_CACHE_EXTRA_TTL_SEC = 300`

### 2.3 分模块详细设计

- **`@lingshu/shared`**：新增 `external-operation.ts`（5 态/三态/通用结算/泛型信封/裁决 Schema）；`tenant.ts` 新增 `RedisKeys.externalOperationReceipt`；`index.ts` 导出。
- **`@lingshu/db`**：新增 `migrations/0049_model_async_recovery_index.sql`；`schema/model-runtime.ts` 扩展 `ModelAsyncDispatchState`；`model-async-job.repository.ts` 新增 `saveProgressPatchPlatform`、`recordLateOutcome(tx: TenantTx, tenantId, ...)`、`resolveUnknownDispatchPlatform`；`recovery-audit.repository.ts` 新增 `MODEL_ASYNC_DISPATCH_UNKNOWN`（覆盖 `SENDING/UNKNOWN/NULL`）与 `MODEL_ASYNC_LATE_SUCCESS` 扫描及 `tenantWhere` 复核；`recovery.repository.ts` 新增按 `(tenantId, objectId, kinds)` 查找未闭案件方法供裁决联动 `REQUEST_REVIEW`。
- **`@lingshu/model-runtime`**：升级 `error-classifier.ts`、`model-billing.adapter.ts`、`async-job-engine.ts`、`async-dispatch.ts`、`async-job-helpers.ts`、`types.ts`、`index.ts`。
- **`apps/api`**：`model-gateway.routes.ts` & `model-gateway-observability.helpers.ts` 新增 `POST /model-gateway/async-jobs/:jobId/resolve-unknown`；`model-runtime-webhook.routes.ts` 增加终态/已有 `lateOutcome` 200 短路。
- **工程防复发（FR-07）**：
  - 更新 `.agents/rules/09-state-machine-recovery.md`；
  - `scripts/constraints/governance.mjs` 新增 **门禁 `E1`**（3 条纯 AST 精确规则、0 误报）并在 `scripts/constraints/governance.test.mjs` 补正反例单测：
    1. `packages/model-runtime/src/domain/error-classifier.ts` 中 `LOCAL_PERSISTENCE_FAILURE` 与 `phase === 'DISPATCH'` 未知异常返回字面量禁止 `countsAsCircuitFailure: true`；
    2. `packages/db/src/repositories/model-async-job.repository.ts` 中 `transitionStatusPlatform` 对 `CANCELLED` / `PENDING->FAILED` 必须保留 `phase in ('READY', 'REJECTED')` 守卫；
    3. `packages/model-runtime/src/core/async-job-engine.ts` 与 `async-dispatch.ts`（除 `safeReleaseHold` 定义外）禁止裸调 `billingPort.releaseHold`。

---

### 2.4 供评审的代码设计（for review check）

> 以下为修订后的设计示意片段（尚未写入源码），所有首轮评审指出的竞态、协议分流与释冻顺序问题已完整闭环。

#### 片段 1：提交后 PG 写 `QUEUED` 失败的暂存、短重试与并发恢复识别（`async-job-engine.ts`）

```ts
async function persistAcceptedReceiptWithRecovery(
  deps: AsyncEngineDeps,
  envelope: ExternalOperationReceiptEnvelope<ModelAsyncReceiptPayload>,
  state: ModelAsyncDispatchState,
  attempts: readonly ModelAttemptTrace[],
  maxLifetimeSec: number,
  initialDelayMs: number,
): Promise<ModelAsyncJobRow | null> {
  const receiptKey = RedisKeys.externalOperationReceipt(
    envelope.tenantId as TenantId, envelope.operationId, envelope.claimId,
  );
  const ttlSec = maxLifetimeSec + RECEIPT_CACHE_EXTRA_TTL_SEC;
  const retryDelays = deps.receiptPersistRetryDelaysMs ?? DEFAULT_RECEIPT_PERSIST_RETRY_DELAYS_MS;
  const p = envelope.payload;

  const tryPersistPg = () =>
    withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.transitionStatusPlatform(tx, {
        jobId: envelope.operationId as ModelAsyncJobId,
        expectedStatuses: ['PENDING'],
        expectedClaim: state.claimId,
        nextStatus: 'QUEUED',
        patch: {
          dispatchState: { ...state, phase: 'ACCEPTED', receiptRef: envelope.receiptRef },
          providerId: p.providerId, modelKey: p.modelKey, protocol: p.protocol as ModelWireProtocol,
          vendorTaskId: envelope.receiptRef, billingMode: p.billingMode as ModelBillingMode,
          holdId: p.holdId, freeOnFailure: p.freeOnFailure, billingMultiplierBps: p.billingMultiplierBps,
          nextPollAt: new Date(Date.now() + initialDelayMs),
          fallbackTraceJson: [...attempts, { attempt: envelope.attempt, modelKey: p.modelKey, protocol: p.protocol, status: 'SUCCEEDED' }],
          billingSummaryJson: p.estimatedPoints !== undefined ? { estimatedPoints: p.estimatedPoints } : null,
        },
      }),
    );

  try {
    return await tryPersistPg();
  } catch (firstErr) {
    await deps.redis.set(receiptKey, JSON.stringify(envelope), 'EX', ttlSec).catch((redisErr) => {
      deps.logger.error({ err: redisErr, jobId: envelope.operationId, claimId: envelope.claimId }, '回执写入 Redis 暂存箱失败');
    });

    for (const delayMs of retryDelays) {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      try {
        const recovered = await tryPersistPg();
        if (recovered) {
          await deps.redis.del(receiptKey).catch(() => undefined);
          return recovered;
        }
        // 可能已被巡检并发恢复为 QUEUED/RUNNING/SUCCEEDED：复查避免误抛 409
        const latest = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAsyncJobRepository.findByIdPlatform(tx, envelope.operationId as ModelAsyncJobId),
        );
        if (latest && latest.vendorTaskId === envelope.receiptRef && latest.status !== 'PENDING') {
          await deps.redis.del(receiptKey).catch(() => undefined);
          return latest;
        }
      } catch {
        // 继续下一次短重试
      }
    }
    throw firstErr;
  }
}
```

#### 片段 2：巡检加锁拾取恢复（`async-job-engine.ts` + `async-dispatch.ts`）

```ts
// reconcileStaleAsyncJobs 分支 2a：与分支 1 相同严格锁序 model_async_reconcile -> model_async_poll:${job.id}
for (const job of unresolved) {
  await lock.checkpoint('remote');
  const poll = await deps.redisLock.acquire({
    target: { scope: 'system', resource: `model_async_poll:${job.id}` },
    ttlMs: 60_000, autoRenew: true, waitTimeoutMs: 0,
  });
  if (!poll) continue;
  try {
    const current = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelAsyncJobRepository.findByIdPlatform(tx, job.id as ModelAsyncJobId));
    if (!current || current.status !== 'PENDING') continue;
    await Promise.all([lock.checkpoint('remote'), poll.checkpoint('remote')]);
    await recoverUnresolvedDispatch(deps, current);
  } catch (err) {
    deps.logger.warn({ err, jobId: job.id }, '单条未知派发恢复异常，已隔离继续批次');
  } finally {
    await poll.release().catch(() => undefined);
  }
}
```

---

## 3. 风险评估与测试可信度（T6 真机验证设计）

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| R1：已绑定 `modelDispatch` 的 Hold 被 995 `pendingFee` 静默拦截 | AC-04 切备或 AC-07 裁决释放冻结静默返回 `HELD` | 全链路强制走 `releaseConfirmedFailure` + 兼容 `EXPIRED` + 先释冻再终态 | T6 断言 `credit_holds.status === 'RELEASED'` 与 `held_points` 回落 |
| R2：`deferred` 协议在 `settleCommit` 后写 `settlement` 失败 | 陷入无限重入至 `TIMEOUT` 且已扣费 | 转存后即落 `TRANSFERRING(TRANSFERRED)`，重跑直接跳过外调/转存 | T6 构造 `image_openai` 故障注入断言不死循环且扣费流水 = 1 |
| R3：`error-classifier` 改动回归同步/流式/查单 | 同步切备失效或查单瞬断误杀在途作业 | 按 `phase` 分流，`DEFAULT` 保持既有语义，`POLL` 扩展传输瞬断正则 | 全量运行 `@lingshu/model-runtime` 既有单测 + T6 |

### T6 真机 PG+Redis 集成测试故障注入与零残留清单（AC-01 ~ AC-08）

- **受控故障注入方式（零真实付费外调、真实 PG 16 + Redis 7）**：
  - 使用协议驱动测试桩（stub `imageDriver` / `videoDriver`）模拟上游返回 `vendorTaskId`、HTTP 429 明确拒绝、网络超时回包丢失及迟到成功；
  - 使用 `vi.spyOn(modelAsyncJobRepository, 'transitionStatusPlatform')` 对指定 `(jobId, nextStatus)` 精准注入真实 PostgreSQL SQLSTATE 错误（如 `Object.assign(new Error('connection terminated'), { code: '08006' })`），断言后立即 `mockRestore()`，确保后续巡检恢复与重试全链路走真实 PG；
  - 测试中注入 `receiptPersistRetryDelaysMs: [10, 20]` 加速重试验证。
- **必测反例增补**：① `UNKNOWN` 裁决释放 Hold 后查 `credit_holds.status === 'RELEASED'`；② `image_openai` 延迟同步协议 `settleCommit` 后写 `settlement` 失败重跑不死循环且流水 = 1；③ `reconcile` 与 `submit`/`poll` 并发锁互斥且不误抛 409。
- **`afterAll/finally` 零残留精确清理（严禁 `FLUSHDB/FLUSHALL`，遵守门禁 `S1`）**：
  - **PG（按测试唯一 `tenantId` / `providerId` / `modelKey` 精确删除）**：`recovery_events`、`recovery_cases`、`audit_logs`、`model_invocation_logs`、`model_async_jobs`、`credit_ledger`、`credit_holds`、`credit_wallets`、`model_routing_profiles`、`model_assets`、`model_providers`、`tenants`；
  - **Redis（按唯一测试键精确 `DEL`）**：`ls:{tenantId}:ext_op:receipt:*`、`ls:{tenantId}:model_runtime:conc:*`、`ls:{tenantId}:credit:avail`、`ls:sys:model_runtime:cb:{testModelKey}`、以及涉及的 `model_async_poll:{jobId}` 锁键。

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 存量 `model_async_jobs` 行（无 `settlement`/`lateOutcome`/`manualResolution`） | 100% 兼容，所有新增 JSONB 字段可选，0049 为 `CREATE INDEX IF NOT EXISTS` | 无 breaking change | 先跑 0049 迁移再常规发布 |
| 既有 `classifyProviderError(err, signal)` 调用方 | 100% 兼容，第 3 参数 `phase` 默认 `'DEFAULT'` 保持原语义 | 无 breaking change | 常规发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1 | `@lingshu/shared`（FR-01） | 新增 `packages/shared/src/external-operation.ts`；修改 `packages/shared/src/index.ts`、`packages/shared/src/tenant.ts` | 无 | 精炼跨领域契约、裁决 Schema 与 Redis Key 通过 typecheck |
| T2 | `@lingshu/db`（FR-02/04/06） | 新增 `packages/db/migrations/0049_model_async_recovery_index.sql`；修改 `schema/model-runtime.ts`、`repositories/model-async-job.repository.ts`、`repositories/recovery-audit.repository.ts`、`repositories/recovery.repository.ts` | T1 | 稀疏部分索引、租户侧 `recordLateOutcome`、受控裁决仓储、2 类扫描与 `tenantWhere` 复核 |
| T3 | `@lingshu/model-runtime`（FR-02~06） | 修改 `domain/error-classifier.ts`、`adapters/model-billing.adapter.ts`、`core/async-job-engine.ts`、`core/async-dispatch.ts`、`core/async-job-helpers.ts`、`types.ts`、`index.ts` | T1, T2 | 按阶段错误分类、`releaseConfirmedFailure` 修复、暂存自愈、`TRANSFERRED`+独立结算短路、迟到只读留证、管理员三态裁决 |
| T4 | `apps/api` & `apps/job-worker`（FR-05/06） | 修改 `apps/api/src/modules/model-gateway/model-gateway.routes.ts`、`model-gateway-observability.helpers.ts`、`model-runtime-webhook.routes.ts` | T3 | `POST /api/v1/admin/model-gateway/async-jobs/:jobId/resolve-unknown`（权限+自动 `REQUEST_REVIEW`+审计）与 Webhook 终态短路 |
| T5 | 规则与静态门禁（FR-07） | 修改 `.agents/rules/09-state-machine-recovery.md`、`scripts/constraints/governance.mjs`、`scripts/constraints/governance.test.mjs` | T3 | 门禁 `E1`（3 条精确 AST 规则）生效且 `pnpm check:constraints` 全绿 |
| T6 | 真机 PG+Redis 回归测试（AC-01~10） | 新增 `apps/api/src/modules/model-gateway/external-operation-recovery.pg-redis.integration.test.ts` 及 D18/D23 回归测试 | T1 ~ T5, T7, T8 | 覆盖 AC-01~10 与全部 P0 反例，真机 PG+Redis 全通过、零残留 |
| T7 | `@lingshu/kb`（FR-08 / D18） | 修改 `packages/kb/src/services/kb-ingest.pipeline.ts` | 无 | `REJECTED_UNSAFE` 分支同事务 `saveHoldMeteringSnapshot`、保留 `activeHoldId`、独立 `try/catch` 结算并设置 `rejectedSettling/published` 守卫防止外层 `catch` 覆写 `FAILED` 与释放 Hold |
| T8 | `@lingshu/capability-hub`（FR-09 / D23） | 修改 `packages/capability-hub/src/services/oauth21.service.ts` | 无 | `buildAuthorizeUrl` 校验 `authReq.connectorId === input.connectorId`；`handleOAuthCallback` 校验 `grantedScopes` 覆盖 `authReq.requestedScopes`；`completeApiKeyAuthRequest` 校验有效凭证已存在 |

---

## 6. 本批次技术债清零核对清单（FR-07 交付物）

| 编号 | 业务域 / 现状代码位置 | 状态 | 说明 |
| --- | --- | --- | --- |
| D10 | `packages/model-runtime/src/core/async-job-engine.ts`、`async-dispatch.ts`、`domain/error-classifier.ts` | **937 本次清零** | 5 态公共契约、Redis 回执暂存自愈、按 `phase` 错误分类、独立结算防双扣、迟到留证、952 人工三态裁决 + 门禁 `E1` |
| D12 | `packages/kb/src/services/kb-ingest.pipeline.ts`、`apps/job-worker/src/handlers/kb-handlers.ts` | **已在 941 结清** | 已落地 `kbReplayRepository` + `loadReplayableIngestPayload` + 门禁 `Q5`，缺输入直接 `KB_DOCUMENT_SOURCE_MISSING` 失败不覆写旧版 |
| D18 | `packages/kb/src/services/kb-ingest.pipeline.ts`（`REJECTED_UNSAFE`） | **937 本次清零（T7）** | 复用 `READY` 分支独立结算模式，结算异常保留 `REJECTED_UNSAFE` 与 `activeHoldId` |
| D23 | `packages/capability-hub/src/services/oauth21.service.ts` | **937 本次清零（T8）** | 补齐连接器匹配、Scope 覆盖、凭证存在性三处校验 |
| 其余外部调用 | 支付/退款、企业认证 KYB、`connector_write_dispatch` | **已在 952 闭环** | 无未清理一致性技术债，保持稳定不再无意义重构 |
