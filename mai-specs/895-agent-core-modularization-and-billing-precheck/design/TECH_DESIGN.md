# Agent 核心大文件模块化拆分与下游计费前置性治理 技术方案

> Feature：895 | 有效需求来源：[spec/PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`d4055a9` | 状态：已评审通过（4 P0 / 5 P1 / 3 P2 全闭环）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本技术方案严格对齐 [spec/PRD.md](../spec/PRD.md) 的 **FR-01 ~ FR-06**、**BR-01 ~ BR-04**、**NFR-01 ~ NFR-03** 与 **AC-01 ~ AC-06**，无新增物理表、无 DB 迁移 SQL，对外 API 与导出符号 100% 向后兼容。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零穿仓、零 Hold 泄漏、失败零误扣（FR-01 ~ FR-03）**：
  - `legal`、`geo`、`viral` 所有涉及外部网络 I/O（COS 下载、联网搜索、LLM、外部 MCP）的扣费路径，一律先基于完整 `TenantContext` 执行 `getSpendableSummary`（含 `FROZEN` 与退款暂停桶校验），再落地真实 Hold，再进入统一 `try/catch` 释放保护。
  - 外部 AI 调用移出 DB 事务，禁止在 PG 事务持锁期间发远程 LLM 请求；AI 失败降级兜底时不扣全额积分。
- **权限与交互微调（FR-04 ~ FR-05）**：
  - `viral_submit_or_publish` 补齐 `delegatable: true`，对齐 `ROLE_PERMISSIONS.store_operator` 规则。
  - `HitlApprovalCard` 409 并发冲突不抛红错，改中性同步态提示并静默刷新会话快照（遵循 `lingshu-ui-ux` 零紫色、语义 Token、`@lingshu/ui` 复用与 `web-design-guidelines` 离线逐行审计）。
- **高内聚零循环拆分（FR-06）**：
  - 仅拆分 4 个超千行核心文件（`worker-app.ts`、`agent-session-snapshot.service.ts`、`agent-hitl.service.ts`、`tool-plane.ts`），主文件与各子模块严格单向依赖（主文件 → 子模块，子模块间无环），100% 保留原有 `export` 签名与行为。

### 1.2 整体架构与依赖方向

```mermaid
flowchart TD
    subgraph Worker["apps/agent-worker/src"]
        WA["worker-app.ts (~150行)"] --> W1["wiring/infra-and-org.wiring.ts"]
        WA --> W2["wiring/geo-domain.wiring.ts"]
        WA --> W3["wiring/viral-domain.wiring.ts"]
        WA --> W4["wiring/wecom-domain.wiring.ts"]
        WA --> W5["wiring/map-and-legal.wiring.ts"]
        WA --> W6["wiring/runtime-and-server.wiring.ts"]
    end

    subgraph ApiSnapshot["apps/api/src/modules/agent (Snapshot)"]
        SS["agent-session-snapshot.service.ts (~340行)"] --> S1["agent-kb-citation-projection.helpers.ts"]
        SS --> S2["agent-card-state-projection.helpers.ts"]
        SS --> S3["agent-sse-frame-mapper.helpers.ts"]
        SS --> S4["agent-window-attachments.helpers.ts"]
        S3 --> S1
        S3 --> S2
    end

    subgraph ApiHitl["apps/api/src/modules/agent (HITL)"]
        HS["agent-hitl.service.ts (~340行)"] --> H1["agent-hitl-query.helpers.ts"]
        HS --> H2["agent-hitl-temp-hire.helpers.ts"]
        HS --> H3["agent-hitl-edit-validator.helpers.ts"]
        HS --> H4["agent-hitl-card-events.helpers.ts"]
    end

    subgraph RuntimeTP["packages/agent-runtime/src/core"]
        TP["tool-plane.ts (~330行)"] --> T1["tool-plane.outcomes.ts"]
        TP --> T2["tool-plane.gates.ts"]
        TP --> T3["tool-plane.execution.ts"]
        T2 --> T1
        T3 --> T1
    end
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 |
| --- | --- | --- | --- |
| D-1：`geo-probe` `CLOUD_LIGHT` 真实 Hold 接入方式 | 在 `GeoCreditDeductPort` 新增可选 `reserveCloudProbeHold` / `settleCloudProbeHold` / `releaseCloudProbeHold`，由 `createGeoMeteringCreditAdapter` 委托 `meteringService.estimateAndHold`/`settleCommit`/`releaseHold`；`geo-probe.service.ts` 在搜索前 Hold，完成后按实际成功搜索词数结算（0 词成功或异常 100% 释放），未装配 Hold 能力时降级旧 `chargeCloudProbePoints` 保持单测兼容 | 备选：强制修改所有既有 `GeoCreditDeductPort` mock。采用可选方法 + 真实适配器全实现，既保证生产 100% Hold 又零破坏既有单测 | 已确认 |
| D-2：`viral-draft` 外部 AI 失败兜底时的计费口径 | 仅当 `deps.contentAi` 存在且调用抛出异常（被捕获返回失败标记）时，认为本次 AI 拆解/生成失败：若未配置 `contentAi`（纯模板模式或单测）仍按既有行为；若配置了 `contentAi` 且调用失败（`feedAndDeconstruct` 失败或 `generateDrafts` 所有平台 AI 均失败），释放 Hold（0 扣分），避免“AI 挂了给硬编码兜底还扣全额积分” | 备选：AI 失败直接抛 503 中断用户流程。为兼容已有降级可用性，允许返回兜底草稿但必须释放 Hold 0 扣分（`retryDeconstructTask` 若 AI 失败则释放 Hold 并保持原状态不扣分） | 已确认 |
| D-3：`HitlApprovalCard` 409 冲突传递机制 | `useWorkbenchController.decideApproval` 捕获 409 后不再 `throw err`，改为返回 `{ preferenceCreatedId: null, conflictSynced: true }` 并触发 `refreshSessionDetail`；`HitlApprovalCard` 识别 `result?.conflictSynced` 后切入 `syncingConflict` 中性提示态（禁用按钮），等待快照返回后自动收敛 | 备选：在 `HitlApprovalCard` catch 里判断 `httpStatus === 409`。由 Controller 返回结构化 `conflictSynced: true` 可避免未捕获 Promise rejection 噪声与全局错误边界误触发 | 已确认 |
| D-4：4 个核心大文件拆分边界 | 严格按高内聚业务区块拆到同目录 `*.helpers.ts` / `tool-plane.*.ts` / `wiring/*.wiring.ts`，不新建抽象框架或 DI 容器，原文件 re-export 所有既有导出符号 | 备选：顺手拆分另外 4 个 700~980 行文件。遵循 MVP 与 PRD 范围，避免单次变更面失控 | 已确认 |

---

## 2. 详细设计方案

### 2.1 下游计费前置性与 Hold 保护修复（FR-01 ~ FR-03）

#### 2.1.1 `legal` 域（FR-01）
1. **`packages/core-domains/src/legal/services/legal-authority.service.ts`**：
   - `createLegalAuthorityService` 新增可选依赖 `readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>`（与 `contract-diff.service.ts:52` 及 `LegalApiModuleDeps.creditQuery` 保持类型一致）。
   - 在 `invokePkulaw` 入口最前置调用 `await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1)`，早于 `deps.invoker.invoke(...)`（避免先解析凭据/查缓存/调外部 MCP）。
   - 在全部 4 处生产装配点显式注入 `creditQuery`：
     1. `apps/api/src/modules/legal/legal.module.ts`
     2. `apps/agent-worker/src/wiring/map-and-legal.wiring.ts`
     3. `apps/job-worker/src/worker-app.ts`（`LEGAL_CONTRACT_REVIEW`）
     4. `apps/job-worker/src/worker-app.ts`（`LEGAL_AWAITING_CONFIRM_TIMEOUT`）
2. **`packages/core-domains/src/legal/services/contract-diff.service.ts`**：
   - 在 `createDiff` 中，将 `await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1)` 提前至 `if (input.v1SourceReviewId) ... else if (input.v1FileIds?.[0] && deps.fileStorage)` 之前（紧跟函数入口，位于任何 COS 下载与文档解析之前）。

#### 2.1.2 `geo` 域（FR-02）
1. **`packages/core-domains/src/geo/ports.ts` & `adapters.ts`**：
   - `GeoCreditDeductPort` 扩展可选三方法（精准对齐 `MeteringService` 签名）：
     - `reserveCloudProbeHold?(ctx, input: { keywordCount: number; idempotencyKey: string }): Promise<{ holdId: string | null; estimatedPoints: number }>`
     - `settleCloudProbeHold?(ctx, input: { holdId: string; keywordCount: number }): Promise<void>`（幂等由 `holdId` 保证，不传冗余 `idempotencyKey`）
     - `releaseCloudProbeHold?(ctx, input: { holdId: string; reason: string }): Promise<void>`（底层传 `failureReason: input.reason, forceCancel: true` 防止 `freeOnFailure: false` 抛 409 泄漏 Hold）
   - `createGeoMeteringCreditAdapter` 依赖中 `estimateAndHold` / `settleCommit` / `releaseHold` 设为可选（兼容仅 mock `meterAndConsume` 的旧单测），真实装配全部注入并实现上述三方法（`PLATFORM_ABSORBED` 返回 `{ holdId: null, estimatedPoints: 0 }`）。
2. **`packages/core-domains/src/geo/services/geo-probe.service.ts`**：
   - `coldStartDiagnose` 与 `triggerProbe` 的 `CLOUD_LIGHT` 分支：
     - 仅在 `sub.planCode !== 'TRIAL'`（避开体验版免费首诊）且事务内幂等重放判定 `!deduped` 拿到真实 `run.id` 与实际关键词数之后、进入 `cloudSearch.searchPublicAnswers` 循环之前，创建真实 Hold。
     - 将外部搜索循环与 DB 落库完整包裹在 `try/catch` 中，维护 `let holdSettled = false`：
       - 若成功且实际完成探测词数 > 0，调用 `settleCloudProbeHold`（按实际成功词数结算）并置 `holdSettled = true`；
       - 若外部搜索全部失败（成功词数 === 0），调用 `releaseCloudProbeHold` 释冻并置 `holdSettled = true`；
       - 若中途抛异常，闭合 `probe_run`/`probe_results` 为 `FAILED` 且在 `!holdSettled` 时 100% 释放 Hold。
3. **`packages/core-domains/src/geo/services/geo-syndicate.service.ts`**：
   - L81-83：`await deps.creditPrecheck.assertSufficientPoints(ctx, SYNDICATE_DRAFT_POINTS)`（由 `ctx.tenantId` 改为完整 `ctx`，确保校验 `FROZEN` 与退款暂停桶）。

#### 2.1.3 `viral` 域（FR-03）
1. **统一 `createViralCreditGateAdapter`（覆盖 `apps/api` 与 `apps/agent-worker` 双入口）**：
   - 在 `packages/core-domains/src/viral/adapters.ts` 抽取公共 `createViralCreditGateAdapter(creditQueryPort)`：调用 `creditQueryPort.getSpendableSummary(ctx)`，若 `status === 'FROZEN'` 抛 403 `CREDIT_ACCOUNT_FROZEN`，否则返回 `spendableNetAvailablePoints`。
   - 在 `apps/api/src/modules/viral/viral.module.ts` 与 `apps/agent-worker/src/wiring/viral-domain.wiring.ts` 统一复用（同时在 `map-and-legal.wiring.ts` 顺手将 `mapPackDeps.creditPrecheck` 对齐为 `getSpendableSummary`）。
2. **`packages/core-domains/src/viral/services/viral-draft.service.ts`**：
   - 全部 Hold 路径引入 `let holdHandled = false` 布尔守卫，确保单次执行最多只调用一次 `settleHold` 或 `releaseHold`。
   - **`feedAndDeconstruct`**：
     - 将 `reserveHold` 之后的全部逻辑（`contentAi.deconstructReference`、标题构造、DB 事务落库）整体移入同一 `try/catch` 块内，消除 Hold 泄漏窗口。
     - 若配置了 `contentAi.deconstructReference` 且调用抛错（`aiFailed = true`），落库兜底后调用 `releaseHold(..., 'AI_DECONSTRUCT_FAILED')`（0 扣分），不吞错扣全额。
   - **`generateDrafts`**：
     - 拆分为：短只读事务 1（查 `task` + 撤权 + 选材）→ 事务外执行 `contentAi.generatePlatformDraft` 与 `deps.compliance.checkFields` → 短写事务 2（再次校验 `task` 存在性与 `assertActorAndTenantActiveInTx` 后落库）。
     - 若配置了 `contentAi.generatePlatformDraft` 且全部平台 AI 均失败，则 `releaseHold(..., 'AI_GENERATE_FAILED')`（0 扣分）。
   - **`prepareRenderJob`**：
     - Hold 创建后立即用 `try/catch` 包裹落库事务；若 `!created && hold?.holdId && job.holdId !== hold.holdId` 则释放多余 Hold；在 `catch` 释放前先查库 `findRenderJobByIdempotencyKey` 确认该 `holdId` 未被并发获胜者绑定，防止误释放获胜者 Hold。
   - **`retryDeconstructTask`**：
     - 扩展签名 `retryDeconstructTask(ctx, taskId, opts?: { readonly idempotencyKey?: string })`（`viral.routes.ts` 支持透传请求头 `idempotency-key`；未传时生成独立 `attemptKey = IdFactory.trace()`，确保同一任务多次重试不会撞旧 Hold 终态）。
     - 流程：短只读事务查 `task` 与撤权 → 最前置只读余额预检（`viral.deconstruct`）→ 执行前真实 Hold → 事务外调 `contentAi.deconstructReference` → AI 成功则短写事务更新任务并 `settleHold`，AI 失败或异常则 `releaseHold`（0 扣分）。

---

### 2.2 权限与交互修复（FR-04 ~ FR-05）

1. **`apps/agent-worker/src/system-packs/sys-viral.pack.ts`**（FR-04）：
   - `viral_submit_or_publish` 的 `ToolSpec` 增补 `delegatable: true`（同时保留 `requiredPermission: 'content.publish'`、`hitlLevel: 'L2_INLINE_CONFIRM'`、`isWriteExternal: true`、`recoveryPolicy: 'MANUAL_RECONCILE'`）。
2. **`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`、`packages/ui/src/ai/liquid-action-button.tsx` & `packages/ui/src/ai/hitl-approval-card.tsx`**（FR-05）：
   - `liquid-action-button.tsx`：`LiquidActionHostAdapter.onHitlDecide` 返回类型扩展可选 `readonly conflictSynced?: boolean`。
   - `useWorkbenchController.ts`：409 分支记录 `resolvedApprovalsRef`、触发 `refreshSessionDetail`，并返回 `{ preferenceCreatedId: null, conflictSynced: true }`，不再 `throw err`。
   - `hitl-approval-card.tsx`：新增 `conflictSyncing` 本地态；当 `dispatch` 返回 `result?.conflictSynced` 时，清空 `errorMessage`、切回 `preview` 态、置 `conflictSyncing = true`、将 `conflictSyncing` 纳入 `isActionDisabled` 禁用全部提交/微调/驳回按钮（兼容默认与 `plain` 两种渲染形态），并以合法语义 Token（`bg-surface-subtle text-content-muted border border-hairline`）渲染「该审批已被其他成员处理，正在同步最新状态…」（`role="status"` `aria-live="polite"`），待外部 `resolved` prop 回流后自动收敛为 `converged`。

---

### 2.3 4 个核心大文件模块化拆分（FR-06）

> 单向依赖约束：`apps/agent-worker/src/wiring/*.wiring.ts` 由 `worker-app.ts` 按拓扑顺序注入共享上下文，**禁止 `wiring/*` 互相引用**；`agent-hitl-*.helpers.ts` 仅允许单向依赖既有 `agent-hitl.helpers.ts` / `agent-projection.helpers.ts`，严禁反向依赖主服务；4 个主文件 100% re-export 原有导出符号。

| 主文件 | 当前行数 | 目标行数 | 新增子模块 | 关键去重 / 清理点 |
| --- | --- | --- | --- | --- |
| `apps/agent-worker/src/worker-app.ts` | 1954 | ~160 | `wiring/infra-and-org.wiring.ts`<br>`wiring/geo-domain.wiring.ts`<br>`wiring/viral-domain.wiring.ts`<br>`wiring/wecom-domain.wiring.ts`<br>`wiring/map-and-legal.wiring.ts`<br>`wiring/runtime-and-server.wiring.ts` | 复用 `createViralCreditGateAdapter`、注入 `legalAuthorityService.creditQuery` 并顺手对齐 `mapPackDeps.creditPrecheck` |
| `apps/api/src/modules/agent/agent-session-snapshot.service.ts` | 1489 | ~350 | `agent-kb-citation-projection.helpers.ts`<br>`agent-card-state-projection.helpers.ts`<br>`agent-sse-frame-mapper.helpers.ts`<br>`agent-window-attachments.helpers.ts` | 抽离 `resolveKbCitationAccessWithPlatformFallback` 消除两处重复的平台共享库权限补查 |
| `apps/api/src/modules/agent/agent-hitl.service.ts` | 1181 | ~340 | `agent-hitl-query.helpers.ts`<br>`agent-hitl-temp-hire.helpers.ts`<br>`agent-hitl-edit-validator.helpers.ts`<br>`agent-hitl-card-events.helpers.ts` | 抽离 `toViralHitlApprovalViewDto` 消除两处重复追爆 DTO 拼装；`decideApproval` 主函数缩至 ≤ 180 行 |
| `packages/agent-runtime/src/core/tool-plane.ts` | 1051 | ~330 | `tool-plane.outcomes.ts`<br>`tool-plane.gates.ts`<br>`tool-plane.execution.ts` | 抽离 `runPrecheckQuotaGate` / `runAuthPreCheckGate` 消除 `executeTool` 与 `executeApprovedTool` 两处重复 |

---

### 2.4 供评审的代码设计（for review check）

> 以下为设计示意片段（未写入生产源码），展示关键不变量与失败释冻分支。

#### 2.4.1 `viral-draft.service.ts` — `prepareRenderJob` Hold 零泄漏与并发幂等释放

```ts
const hold =
  requiredRenderPoints <= 0
    ? null
    : reserveRenderHold
      ? await reserveRenderHold(ctx, {
          estimatedPoints: requiredRenderPoints,
          quantity: ESTIMATED_RENDER_POINTS,
          idempotencyKey: `viral_render_hold:${body.idempotencyKey}`,
        })
      : deps.creditSettlement
        ? await deps.creditSettlement.reserveHold(ctx, {
            meterKey: 'viral.video_render',
            estimatedPoints: requiredRenderPoints,
            quantity: ESTIMATED_RENDER_POINTS,
            idempotencyKey: `viral_render_hold:${body.idempotencyKey}`,
          })
        : null;

try {
  const { job, created } = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    viralRepository.createRenderJobIdempotent(tx, ctx.tenantId, { /* ... */ }),
  );
  // 并发竞争命中既有记录且未消费本次新建 Hold（不同 holdId）时，安全释放本次多余 Hold
  if (!created && hold?.holdId && job.holdId !== hold.holdId && deps.creditSettlement) {
    await deps.creditSettlement
      .releaseHold(ctx, { holdId: hold.holdId, reason: 'IDEMPOTENT_REPLAY_DUPLICATE_HOLD' })
      .catch(() => {});
  }
  return { job, draft, created };
} catch (err) {
  if (hold?.holdId && deps.creditSettlement) {
    await deps.creditSettlement
      .releaseHold(ctx, { holdId: hold.holdId, reason: 'RENDER_JOB_PERSIST_FAILED' })
      .catch(() => {});
  }
  throw err;
}
```

#### 2.4.2 `geo-probe.service.ts` — `CLOUD_LIGHT` 执行前真实 Hold 与 0 词/异常释放

```ts
let cloudHoldId: string | null = null;
if (estimatedPoints > 0 && deps.creditDeduct.reserveCloudProbeHold) {
  const held = await deps.creditDeduct.reserveCloudProbeHold(ctx, {
    keywordCount: keywords.length,
    idempotencyKey: `geo_cloud_hold:${probeId}`,
  });
  cloudHoldId = held.holdId;
}

let settled = false;
try {
  // 执行 cloudSearch.searchPublicAnswers + 落库 ...
  const chargedCount = succeededKeywordCount;
  if (cloudHoldId && deps.creditDeduct.settleCloudProbeHold && deps.creditDeduct.releaseCloudProbeHold) {
    if (chargedCount > 0) {
      await deps.creditDeduct.settleCloudProbeHold(ctx, {
        holdId: cloudHoldId,
        keywordCount: chargedCount,
        idempotencyKey: `geo_cloud_settle:${probeId}`,
      });
    } else {
      await deps.creditDeduct.releaseCloudProbeHold(ctx, {
        holdId: cloudHoldId,
        reason: 'CLOUD_PROBE_ZERO_RESULTS',
      });
    }
    settled = true;
  } else if (chargedCount > 0) {
    await deps.creditDeduct.chargeCloudProbePoints(ctx, {
      keywordCount: chargedCount,
      idempotencyKey: `geo_cloud_charge:${probeId}`,
    });
  }
} catch (err) {
  if (cloudHoldId && !settled && deps.creditDeduct.releaseCloudProbeHold) {
    await deps.creditDeduct
      .releaseCloudProbeHold(ctx, { holdId: cloudHoldId, reason: 'CLOUD_PROBE_FAILED' })
      .catch(() => {});
  }
  throw err;
}
```

#### 2.4.3 `HitlApprovalCard` — 409 冲突中性同步态（无红错闪现）

```tsx
const result = (await dispatch({
  kind: 'HITL_DECISION',
  approvalId,
  decision,
  /* ... */
})) as { readonly preferenceCreatedId?: string | null; readonly conflictSynced?: boolean } | undefined;

if (result?.conflictSynced) {
  setErrorMessage(null);
  setConflictSyncing(true);
  return;
}
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 4 个核心大文件拆分引入循环依赖或遗漏导出符号 | 编译失败或下游测试 import 报错 | 严格遵守单向依赖图（见 1.2），主文件保留全部既有 `export`；每拆完一个模块立刻运行对应包 `typecheck` + 单测 | 全量受影响包 `typecheck` & `build` + `pnpm check:constraints` |
| `viral-draft` 外部 AI 移出事务后，并发修改任务状态 | 极小概率并发重拆覆盖 | 短事务内再次校验 `task` 存在性与权限；幂等键按任务/请求隔离 | `viral` 单测 + 真机 PG/Redis 集成测试 |
| `legal-authority` 注入 `creditQuery` 在部分历史单测中未传 | 历史单测未传 `creditQuery` 时不应空指针 | `creditQuery` 保持可选，且 `assertLegalPrecheckCredits` 内部已对 `undefined` 安全返回；生产全部装配入口强制传入 | `legal` 全量单测 + 装配代码核查 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版 |
| --- | --- | --- | --- |
| API / Agent Worker / Job Worker | 100% 向后兼容；零 DB 迁移、零 REST/SSE/WSS 协议破坏 | 无 | 无需协调停机 |
| `@lingshu/ui` 与 `apps/web-merchant` | `HitlApprovalCard` 仅识别新增可选返回值 `conflictSynced?: boolean`，旧调用方不受影响 | 无 | 正常随仓发布 |

## 5. 任务分解

| 任务 | 关联需求 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| M1：`legal`/`geo`/`viral` 计费最前置与 Hold 保护修复 | FR-01, FR-02, FR-03 | 修改 `legal-authority.service.ts`、`contract-diff.service.ts`、`geo/ports.ts`、`geo/adapters.ts`、`geo-probe.service.ts`、`geo-syndicate.service.ts`、`viral-draft.service.ts` 及各装配点与单测 | 无 | AC-01, AC-02, AC-03 单测与真机集成测试全绿 |
| M2：`viral_submit_or_publish` 权限与 `HitlApprovalCard` 409 中性同步 | FR-04, FR-05 | 修改 `sys-viral.pack.ts`、`useWorkbenchController.ts`、`hitl-approval-card.tsx` 及对应单测 | 无 | AC-04, AC-05 单测全绿 + `web-design-guidelines` 离线审计 0 P0/P1 |
| M3：拆分 `packages/agent-runtime/src/core/tool-plane.ts` | FR-06 | 新增 `tool-plane.{outcomes,gates,execution}.ts`，精简 `tool-plane.ts` | 无 | `tool-plane.ts` ≤ 380 行，`agent-runtime` 构建与测试全绿 |
| M4：拆分 `apps/api/src/modules/agent/agent-session-snapshot.service.ts` 与 `agent-hitl.service.ts` | FR-06 | 新增 8 个同目录 `*.helpers.ts`，精简 2 个主服务文件 | 无 | 两主文件均 ≤ 380 行，`api` 构建与真机测试全绿 |
| M5：拆分 `apps/agent-worker/src/worker-app.ts` | FR-06, FR-03 | 新增 `apps/agent-worker/src/wiring/*.wiring.ts`（6 文件），精简 `worker-app.ts` 并修复 `viralCoreDeps.creditGate` 与注入 `legalAuthorityService.creditQuery` | M1 | `worker-app.ts` ≤ 220 行，`agent-worker` 构建与测试全绿 |
| M6：全仓门禁、代码复评、UI 离线审计与真机回归验收 | AC-01~06 | 跑 `pnpm check:constraints`、受影响包 `typecheck`/`build`、本地真机 PG 16 + Redis 7 集成测试与零残留核查 | M1–M5 | 全部 AC 实证通过，无测试脏数据残留 |
