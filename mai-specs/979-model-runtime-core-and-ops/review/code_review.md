# 979 代码评审报告（Code Review）

> Feature：`979`（全模态模型执行底座核心、对话/视觉/Jev 决策引擎与运营台 v1）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v4，FR-01 ~ FR-18、UI-01 ~ UI-02、BR-01 ~ BR-13、NFR-01 ~ NFR-04、AC-01 ~ AC-08）
> 技术设计依据：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[review/design_review.md](design_review.md)（已复评通过 F-01 ~ F-05）
> 业务测试计划：[test/TEST_PLAN.md](../test/TEST_PLAN.md)
> 评审基线：`HEAD = main@97deb40421440b8f26ad033bccb220a82afb0c28` + 当前工作区（staged: 0，unstaged: 38 files / +735 -405，untracked 源码/测试: 46 files）
> 评审日期：2026-12-07

---

## 1. 总体结论

- **当前复评结论（第 2 轮 + 真机实测闭环，2026-12-07）**：**建议合并**
  - 首轮发现的全部 **1 项 P0（CR-01）与 6 项 P1（CR-02 ~ CR-07）阻断缺陷**均已修复并通过回归单测、L3 门禁与双 UI 门禁复核，同时顺带闭环了 CR-09 与 CR-10。
  - **真机 PG17（`lingshu_app` 非超级用户 FORCE RLS）+ Redis 7 集成测试已实测全绿**：`model-gateway.pg-redis.integration.test.ts`（1/1 通过，355ms，含 NFR-01 P95 ≤ 30ms、SSE CR-01 不误中止、30/180 天清理）与 `compliance.pg-redis.integration.test.ts`（2/2 通过，1069ms，含 980×979 回归与 RLS 隔离）全部通过。
- **首轮评审结论（历史保留）**：修改后重新审查（1 项 P0、6 项 P1、4 项 P2）。

### 第 2 轮复核关闭清单

| 编号 | 级别 | 复核状态 | 关闭依据与验证证据 |
|---|---|---|---|
| **CR-01** | P0 | **已关闭** | [model-gateway.routes.ts#L299-L305](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L299-L305) 已改为监听 `reply.raw.on('close', () => { if (!reply.raw.writableEnded) ac.abort(); })`，消除 POST 请求体读完误中止 SSE。 |
| **CR-02** | P1 | **已关闭** | [app.ts#L196-L200](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L196-L200)、[#L716-L735](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L716-L735) 已导入并注入 `createModelRuntimeSemanticReviewAdapter` 到 `createComplianceGuardService({ semanticReviewPort })`，980 三个 LLM Port 全部接通。 |
| **CR-03** | P1 | **已关闭** | [runtime-pipeline.ts#L109-L210](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/runtime-pipeline.ts#L109-L210) 与 [stream-pipeline.ts#L349-L361](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/stream-pipeline.ts#L349-L361) 已按 BR-06 重排分支并修正 `aborted` 判定；新增回归单测实测通过（15/15）。 |
| **CR-04** | P1 | **已关闭** | `cleanupUnsettledHold` 返回 `FallbackSettlementResult` 并仅在 `finalStatus !== 'SUCCEEDED'` 触发，失败/中止观测日志回填真实 `ledgerId`/`chargedPoints`/`costCnyMicros`；新增回归单测实测通过。 |
| **CR-05** | P1 | **已关闭** | [jev.ts#L83-L181](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/jev.ts#L83-L181) 已用 `addTokenUsage` 累加首次 `logprobs` 尝试与二次降级调用的四维 Token；新增回归单测实测通过。 |
| **CR-06** | P1 | **已关闭** | 已清除 `/llm-gateway` 与 `PricingMeterFormDrawer` 中全部内部需求号与技术黑话（静态检索零命中）；`RoutingProfilesTab` 与 `ProvidersAndModelsTab` 已补齐 `admin.model_gateway.manage` 只读守卫。 |
| **CR-07** | P1 | **已关闭** | `ModelPlaygroundDrawer` 流式输出已补 `aria-live="polite"`；`ProviderDetailDrawer`、`RoutingProfileFormDrawer`、`PricingMeterFormDrawer` 表单控件已逐项补齐 `name`、`autoComplete`、`spellCheck`、`type="url"`、`inputMode="decimal"` 与 `…` 占位符。 |
| **CR-09 / CR-10** | P2 | **已关闭** | `OverviewTab` 已补齐环形图「按调用量 / 按采购成本」切换与策略排行水平条形图，表格行内按钮统一为 `variant="text"` / `variant="danger-outline"`；移除 `_modelRuntimeRepoSqlRef` 死导出；`updateProvider` 返回真实 `modelCount`。 |

### 第 2 轮复验命令记录

| 检查项 | 命令 | 退出码 | 实际观察 |
|---|---|---|---|
| L3 工程与 UI 约束门禁 | `pnpm check:constraints` | `0` | SQL: 13, TS: 509, UI: 229；8/8 UI 规则单测与规范校验全绿 |
| 全仓 TypeScript 类型检查 | `pnpm typecheck` | `0` | 20/20 任务全部通过（含新增真库集成测试文件） |
| 底座与回归单元测试 | `pnpm --filter @lingshu/model-runtime test` | `0` | 2 files / 15 tests 全绿（含 CR-03/CR-04/CR-05 回归用例） |
| 管理端前端测试 | `pnpm --filter @lingshu/web-admin test` | `0` | 9 files / 26 tests 全绿 |
| API 适配器与真库集成测试（`lingshu_app` RLS） | `TEST_DATABASE_URL="postgres://lingshu_app:lingshu_app_dev@127.0.0.1:5432/lingshu_ai" TEST_REDIS_URL="redis://127.0.0.1:6379/0" pnpm --filter @lingshu/api exec vitest run src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts src/modules/compliance/compliance.pg-redis.integration.test.ts` | `0` | 2 files / 3 tests 全绿：`model-gateway`（1/1，355ms，NFR-01 P95 ≤ 30ms 实测达标）+ `compliance`（2/2，1069ms） |

---

## 2. 范围、证据与 AC 覆盖矩阵

### 2.1 审查范围与已执行验证

| 检查项 | 命令 / 范围 | 工作目录 | 结果 |
|---|---|---|---|
| L3 工程与 UI 约束门禁 | `pnpm check:constraints` | 仓库根目录 | 退出码 `0`（SQL: 13, TS: 508, UI: 229；8/8 规则单测通过；UI 规范校验通过） |
| 全仓类型检查 | `pnpm typecheck` | 仓库根目录 | 退出码 `0`（20/20 任务通过） |
| 旧常量零残留核验 | `grep -rn "PLATFORM_AUDIT_TENANT_ID" apps/ packages/ scripts/` | 仓库根目录 | 退出码 `0`（`ZERO_MATCH`） |
| 核心包单元测试 | `pnpm --filter @lingshu/{model-runtime,ui,shared,billing} test` | 仓库根目录 | 退出码 `0`（model-runtime 13/13、ui 83/83、shared 29/29、billing 33/33） |
| API 适配器 & 管理端单测 | `vitest run model-runtime-compliance.adapters.test.ts` + `pnpm --filter @lingshu/web-admin test` | 仓库根目录 | 退出码 `0`（adapter 1/1、web-admin 26/26） |
| 真 PG+Redis 集成测试 & NFR-01 | — | — | **未执行 / 缺失**：尚无 `model-runtime`、`model-gateway`、`model.invocation-body-purge` 真库集成测试 |

### 2.2 AC 实现与证据映射

| AC | 关键实现文件 | 当前证据状态 | 主要缺口 |
|---|---|---|---|
| AC-01（多协议/四维 Token/换 Hold） | `packages/model-runtime/src/protocols/vercel-driver.ts`、`domain/{token-normalizer,param-merger}.ts`、`core/runtime-pipeline.ts` | 单测通过（Mock）；静态发现 CR-08（`reasoningEffort` 未透传） | 缺真 PG+Redis + 985 换 Hold 集成测试 |
| AC-02（双调用模式与 2 档智能分级） | `core/candidate-planner.ts`、`domain/tier-router.ts` | 单测通过（覆盖 `fast→pro` 单向升档与 `pro` 禁降档） | 缺真库集成测试 |
| AC-03（Chat 结构化与流式修复/Tool 归一化） | `capabilities/chat.ts`、`core/stream-pipeline.ts`、`domain/json-repair.ts`、`protocols/vercel-driver.ts` | 单测通过（L1/L2/L3、首字后禁切）；静态发现 CR-03/CR-04 | 失败/中止兜底结算观测失真（CR-04） |
| AC-04（Jev 校准概率与降级封顶） | `capabilities/jev.ts`、`domain/jev-calibrator.ts` | 单测通过；静态发现 **CR-05**（降级丢弃首次调用 usage） | 需修复首次 usage 累加 |
| AC-05（一键同步、1:1 原位配价与拦截） | `apps/api/src/modules/model-gateway/*`、`packages/billing/src/domain/catalog-seed-data.ts`、`apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx` | 静态核验通过（Seed 重建、原位双接口即刻生效、引用保护） | 缺 HTTP 集成测试与端到端浏览器验收 |
| AC-06（`tn_platform`、`COST_ONLY`、Abort、30/180 天清理） | `packages/shared/src/ids.ts`、`packages/db/src/repositories/tenant.repository.ts`、`apps/job-worker/src/worker-app.ts`、`core/{runtime,stream}-pipeline.ts` | 常量零残留通过；静态发现 **CR-03**（Abort 三分支顺序反转）与 **CR-04** | 缺真库清理与并发/Abort 集成测试 |
| AC-07（980 三个真实 LLM Port） | `apps/api/src/modules/compliance/adapters/model-runtime-compliance.adapters.ts`、`compliance-merchant.service.ts`、`apps/api/src/app.ts` | 适配器单测通过；静态发现 **CR-02**（`app.ts` 漏接 `semanticReviewPort`） | 需补接 `semanticReviewPort` 并跑 980×979 集成测试 |
| AC-08（脱敏观测、L3 门禁与 3 Tab 管理端 UI/a11y） | `scripts/check-constraints.mjs`、`packages/ui/src/{chart,dialog}.tsx`、`apps/web-admin/src/pages/llm-gateway/*` | `check:constraints` 全绿；静态发现 **CR-01**、**CR-06**、**CR-07** | SSE 试跑阻断、业务文案黑话/权限守卫与 a11y 缺陷 |

---

## 3. 关键发现

### P0（阻断合并）

#### CR-01：管理端 SSE 流式试跑监听 `req.raw.on('close')`，POST 请求体读完后立即误触发中止
- **位置**：[apps/api/src/modules/model-gateway/model-gateway.routes.ts#L296-L306](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L296-L306)
- **变更归因**：本次新增 | **证据状态**：静态确证（Node.js HTTP 生命周期机制） | **是否阻断**：是
- **触发条件与问题机制**：在 Node.js 16+ / Fastify 中，`POST /api/v1/admin/model-gateway/playground/stream` 的请求体由 Fastify 解析完成后，`req.raw`（`IncomingMessage`）即结束并触发 `'close'` 事件。当前第 300 行写为 `req.raw.on('close', () => ac.abort())`，导致客户端保持连接期间 `ac.abort()` 也会被立即误触发，流式试跑直接中止。
- **业务影响**：管理端 720px 试跑抽屉的默认「流式对话」功能不可用，直接阻断 FR-14 / AC-08。
- **最小修复**：改为监听响应流关闭事件并在未正常结束时中止：
  ```ts
  reply.raw.on('close', () => {
    if (!reply.raw.writableEnded) ac.abort();
  });
  ```
- **复验方式**：启动 API 或通过 HTTP 集成测试调用 `POST /api/v1/admin/model-gateway/playground/stream`，验证正常流式完整输出 `data: [DONE]`，且客户端主动中断时触发 `ac.abort()` 并释放并发槽。

---

### P1（重要 — 阻断合并）

#### CR-02：980 合规模块仅接通 2 个 LLM Port，漏接 `ComplianceSemanticReviewPort`
- **位置**：[apps/api/src/app.ts#L196-L199](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L196-L199)、[apps/api/src/app.ts#L716-L728](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L716-L728)
- **变更归因**：本次修改 | **证据状态**：静态确证（对照 [packages/compliance/src/guard.service.ts#L39](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/compliance/src/guard.service.ts#L39)） | **是否阻断**：是
- **问题机制**：`model-runtime-compliance.adapters.ts` 已实现 `createModelRuntimeSemanticReviewAdapter`，但 `app.ts` 未导入也未将其传入 `createComplianceGuardService({ semanticReviewPort })`，导致运行态深度语义复核仍静默回退到 `createNoopSemanticReviewAdapter()`。
- **业务影响**：违反 FR-09 / AC-07（“980 三个预留 LLM Port 全部接通真实模型路由”）。
- **最小修复**：在 `app.ts` 增加 `complianceSemanticReviewPort?: ComplianceSemanticReviewPort` 选项，导入 `createModelRuntimeSemanticReviewAdapter` 并注入 `semanticReviewPort: opts.complianceSemanticReviewPort ?? defaultSemanticReviewPort`。
- **复验方式**：在 `apps/api` 集成测试中验证 `complianceGuardService` 深度语义复核实际命中 `compliance.semantic_review` 路由策略且携带 `guardMode: 'bypass_for_compliance'`。

#### CR-03：BR-06 兜底结算分支顺序反转，导致主动 Abort 有输出且有 usage 时被 `freeOnFailure` 免扣，且流式普通失败误标 `aborted`
- **位置**：[packages/model-runtime/src/core/runtime-pipeline.ts#L120-L142](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/runtime-pipeline.ts#L120-L142)、[packages/model-runtime/src/core/stream-pipeline.ts#L359](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/stream-pipeline.ts#L359)
- **变更归因**：本次新增 | **证据状态**：静态确证 | **是否阻断**：是（计费资金准确性）
- **问题机制**：
  1. `cleanupUnsettledHold` 将 `if (activeHold.freeOnFailure)` 置于 `if (input.producedUsage)` 之前。由于默认 985 Seed 规则均为 `freeOnFailure: true`，当租户已收到流式输出且上游已返回真实 `usage` 后主动 Abort 时，代码会直接走 `releaseHold` 免扣费，违背 PRD BR-06 ②（“有输出且上游返回有效 usage 时按真实四维 Token `settleCommit`”）。
  2. `stream-pipeline.ts:359` 将 `aborted` 设为 `Boolean(req.signal?.aborted) || finalStatus !== 'SUCCEEDED'`，导致普通上游异常零输出失败也会传 `aborted: true`，`failureReason` 被错标为 `CLIENT_ABORTED_NO_OUTPUT`。
- **最小修复**：在 `cleanupUnsettledHold` 中调整为：有 `producedUsage` 且（`input.aborted` 或 `!activeHold.freeOnFailure`）时执行 `settleCommit`；仅非 Abort 的异常失败且 `freeOnFailure === true` 时才 `releaseHold(forceCancel: false)`。同时将 `stream-pipeline.ts:359` 修正为 `aborted: Boolean(req.signal?.aborted)`。
- **复验方式**：补充 `runtime-pipeline.test.ts` 用例，覆盖 `freeOnFailure: true` 下「主动 Abort + 有输出有 usage → 必 `settleCommit`」与「上游异常零输出 → `failureReason === 'ALL_ATTEMPTS_FAILED'`」。

#### CR-04：失败/中止兜底结算后，观测日志 `ledgerId`/`chargedPoints`/`costCnyMicros` 恒记为 `0`
- **位置**：[packages/model-runtime/src/core/runtime-pipeline.ts#L425-L470](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/runtime-pipeline.ts#L425-L470)、[packages/model-runtime/src/core/stream-pipeline.ts#L351-L397](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/stream-pipeline.ts#L351-L397)
- **变更归因**：本次新增 | **证据状态**：静态确证 | **是否阻断**：是（账本与大盘成本对账一致性）
- **问题机制**：当 L3 纠错失败或流式有输出后中断触发 `cleanupUnsettledHold` 执行真实 `settleCommit` 后，由于该方法返回 `Promise<void>`，`finally` 写入 `model_invocation_logs` 时固定写入 `ledgerId: null, chargedPoints: 0, costCnyMicros: 0`；同样 `tn_platform` 在有 `producedUsage` 后失败/中止也未核算 `costCnyMicros`。
- **最小修复**：`cleanupUnsettledHold` 返回 `{ ledgerId?: string; actualPoints: number; costCnyMicros: number }`；`isPlatform && producedUsage` 时调用 `settlePlatformCostOnly`；将实际结算金额与流水 ID 写入失败/中止观测记录。
- **复验方式**：在单测中校验 L3 失败（`freeOnFailure: false`）与流式有输出 Abort 后，落库观测日志的 `chargedPoints` / `costCnyMicros` / `ledgerId` 与 `settleCommit` 返回值一致。

#### CR-05：Jev 降级二次调用丢弃首次上游 Token 用量
- **位置**：[packages/model-runtime/src/capabilities/jev.ts#L85-L175](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/jev.ts#L85-L175)
- **变更归因**：本次新增 | **证据状态**：静态确证 | **是否阻断**：是（计费漏算）
- **问题机制**：当候选模型声明支持 `logprobs` 时，第 86 行先发起一次 `executor.generateText`；若上游未返回有效 `topLogprobs` 或校准失败，第 127 行发起第二次降级调用，但第 171 行仅返回 `usage: out.usage`，丢失首次调用的 Token 用量。
- **最小修复**：缓存首次调用的 `firstUsage`，降级返回时以 `addTokenUsage(firstUsage, out.usage)` 合并结算并累加 `outputChars`。
- **复验方式**：在 `runtime-pipeline.test.ts` 增加用例：模型具 `logprobs` 标签但上游返回空 `topLogprobs` 触发降级，断言最终 `meta.usage` 等于两次调用之和。

#### CR-06（项目 UI 门禁）：`/llm-gateway` 多处暴露内部需求编号与技术黑话，且缺少 `admin.model_gateway.manage` 前端只读守卫
- **位置**：
  - 内部编号与技术黑话：
    - [ModelPlaygroundDrawer.tsx#L171-L220](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L171-L220)（`Jev 概率裁决（Noul）`、`COST_ONLY`、`Logprobs 已校准`、`Jev 概率裁决`）
    - [ProvidersAndModelsTab.tsx#L211](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L211)、[#L237](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L237)、[#L382](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L382)（`modelKey`、`计价状态（985 联动）`）
    - [ProviderDetailDrawer.tsx#L218](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx#L218)（`用于生成 modelKey`）
    - [RoutingProfileFormDrawer.tsx#L169](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx#L169)、[#L244-L262](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx#L244-L262)（`profileKey`、`fast`、`pro`）
    - [PricingMeterFormDrawer.tsx#L326](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx#L326)（`modelKey / meterKey`）
    - [OverviewTab.tsx#L236](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx#L236)（`traceId`）
  - 只读权限守卫缺失：
    - [RoutingProfilesTab.tsx#L114-L164](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx#L114-L164)
    - [ProvidersAndModelsTab.tsx#L188-L330](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L188-L330)
- **变更归因**：本次新增/修改 | **证据状态**：静态确证 | **是否阻断**：是（违反 PRD UI-01、BR-10 与 `lingshu-ui-ux` §1.6 / §3）
- **最小修复**：将上述文案替换为业务中文（如「智能判定」「平台内部测试」「高置信度校准」「计价状态」「追踪编号」「策略标识」「模型标识」）；在 `RoutingProfilesTab` 与 `ProvidersAndModelsTab` 接入 `hasPermission(user.role, 'admin.model_gateway.manage')`，无权限时隐藏或禁用写操作按钮。
- **复验方式**：全局检索上述页面文件确认无 `985`/`Jev`/`Logprobs`/`COST_ONLY`/`modelKey`/`profileKey`/`traceId` 文案，并补只读账号渲染单测。

#### CR-07（双 UI 门禁 `web-design-guidelines` 离线逐行审计）：表单语义属性与流式 `aria-live` 缺失
- **审计清单（`file:line`）**：
  - `apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:201` — 流式实时输出容器缺少 `aria-live="polite"`（异步流式更新需可访问性播报）
  - `apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx:220` — `providerCode` 输入框缺 `name`、`autoComplete="off"`、`spellCheck={false}`，placeholder 缺 `…`
  - `apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx:230` — `displayName` 输入框缺 `name`、`autoComplete="off"`
  - `apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx:236` — `baseUrl` 输入框缺 `name`、`type="url"`、`autoComplete="off"`、`spellCheck={false}`，placeholder 缺 `…`
  - `apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx:247` — `apiKey` 输入框缺 `name`，placeholder 缺 `…`
  - `apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx:171,182,194,269,298,301,304` — 表单 `TextInput` 均缺 `name` 与 `autoComplete="off"`（`profileKey` 另缺 `spellCheck={false}`，placeholder 缺 `…`）
  - `apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx:353,356,359,362,371` — 金额输入缺 `inputMode="decimal"`
  - `packages/ui/src/chart.tsx:429-515` — ✓ pass（`ChartDonut` SVG `<circle>` 已具 `tabIndex={0}`、`role="button"`、`aria-label`、`onFocus`/`onBlur`、`focus-visible` 与 `motion-reduce:transition-none`）
  - `packages/ui/src/dialog.tsx:26-117` — ✓ pass（`DrawerSize` 独立拆型，`w-full max-w-[560px|640px|720px]` 窄屏自适应）
- **是否阻断**：是（NFR-04 明确要求 `web-design-guidelines` P0/P1 缺陷清零）。
- **最小修复**：按上述 `file:line` 逐项补齐属性。

---

### P2（非阻断建议）

1. **CR-08（`reasoningEffort` 驱动透传）**：[vercel-driver.ts#L260-L293](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/vercel-driver.ts#L260-L293) 未将 `input.params.reasoningEffort` 映射至 `providerOptions`（如 OpenAI Responses/Chat 的 `reasoningEffort`），建议补全以兑现 FR-02 / BR-12。
2. **CR-09（运行纵览图表与表格行内按钮规范对齐）**：[OverviewTab.tsx#L126](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx#L126) 与 [ProvidersAndModelsTab.tsx#L189,L274,L283](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx#L189) 的表格行内按钮建议使用 `variant="text"` / `variant="danger-outline"` 对齐 PRD UI-01；[OverviewTab.tsx#L200-L225](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx#L200-L225) 建议补齐环形图「按调用量 / 按采购成本」维度切换与已返回 `metrics.profileRanking` 的策略排行条形图（FR-15）。
3. **CR-10（细节清理）**：移除 [model-runtime.repository.ts#L785](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/model-runtime.repository.ts#L785) 无用导出 `_modelRuntimeRepoSqlRef` 与未使用的 `sql` 导入；[model-gateway.service.ts#L232](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.service.ts#L232) `updateProvider` 建议返回真实 `modelCount` 而非硬编码 `0`。
4. **CR-11（单文件体量提示 U6）**：`PricingMeterFormDrawer.tsx`（432 行）、`ProvidersAndModelsTab.tsx`（451 行）、`model-gateway-api.ts`（338 行）超过 300 行建议上限，可按子组件/类型声明拆出以降低后续维护成本。

---

## 4. 待验证事项（影响合并判断的证据缺口）

1. **真 PG + Redis 集成测试（T4 / T5）**：当前仅运行了 Mock 级单测，尚未验证真实 PostgreSQL 16 + Redis 7 下的 `0013` 迁移、ZSET 并发租约/Lua 限流、分布式熔断自愈、979×985 真实换 Hold 闭环、980×979 三 Port 联调、981 `model.invocation-body-purge` 30/180 天清理以及 `/api/v1/admin/model-gateway/*` HTTP 鉴权与审计落库。
2. **NFR-01 性能假设实测**：路由热缓存 + 2 档分级 + 限流 + Hold 额外开销 P95 ≤ 30ms 需在真 PG + Redis 集成测试中给出实测数据。
3. **业务验收（[TEST_PLAN.md](../test/TEST_PLAN.md) TC-01 ~ TC-12）**：CR-01 ~ CR-07 修复后，建议由编排者安排执行 TC-01 ~ TC-12（尤其 TC-02 原位配价双页联动、TC-06 SSE 流式 Abort、TC-09 980×979 三 Port、TC-11 3 Tab 交互走查）。
