# PRD：Agent 核心大文件模块化拆分与下游计费前置性治理

> 状态：已就绪（standard） | 负责人：汪小帅 | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[2027-01-01 审计报告](../../../docs/technical-debt/2027-01-01-agent-runtime-skills-capabilities-a2ui.md) 第五节与 T7

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. [2027-01-01 审计报告](../../../docs/technical-debt/2027-01-01-agent-runtime-skills-capabilities-a2ui.md) 中的 10 项 P0 与 15 项 P1 已在 commit `cd8f716` 完成止血，但报告中的 **T7（4 个 Agent 核心超大文件：1009~1926 行）** 与 **第五节待核验项** 尚未收口。
  2. 对第五节待核验项逐一源码与真机核查后，已证实：
     - **存量库旧非法 Skill 分类脏数据**：本地 PG `agent_skills` 实查为 0 条（已核验通过，无需数据迁移）。
     - **下游 `legal` / `geo` / `viral` 计费最前置性与 Hold 保护**：存在 7 处真实缺陷（`legal-authority` 漏预检、`contract-diff` 预检晚于 COS 下载、`geo-probe` CLOUD_LIGHT 缺执行前真实 Hold、`geo-syndicate.generateDraft` 漏传完整 `ctx` 跳过暂停桶校验、`viral-draft` `feedAndDeconstruct`/`prepareRenderJob` Hold 泄漏、`feedAndDeconstruct`/`generateDrafts` AI 失败吞错仍全额扣分、`retryDeconstructTask` 零计费套利、`worker-app` `viralCoreDeps.creditGate` 调 `getAccountSummary` 漏检 `FROZEN` 与退款暂停桶）。
     - **权限与交互待核验项**：`viral_submit_or_publish` 缺少 `delegatable: true` 导致门店执行专员（`store_operator`）无法按权限说明发起追爆发布审批；`HitlApprovalCard` 在并发审批返回 409 冲突时因控制器重抛异常导致短暂闪现红色报错。
     - **超大文件维护成本（D-007）**：`worker-app.ts`（1926 行）、`agent-session-snapshot.service.ts`（1455 行）、`agent-hitl.service.ts`（1152 行）、`tool-plane.ts`（1009 行）职责高度耦合，单文件超出 `AGENTS.md` 规范 3~6 倍，成为分支遗漏与回归的温床。
- **目标**：
  1. **零穿仓、零泄漏、真前置**：彻底补齐 `legal`、`geo`、`viral` 三大下游域的逾额只读预检最前置、执行前真实 Hold 与失败 100% 释冻保护。
  2. **权限与交互闭环**：为 `viral_submit_or_publish` 开启 `delegatable: true`；消除 `HitlApprovalCard` 409 并发冲突闪红错，改为中性状态同步提示。
  3. **核心模块高内聚拆分**：在不破坏任何对外导出签名、运行时行为与零循环依赖的前提下，将 4 个核心超大文件按内聚职责拆分为独立子模块，消除重复代码。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家老板 / 店长 | 在积分不足、账户冻结或存在退款暂停桶时触发法务、GEO 或追爆能力 | 作为商家，我希望系统在发起外部下载/搜索/AI 推理前就拦截余额不足，且外部 AI 失败或落库失败时绝不扣分、不卡死预冻结积分 | FR-01, FR-02, FR-03 |
| US-02 | 门店执行专员（`store_operator`） | 在总管家工作台对话流提交追爆内容发布 | 作为门店执行专员，我希望能在对话流中提交追爆发布审批给店长/老板审核，而不是直接被权限拒绝 | FR-04 |
| US-03 | 多人协同审批的商家团队 | 两名审批人同时点击同一张 HITL 审批卡的批准/驳回 | 作为审批人，当另一位同事刚处理完审批返回 409 时，我希望看到温和的状态同步提示并自动收敛卡片，而不是先闪一下刺眼的红色报错 | FR-05 |
| US-04 | 研发与维护团队 | 迭代 Agent Worker 装配、会话快照、HITL 裁决或 ToolPlane 治理链 | 作为研发，我希望 4 个超千行核心文件拆分为高内聚、可独立单测的子模块，降低认知负担与修改回归风险 | FR-06 |

## 3. 总体业务流程

### BF-01：下游计费最前置与 Hold 保护闭环

**参与者与起止**：商家请求进入 `legal` / `geo` / `viral` 下游服务 → 逾额预检 → 真实 Hold → 外部 I/O 与落库 → Commit 或 100% Release。

```mermaid
flowchart LR
    A[请求进入下游服务] --> B["最前置只读预检\ngetSpendableSummary(ctx)\n校验 FROZEN 与暂停桶"]
    B -->|余额不足或冻结| C[直接返回 402/403\n零外部 I/O 与零 Hold]
    B -->|通过| D["执行前落地真实 Hold\n(reserveHold / acquireHold)"]
    D --> E["try 块包裹全部\n外部下载/搜索/LLM 与落库"]
    E -->|成功且非兜底失败| F[settleHold 结算扣分]
    E -->|外部 AI 失败 / 落库异常| G[catch 100% releaseHold\n不扣费不泄漏]
```

**流程说明**：对应 FR-01、FR-02、FR-03 及 BR-01、BR-02。任何外部网络 I/O（COS 下载、联网搜索、LLM、外部 MCP）必须晚于只读预检，且真实 Hold 创建后全部后续步骤必须位于同一 `try/catch` 释放保护内。

## 4. 功能需求（What）

### 4.1 新增需求

无（本次为既有能力计费加固、权限补齐、交互收敛与架构重构）。

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 调用 `legal-authority`（检索法规/案例/处罚）或 `contract-diff.createDiff` | `TenantContext` 与业务入参 | 原行为：`legal-authority` 漏前置只读预检、`contract-diff.createDiff` 先下载/解析 COS 合同再做 `assertLegalPrecheckCredits` → 本次行为：`legal-authority` 注入 `creditQuery` 并在外部调用前最前置执行 `assertLegalPrecheckCredits`；`contract-diff.createDiff` 将 `assertLegalPrecheckCredits` 提前至 `downloadFileBuffer` 之前 | 余额不足/账户冻结时零 COS 下载、零凭证解析，直接返回 402/403 | 无 |
| FR-02 | 调用 `geo-probe`（`CLOUD_LIGHT` 路径：`coldStartDiagnose` / `triggerProbe`）或 `geo-syndicate.generateDraft` | `TenantContext` 与诊断/起草入参 | 原行为：`geo-probe` `CLOUD_LIGHT` 仅预检+事后直扣（无执行前 Hold）；`geo-syndicate.generateDraft` 传 `ctx.tenantId` 跳过暂停桶校验 → 本次行为：`geo-probe` `CLOUD_LIGHT` 在调用 `cloudSearch.searchPublicAnswers` 前落地真实 Hold，成功按实际消耗 `settleCommit`，失败或 0 消耗 `releaseHold`；`geo-syndicate.generateDraft` 改为传入完整 `ctx` 走 `getSpendableSummary` | 高并发下 `CLOUD_LIGHT` 不穿仓，失败 100% 释冻；暂停桶校验生效 | 无 |
| FR-03 | 调用 `viral-draft`（`feedAndDeconstruct` / `generateDrafts` / `prepareRenderJob` / `retryDeconstructTask`）或经 `worker-app` 调用 `viralCoreDeps.creditGate` | `TenantContext` 与追爆任务入参 | 原行为：`worker-app` 调 `getAccountSummary` 漏检 `FROZEN`/暂停桶；`feedAndDeconstruct` 与 `prepareRenderJob` 存在 `try` 外 Hold 泄漏；`feedAndDeconstruct`/`generateDrafts` 吞掉外部 AI 异常仍全额 `settleHold`；`retryDeconstructTask` 零预检零计费 → 本次行为：1) `worker-app` 改调 `getSpendableSummary` 并校验 `FROZEN`；2) `feedAndDeconstruct` 与 `prepareRenderJob` 将 Hold 后的全部外部调用与落库纳入 `try/catch` 释放；3) 外部 AI 全部失败降级兜底时释放 Hold 不扣费（不吞错扣全额）；4) `retryDeconstructTask` 补齐最前置只读预检 + 执行前 Hold + 失败释放（并将外部 AI 调用移出 DB 事务） | 冻结账户与暂停桶全部拦截；异常/落库失败 0 Hold 泄漏；AI 失败 0 误扣；重试拆解无法零积分套利 | 无 |
| FR-04 | `store_operator` 在工作台调用 `viral_submit_or_publish` | `{ taskId }` | 原行为：仅要求 `content.publish` 且未设 `delegatable: true`，运营专员直接被拒 → 本次行为：为 `viral_submit_or_publish` 增加 `delegatable: true`，对齐 `permissions.ts`「内容发布必须提交上级 HITL 审批」规则，允许运营专员发起 HITL 审批交由老板/店长裁决 | 运营专员触发该工具进入 L2/L3 审批流，由具备 `content.publish` 的上级裁决，不得直接越权发布 | 无 |
| FR-05 | 商家在工作台点击 `HitlApprovalCard` 批准/驳回且服务端返回 HTTP 409 冲突 | `approvalId`、裁决动作 | 原行为：`useWorkbenchController` 捕获 409 后仍 `throw err`，导致 `HitlApprovalCard` 闪现红色报错条 → 本次行为：409 视为“已由他人处理”，控制器返回 `{ conflictSynced: true }`（不抛异常）并静默刷新会话快照，`HitlApprovalCard` 展示中性同步态提示直至快照收敛 | 409 并发冲突不再闪现红色报错，卡片平滑过渡至最终收敛态 | 无 |
| FR-06 | 维护与运行 4 个 Agent 核心大文件 | `worker-app.ts`、`agent-session-snapshot.service.ts`、`agent-hitl.service.ts`、`tool-plane.ts` | 原行为：单文件 1009~1926 行，存在重复逻辑且难以定位 → 本次行为：按高内聚职责拆分为独立子模块（`apps/agent-worker/src/wiring/*.ts`、同目录 `*.helpers.ts` / `tool-plane.*.ts`），消除重复代码（平台共享库权限补查、追爆审批 DTO 构建、ToolPlane 预检/Auth 门禁），对外导出签名与行为 100% 兼容，零循环依赖 | 4 个主文件大幅瘦身（主文件 ≤ 380 行、新拆子模块聚焦单一职责），全部既有与新增测试 100% 通过 | 无 |

## 5. UI 视觉与交互（按需）

本次 UI 仅涉及 `HitlApprovalCard` 409 并发冲突态的反馈收敛（无新增页面或布局结构调整，无需独立 HTML 原型，严格遵循 [lingshu-ui-ux](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 `docs/design/lingshu-design-v4.html`）。

### UI-01：`HitlApprovalCard` 409 并发冲突同步态

- **涉及组件**：`packages/ui/src/ai/hitl-approval-card.tsx`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`
- **视觉与交互**：
  - 409 冲突不渲染红色 `bg-danger-subtle` 错误条，改为中性柔和提示条（`bg-surface-subtle text-content-muted border border-hairline`），切回预览态并禁用全部提交/微调/驳回按钮（兼容工作台与 `plain` 审批弹窗双模式），等待 `refreshSessionDetail` 返回最新终态后自动切换为 `converged` 收敛态。
  - 不使用原生控件、不硬编码颜色、遵守 `pnpm check:constraints`（U1–U8）与 `web-design-guidelines` 离线逐行审计。

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | `HitlApprovalCard` 收到 409 冲突同步态 | `该审批已被其他成员处理，正在同步最新状态…` | 纯静态中性提示，无内部错误码或 ID |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **逾额预检最前置铁律**：任何涉及外部下载/搜索/MCP/LLM 的扣费路径，必须在任何外部网络 I/O 之前基于完整 `TenantContext` 调用 `getSpendableSummary` 校验余额、`FROZEN` 状态与退款暂停桶。 | FR-01, FR-02, FR-03 |
| BR-02 | **Hold 零泄漏与失败零误扣**：凡创建真实 Hold，其后所有外部调用与 DB 落库必须包裹在同一 `try/catch` 中；外部 AI 全部失败降级或落库失败时必须 100% 释放 Hold，禁止吞错后扣全额。外部 LLM/网络调用严禁放在 DB 事务内。 | FR-02, FR-03 |
| BR-03 | **角色权限边界**：`store_operator` 仅可经 `delegatable: true` 发起 `viral_submit_or_publish` 审批请求，实际发布仍强制由拥有 `content.publish` 的 `owner`/`store_manager` 批准。 | FR-04 |
| BR-04 | **模块化拆分向后兼容与零循环依赖**：4 个核心文件拆分后，原有所有公开导出符号与类型签名 100% 保持兼容；严格保持单向依赖、零物理表变更、零 DB 迁移；单文件尽量控制在 300~380 行内。 | FR-06 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 多租户显式 `tenantId` 隔离与 L3 静态门禁全绿 | `pnpm check:constraints` 30/30 + UI 规范全绿，零新增 T3 豁免 |
| NFR-02 | 真机 PG 16 + Redis 7 集成测试通过且测试数据零残留 | 注入 `TEST_DATABASE_URL`/`TEST_RLS_DATABASE_URL`/`TEST_REDIS_URL` 执行并校验零残留 |
| NFR-03 | UI 可访问性与语义合规 | `web-design-guidelines` 离线逐行审计 0 P0 / 0 P1 |

## 7. 范围与边界（Scope）

- **包含**：FR-01 ~ FR-06 全部后端计费加固、权限补齐、前端 409 冲突中性提示及 4 个核心超大文件模块化拆分。
- **不包含**：
  - 不新增/修改任何数据库表结构与迁移 SQL；
  - 不修改 `engine-prepare.ts`、`agent-handoff.service.ts`、`turn-poller.ts`、`agent-skill.service.ts` 的文件拆分（留待后续迭代按需推进）；
  - 不重复修改已在 `cd8f716` 修复且验证通过的 10 P0 + 15 P1 逻辑。
- **依赖**：本地 PostgreSQL 16 与 Redis 7 服务（均已验证在线）。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 技术债审计报告 | [2027-01-01-agent-runtime-skills-capabilities-a2ui.md](../../../docs/technical-debt/2027-01-01-agent-runtime-skills-capabilities-a2ui.md) | 缺陷来源与拆分基线（第五节 & T7） | 已核验 |
| RES-02 | 设计规范真源 | [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | UI-01 视觉与反馈规范 | 已核验 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：`legal` 域计费预检最前置
**关联**：FR-01, BR-01
- **Given**：租户积分余额不足或账户处于 `FROZEN` 状态
- **When**：调用 `legal-authority` 检索方法或 `contract-diff.createDiff`
- **Then**：在触发 COS 下载或外部法宝 MCP 凭证解析前即被拦截（返回 402/403），`downloadFileBuffer` 与 MCP `invoke` 调用次数均为 0
- **验证方式**：单元测试（断言 mock 的 `downloadFileBuffer` / `invoke` 未被调用）

### AC-02：`geo` 域 `CLOUD_LIGHT` 真实 Hold 与 `generateDraft` 暂停桶校验
**关联**：FR-02, BR-01, BR-02
- **Given**：租户发起 `geo-probe` `CLOUD_LIGHT` 诊断/巡检，或发起 `geo-syndicate.generateDraft`
- **When**：1) `CLOUD_LIGHT` 正常执行或外部搜索全部失败/抛错；2) 租户存在退款暂停桶导致可用净额不足时调用 `generateDraft`
- **Then**：1) `CLOUD_LIGHT` 在外部搜索前落地真实 Hold，成功按实际消耗结算，失败 100% 释放 Hold；2) `generateDraft` 传完整 `ctx` 拦截暂停桶不足
- **验证方式**：单元测试 + 真机 PG/Redis 集成回归测试

### AC-03：`viral` 域预检、Hold 零泄漏、失败零误扣与重试计费闭环
**关联**：FR-03, BR-01, BR-02
- **Given**：租户处于 `FROZEN` / 暂停桶不足状态，或外部 AI 抛错，或 `prepareRenderJob` 落库失败，或调用 `retryDeconstructTask`
- **When**：执行 `feedAndDeconstruct`、`generateDrafts`、`prepareRenderJob`、`retryDeconstructTask` 及 `worker-app` `viralCoreDeps.creditGate`
- **Then**：
  1. `worker-app` `creditGate` 拦截 `FROZEN` 与暂停桶不足；
  2. `feedAndDeconstruct` 与 `prepareRenderJob` 在 Hold 创建后任何异常/落库失败均 100% 释放 Hold；
  3. `feedAndDeconstruct` 与 `generateDrafts` 外部 AI 全部失败时释放 Hold（0 扣分）；
  4. `retryDeconstructTask` 在 DB 事务外先完成预检与 Hold 再调 AI，成功结算、失败释放
- **验证方式**：单元测试 + 真机 PG/Redis 集成测试

### AC-04：`viral_submit_or_publish` 运营专员委派审批权限
**关联**：FR-04, BR-03
- **Given**：`sys-viral.pack.ts` 中 `viral_submit_or_publish` 工具配置
- **When**：检查其 `ToolSpec` 与 `ToolPlane` 对 `store_operator` 角色的权限判定
- **Then**：工具声明 `delegatable: true` 且 `requiredPermission: 'content.publish'`，运营专员可进入委派审批流而不可越权直发
- **验证方式**：单元测试（含 `specialist-pack-bindings` 与 `ToolPlane` 权限测试）

### AC-05：`HitlApprovalCard` 409 并发冲突中性同步体验
**关联**：FR-05, UI-01, NFR-03
- **Given**：用户在工作台点击 `HitlApprovalCard` 批准/驳回，后端返回 HTTP 409
- **When**：`useWorkbenchController` 处理 409 响应并通知卡片
- **Then**：卡片不渲染红色报错，展示中性提示「该审批已被其他成员处理，正在同步最新状态…」并等待快照收敛；通过 `web-design-guidelines` 离线审计（0 P0 / 0 P1）与 `pnpm check:constraints`
- **验证方式**：`@lingshu/ui` 与 `apps/web-merchant` 单元测试 + 离线逐行审计 + `pnpm check:constraints`

### AC-06：4 个核心大文件高内聚模块化拆分与全量回归
**关联**：FR-06, BR-04, NFR-01, NFR-02
- **Given**：`worker-app.ts`、`agent-session-snapshot.service.ts`、`agent-hitl.service.ts`、`tool-plane.ts`
- **When**：按职责拆分为子模块并保持对外导出签名 100% 兼容
- **Then**：
  1. 4 个主文件均瘦身至 ≤ 380 行，新子模块职责单一、零循环依赖；
  2. 受影响全部包 `typecheck` & `build` 0 报错；
  3. `pnpm check:constraints` 30/30 + UI 规范全绿；
  4. 本地真机 PG 16 + Redis 7 集成测试全部通过且测试数据零残留
- **验证方式**：行数统计 + 全量 `typecheck`/`build` + `pnpm check:constraints` + 真机集成测试

## 待确认事项

无（`viral_submit_or_publish` 委派策略对齐 `packages/shared/src/permissions.ts:124` 既有规则；409 冲突同步对齐 `useWorkbenchController.ts:1244` 既有设计意图；存量库 `agent_skills` 已实查确认 0 条非法脏数据）。
