# Feature 905 技术方案评审报告（Design Review）

> 评审对象：Feature 905 — AI 法务官深度重构与中小企业法务合规工作台（一期）
> 审阅基线：[PRD.md](../spec/PRD.md)（v3.1）· [TECH_DESIGN.md](../design/TECH_DESIGN.md)（v1.1，`main` @ `23ca70bd`）· [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v1.1）
> 评审日期：2026-12-29（初评 → 修订复评） | 评审模式：MVP 思维 + 真实代码底座核验 + V4 UI 门禁复核

---

## 1. 总体结论

**复评结论：通过（0 P0 / 0 P1 / 0 未决 P2；可进入编码实施）**

### 复评核验依据（Round 2）
- 初评识别的 **3 项 P0 阻断项**（`P0-1` 阶段实耗结算签名与折后上限、`P0-2` 审计观测列与 `ResilienceExecutor`/状态枚举/全路径 `MARKETPLACE` 过滤、`P0-3` `PlatformConnectorInvokerPort` 消除循环依赖与仓内解析依赖声明）与 **4 项 P1 重要项**（`P1-1` `AWAITING_COUNTERPARTY_CONFIRM` 闭环与 30 分钟超时释放、`P1-2` 收敛至既有 `InlineSource`、`P1-3` 980 放行清单与 `system-capability-pack.ts` 补齐、`P1-4` 统一 `assertLegalRecordAccess` 行级防越权与 `v1_text_snapshot` 保护）已全部在 `TECH_DESIGN.md`（v1.1）与 `CODE_DESIGN.md`（v1.1）中逐项修正，并与真实代码契约（`metering.service.ts`、`catalog-pricing.types.ts`、`resilience-executor.ts`、`capability-connector.repo.ts`、`inline-source.tsx`、`system-capability-pack.ts`）核对一致。
- **2 项 P2 建议**亦全部采纳：`legal-stage.css` 明确零字面量色值严守 `U1-hex`（`P2-1`）；新增决策 D7 以 `GET /contracts/:id` 2 秒条件轮询替代专用 SSE + Redis Pub/Sub 通道（`P2-2`），实现复杂度进一步收敛。
- **依赖确认项已闭环**：用户已于 2026-12-29 明确确认在 `packages/core-domains/package.json` 新增 `jszip` 与 `diff` 依赖。
- **业务测试缺口提示（非阻断）**：建议在进入编码或提测前安排 `/my-create-test-plan 905`，覆盖三角色 × 单/多门店 IDOR 防越权、折后阶段实耗取消竞态、TRIAL 一次性配额、OOXML 复杂锚点降级与 931/934 原弹窗内联步进回填。

> 历史初评结论保留：初评为「需要修改（3 P0 / 4 P1 / 2 P2）」，下方第 2–3 节保留初评发现并逐项标注复评关闭状态与证据。

### 本次审查重点与未覆盖范围
- **重点核验**：数据库迁移与多租户隔离、985 计量与阶段实耗结算契约、`capability-hub` 复用与循环依赖、RBAC 与门店权限、A2UI 五类动作防漂移、V4 UI 门禁（U1–U8）与 931/934 内联融合。
- **未覆盖范围**：静态原型 `spec/prototype/index.html` 的逐像素浏览器运行检查（属实现期与前端走查范围）；北大法宝/企查查真实线上 MCP 协议字段细节（当前无生产 Token，属外部依赖待对接验证）。

---

## 2. 发现汇总与复评关闭状态

| 编号 | 级别 | 主题 | 涉及位置 | 复评状态与核验依据 |
|---|---|---|---|---|
| P0-1 | **P0 阻断** | 取消任务按阶段实耗结算误用 `settleCommit` 签名且硬编码积分击穿套餐折扣上限 | `CODE_DESIGN.md §4`、`TECH_DESIGN.md §2.1.1 / §2.1.2 / D2` | **已解决**：表增 `held_points` / `qcc_stage_points`；改用 `settleAggregatedCommit` + 完整 `TenantContext` + `releaseHold(..., forceCancel: true)`，校验 `breakdown` 与 `actualPoints` 一致且受 `heldPoints` 封顶 |
| P0-2 | **P0 阻断** | 审计表缺 `cache_hit` 列无法支撑 7d 指标；`PlatformConnectorInvoker` 多处与 `capability-hub` 现状冲突 | `TECH_DESIGN.md §2.1.1 / §2.3.1`、`CODE_DESIGN.md §2` | **已解决**：`0070` 迁移补 `cache_hit` / `estimated_cost_micros` 与 `idx_cia_connector_created`；注入复用 `ResilienceExecutor`（`PLATFORM_TENANT_ID`）；错误态改 `'FAILED'`；租户侧 `listVisibleInTenant` / `findById` / `findBySlug` 全路径过滤 `MARKETPLACE` |
| P0-3 | **P0 阻断** | `core-domains` 直引 `capability-hub` 会触发循环依赖；`core-domains` 缺 `mammoth`/`pdfjs-dist` 声明 | `TECH_DESIGN.md §1.2 / §2.3.1 / §5 T4`、`CODE_DESIGN.md §2` | **已解决**：在 `core-domains/src/legal/ports.ts` 定义 `PlatformConnectorInvokerPort` 由顶层装配注入；T4 补齐 `mammoth@^1.13.1`、`pdfjs-dist@^6.5.438` 及已确认的 `jszip`/`diff` |
| P1-1 | **P1 重要** | 简称未命中暂挂态 `AWAITING_COUNTERPARTY_CONFIRM` 未入表枚举，缺续跑接口与暂挂超时兜底 | `TECH_DESIGN.md §2.1.1 / §2.1.2 / §2.1.3` | **已解决**：补齐状态枚举、`counterparty_candidates`、`awaiting_confirm_until` 及索引；新增 `POST /contracts/:id/confirm-counterparty` 与 30 分钟超时自动释放 Hold |
| P1-2 | **P1 重要** | `LegalCitationPill` 与既有 `InlineSource` 职责重叠，易演变为两套气泡组件 | `TECH_DESIGN.md §2.3.5 / §5 T7`、`CODE_DESIGN.md §5` | **已解决**：移除独立 `LegalCitationPill`，改为扩展既有 `InlineCitationEntry['kind']` 与 `InlineSource` 支持 `law/case/penalty/company` 与 `verifiedEffective` 绿标 |
| P1-3 | **P1 重要** | 980 放行接口描述与现状有偏差；T1 遗漏 `system-capability-pack.ts`（`settings_compliance` 深链映射） | `TECH_DESIGN.md §2.1.3 / §5 T1 / T5` | **已解决**：修正放行清单仅覆盖 `GET /compliance/entries` 与 `GET /compliance/whitelistable-words`；T1 补齐 `packages/shared/src/system-capability-pack.ts` |
| P1-4 | **P1 重要** | 单记录详情/编辑/导出未明确 `store_manager` 门店行级校验（IDOR 风险）；物理删 COS 可能破坏防篡改 V1 引用 | `TECH_DESIGN.md §2.1.1 / §2.1.3`、`CODE_DESIGN.md §4` | **已解决**：新增 `assertLegalRecordAccess(ctx, record, action)` 覆盖全部单记录接口；`legal_contract_diffs` 增补 `v1_text_snapshot` 且 `legal.file_purge` 销毁前检查活跃比对引用 |
| P2-1 | **P2 建议** | `legal-stage.css` 不在 `U1-hex` 豁免名单内，须确保零字面量色值 | `TECH_DESIGN.md §2.3.5 / D5 / T7`、`CODE_DESIGN.md §5` | **已采纳**：明确 `legal-stage.css` 严禁 `#hex`/`rgb()`/`hsl()`，全量走 `var(--color-*)`/`var(--ref-*)`/`color-mix()` |
| P2-2 | **P2 建议** | 4 步进度可做减法：条件短轮询替代新增 SSE + Redis Pub/Sub 通道 | `TECH_DESIGN.md §1.3 D7 / §2.1.2 / §2.1.3` | **已采纳**：删除 `GET /jobs/:jobId/stream` 与进度 Pub/Sub，改由 `GET /contracts/:id` 每 2 秒条件轮询 `current_step` 与 `status` |

---

## 3. 详细发现与可执行修正

### [P0-1] 取消任务按阶段实耗结算与 985 `MeteringService` 真实契约不符，且存在折扣场景超额扣费风险

- **证据**：
  - 方案位置：`CODE_DESIGN.md §4`（第 284–318 行）、`TECH_DESIGN.md §2.1.2`。代码示意将阶段积分硬编码为 `STAGE_CONSUMED_POINTS = { NONE: 0, QCC_DONE: 10, REVIEW_STARTED: 30 }`，并调用 `ctx.metering.settleCommit(ctx.tenantId, decision.holdId, { actualPoints: decision.settledPoints, reason: ... })`。
  - 真实代码核验：[`packages/core-domains/src/catalog-pricing/metering.service.ts#L162-L246`](../../../packages/core-domains/src/catalog-pricing/metering.service.ts#L162-L246) 中 `settleCommit` 签名为 `(ctx: TenantContext, input: SettleCommitInput)`，只接受 `actualUsage: MeteringUsageInput`（按 `FLAT_UNIT` 费率 × 次数算分），**不接受 `actualPoints` 参数**。真正支持指定 `actualPoints` 部分结算并退还差额的是同文件 [`settleAggregatedCommit`](../../../packages/core-domains/src/catalog-pricing/metering.service.ts#L247-L345)，且强校验 `breakdown` 明细加总与 `actualPoints` / `costCnyMicros` 一致。
- **触发条件与影响**：
  1. 直接按 `CODE_DESIGN.md §4` 编码无法通过 TypeScript 编译；
  2. 即使强行改为部分扣分，`PRO`/`ENTERPRISE` 套餐通过 `planDiscountBps` 享受折扣（例如 8 折预冻结 24 积分），硬编码结算 `30` 积分会超过 `hold.estimatedPoints`，直接违反 PRD FR-14 “最高不超过预冻结上限”并导致意外透支扣款。
- **最小可执行修正**：
  1. 在 `legal_contract_reviews` 增补 `held_points integer NOT NULL DEFAULT 0` 记录预冻结时的真实折后积分；
  2. 阶段实耗结算统一走 `meteringService.settleAggregatedCommit(ctx, { holdId, actualPoints, costCnyMicros, breakdown })`，其中 `QCC_DONE` 按 `Math.min(heldPoints, discountedQccPoints)` 计算、`REVIEW_STARTED` 直接取 `heldPoints`，并构造对应子项 `breakdown`；
  3. 同步修正 `releaseHold` 调用签名为 `meteringService.releaseHold(ctx, { holdId, failureReason })`（传完整 `TenantContext` 而非仅 `tenantId`）。

---

### [P0-2] `connector_invocation_audits` 缺少观测列，且 `PlatformConnectorInvoker` 与 `capability-hub` 现有底座存在 4 处断层

- **证据**：
  - 方案位置：`TECH_DESIGN.md §2.1.1 / §2.1.3 / §2.3.1`、`CODE_DESIGN.md §2`。
  - 真实代码核验：
    1. [`packages/db/src/schema/capability.ts#L112-L144`](../../../packages/db/src/schema/capability.ts#L112-L144) 与 [`capability-audit.repo.ts#L19-L41`](../../../packages/db/src/repositories/capability-audit.repo.ts#L19-L41) 的 `connector_invocation_audits` **没有 `cache_hit` 与成本列**，但 `0070` 迁移未变更该表，导致 `GET /connectors/:id/metrics?days=7` 无法统计缓存命中率与预估上游成本；
    2. [`packages/shared/src/capability.ts#L75-L84`](../../../packages/shared/src/capability.ts#L75-L84) 的 `CONNECTOR_AUDIT_STATUSES` 为 `'SUCCESS' | 'FAILED' | 'TIMEOUT' | 'CIRCUIT_OPEN' | ...`，**不存在 `'ERROR'`**（`CODE_DESIGN.md §2` 第 114 行误写 `'ERROR'`）；
    3. [`packages/shared/src/tenant.ts#L192`](../../../packages/shared/src/tenant.ts#L192) 中 `RedisKeys.capabilityCircuitBreaker(tenantId, connectorId)` 需要 2 个参数（平台连接器传 `PLATFORM_TENANT_ID`），而 [`packages/capability-hub/src/adapters/resilience-executor.ts#L31-L81`](../../../packages/capability-hub/src/adapters/resilience-executor.ts#L31-L81) **已经完整实现**了基于 Redis 滑窗的熔断与超时执行器（使用 `${cbKey}:open` 键），`CODE_DESIGN.md §2` 重复手写且键名与现有熔断器不互通；
    4. [`packages/db/src/repositories/capability-connector.repo.ts#L73-L90`](../../../packages/db/src/repositories/capability-connector.repo.ts#L73-L90) 实际方法名为 `listVisibleInTenant`（非 `listForTenant`），且需核查所有租户侧按 ID/Slug 查询方法避免通过已知 `connectorId` 越权读到 `SYSTEM_INTERNAL` 配置。
- **触发条件与影响**：按现方案实现会导致 DB 缺列无法完成 AC-01（7 天缓存命中率观测）、TS 枚举编译报错、管理端一键熔断与调用通道读不同 Redis Key 导致熔断失效。
- **最小可执行修正**：
  1. 在 `0070_legal_compliance_workbench.sql` 对 `connector_invocation_audits` 增补 `cache_hit boolean NOT NULL DEFAULT false`、`estimated_cost_micros integer NOT NULL DEFAULT 0`（带中文 `COMMENT`）及复合索引 `idx_cia_connector_created (connector_id, created_at DESC)`；
  2. `PlatformConnectorInvoker` 直接注入复用既有 `ResilienceExecutor`（`tenantId: PLATFORM_TENANT_ID`），删除手写熔断/超时逻辑；审计错误态统一使用 `'FAILED'`；
  3. 在 `capabilityConnectorRepository` 的 `listVisibleInTenant` 及所有租户侧 `findById`/`findBySlug` 路径统一追加 `eq(connectors.visibility, 'MARKETPLACE')`，并在 `connectors` 新增 `findSystemInternalBySlugPlatform(tx: PlatformTx, slug)` 专供服务端内部通道使用。

---

### [P0-3] `packages/core-domains` 与 `packages/capability-hub` 存在隐性循环依赖，且文档解析依赖未在 `core-domains` 声明

- **证据**：
  - 方案位置：`TECH_DESIGN.md §1.2`（架构图 `LS_A & LS_Q --> PCI`）、`§2.3.4`（复用 `mammoth` / `pdfjs-dist`）、`§5 T4`。
  - 真实代码核验：
    1. [`packages/capability-hub/src/services/runtime-bridge.service.ts#L31-L36`](../../../packages/capability-hub/src/services/runtime-bridge.service.ts#L31-L36) 已经 `import` 了 `@lingshu/core-domains/catalog-pricing` 与 `@lingshu/core-domains/credit`；若 `packages/core-domains/src/legal/` 再反过来 `import` `@lingshu/capability-hub`，将构成 `core-domains ↔ capability-hub` 双向循环依赖；
    2. [`packages/core-domains/package.json#L89-L99`](../../../packages/core-domains/package.json#L89-L99) 未声明 `mammoth` 和 `pdfjs-dist`（当前仅存在于 [`packages/kb/package.json#L28-L30`](../../../packages/kb/package.json#L28-L30)）。
- **触发条件与影响**：pnpm/Turborepo 构建直接因包循环依赖失败；`core-domains` 编译期找不到 `mammoth`/`pdfjs-dist` 模块。
- **最小可执行修正**：
  1. 严格遵循项目六边形 Port 范式：在 `packages/core-domains/src/legal/ports.ts` 定义 `PlatformConnectorInvokerPort`（仅声明 `invoke<T>(input)` 契约），`LegalAuthorityService` 与 `CounterpartyRiskService` 仅依赖该 Port，由顶层装配层（`apps/api`、`apps/job-worker`、`apps/agent-worker`）注入 `capability-hub` 实例，彻底消除循环依赖；
  2. 在 `packages/core-domains/package.json` 复用仓内既有同版本 `mammoth`（`^1.13.1`）与 `pdfjs-dist`（`^6.5.438`）（不引入新第三方依赖），并继续将新增的 `jszip`、`diff` 作为实现前依赖确认项交用户拍板。

---

### [P1-1] 简称未命中暂挂态 `AWAITING_COUNTERPARTY_CONFIRM` 未闭环

- **证据**：`TECH_DESIGN.md §2.1.2` 描述了公司简称未命中时暂挂为 `AWAITING_COUNTERPARTY_CONFIRM` 供用户 3 选 1 续跑，但 `§2.1.1` 的 `status` 枚举遗漏该状态，`§2.1.3` 接口表遗漏续跑接口，也未定义用户长期不确认时的 Hold 超时释放策略。
- **影响**：简称命中失败场景（AC-03 / FR-06）无法续跑，或导致 985 预冻结 Hold 长期悬空。
- **最小可执行修正**：
  1. `legal_contract_reviews.status` 补齐 `AWAITING_COUNTERPARTY_CONFIRM`，并存 `counterparty_candidates jsonb`；
  2. `§2.1.3` 新增 `POST /contracts/:id/confirm-counterparty`（校验 `retry_company_count < 1`，更新 `counterparty_name`、递增计数并重新入队续跑）；
  3. 明确暂挂超时兜底（如超过 30 分钟未确认，由既有回收扫描任务或延迟任务自动转 `CANCELLED` 并按 `NONE` 释放预冻结 Hold，防止冻结积分长期锁定）。

---

### [P1-2] `LegalCitationPill` 与既有 `InlineSource` 职责重叠

- **证据**：[`packages/ui/src/ai/inline-source.tsx#L1-L80`](../../../packages/ui/src/ai/inline-source.tsx#L1-L80) 已完整实现 Radix `Popover` 悬停防抖、`SourceScope` 互斥打开与 `inspect(key)` 回调；PRD `FR-05` 明确要求“复用 929 `AiMarkdown` + `InlineSource` 句内引用机制，平滑扩展 4 类法务溯源泡泡”。而 `TECH_DESIGN.md §2.3.5` 新建了独立的 `LegalCitationPill`，未说明与 `InlineSource` 的复用关系。
- **影响**：工作台对话流与 `/legal` 审阅台可能出现两套行为、键盘交互和视觉不一致的引用气泡，增加画廊与无障碍测试维护成本。
- **最小可执行修正**：优先扩展 `InlineCitationEntry['kind']` 支持 `'law' | 'case' | 'penalty' | 'company'`，由 `InlineSource` 统一渲染 4 类法务泡泡；若 `/legal` 审阅台需脱离 `AiMarkdown` 单独渲染气泡，直接复用 `<InlineSource>`（配合 `<SourceScope inspect={...}>`）而非另造平行组件。

---

### [P1-3] 980 放行接口描述偏差与 `sys_nav_open` 深链清单遗漏

- **证据**：
  - [`apps/api/src/modules/compliance/merchant-compliance.routes.ts#L44-L54`](../../../apps/api/src/modules/compliance/merchant-compliance.routes.ts#L44-L54) 中 `POST /compliance/check` 与 `POST /compliance/rewrite` 已对 `['workspace.chat', 'content.generate']` 放行（`store_operator` 本身已具备），真正需放行给 `legal.marketing.audit` 的仅是 `GET /compliance/entries` 和 `GET /compliance/whitelistable-words`；
  - [`packages/shared/src/system-capability-pack.ts#L235-L236`](../../../packages/shared/src/system-capability-pack.ts#L235-L236) 维护了 `settings_compliance` 深链，但 `TECH_DESIGN.md §5 T1` 的文件清单未列出该文件。
- **最小可执行修正**：修正 `§2.1.3` 放行清单仅覆盖 2 个词库只读接口；在 T1 补齐 `packages/shared/src/system-capability-pack.ts`（将 `settings_compliance` 指向 `/legal?tab=rules`，并登记 `/legal` 相关深链键）。

---

### [P1-4] 多门店单记录行级防越权（IDOR）与物理销毁防悬空引用

- **证据**：
  - `TECH_DESIGN.md §2.1.3` 仅在 `GET /contracts` 和 `DELETE /contracts/:id` 说明了 `store_manager` 的门店/本人隔离，未对 `GET /contracts/:id`、`PATCH /contracts/:id/elements`、`PATCH /contracts/:id/findings/:findingId`、`POST /contracts/:id/export`、`GET /diffs/:id`、`GET /company-checks` 明确行级校验；
  - `DELETE /contracts/:id` 物理销毁 COS 原件时，若该合同正被某条未删除的 `legal_contract_diffs`（`v1_source_review_id`）作为 V1 引用，会导致比对记录原件丢失。
- **最小可执行修正**：
  1. 在 `packages/core-domains/src/legal/` 封装统一权限守卫 `assertLegalRecordAccess(ctx, record, action: 'READ' | 'WRITE' | 'DELETE')`（`tenant_owner` 全租户放行；`store_manager` 校验 `record.storeId` 属于 `ctx.storeIds`，且 `DELETE` 额外校验 `record.createdBy === ctx.userId`），所有单记录接口强制调用；
  2. `legal.file_purge` 销毁 COS 文件前检查是否仍被未软删的 `legal_contract_diffs` 引用（或防篡改比对创建时将 V1 提取文本快照直接落库至 `legal_contract_diffs`，不强依赖历史原件持续存在）。

---

### [P2-1] `legal-stage.css` 严守 U1-hex 静态门禁

- **证据**：[`scripts/constraints/ui-rules.mjs#L77-L84`](../../../scripts/constraints/ui-rules.mjs#L77-L84) 仅对 `packages/ui/src/tokens.css` 豁免 `U1-hex`。
- **建议**：`packages/ui/src/legal-stage.css` 禁止任何 `#hex`、`rgb()`、`hsl()` 字面量，全部通过 `var(--color-*)` / `var(--ref-*)` 或 `color-mix()` 表达；新增色值须先入 `tokens.css`。

### [P2-2] 异步审查进度可做减法（可选简化）

- **证据**：`TECH_DESIGN.md §2.1.3` 为 4 步异步审查（P95 ≤ 45 秒）新增了 `GET /jobs/:jobId/stream` SSE 与 Redis Pub/Sub 通道。
- **建议**：若已有现成任务进度 SSE 基础设施可直接复用；否则可简化为前端每 2 秒条件轮询 `GET /contracts/:id`（状态达终态或离页即停，离页走 `proactive_broadcast_items` 站内通知），省去长连接断线补帧与 Pub/Sub 维护成本，体验无损。

---

## 4. 必须补齐 / 可简化 / 保持现状清单

- **本次必须补齐（编码前修正 TECH_DESIGN & CODE_DESIGN）**：
  - `P0-1`：阶段实耗结算改走 `settleAggregatedCommit` + `held_points` 折后上限保护；
  - `P0-2`：`0070` 迁移补齐 `connector_invocation_audits` 的 `cache_hit` / `estimated_cost_micros` 列与索引，复用 `ResilienceExecutor`，统一 `'FAILED'` 状态与租户侧 `MARKETPLACE` 全路径过滤；
  - `P0-3`：通过 `PlatformConnectorInvokerPort` 解耦 `core-domains` 与 `capability-hub` 循环依赖，补齐 `core-domains` 对仓内 `mammoth`/`pdfjs-dist` 的依赖声明；
  - `P1-1 ~ P1-4`：补齐 `AWAITING_COUNTERPARTY_CONFIRM` 闭环、收敛 `InlineSource` 复用、补 `system-capability-pack.ts` 清单、明确单记录门店行级防越权与删除原件引用保护。
- **可以删除或延后**：
  - `LegalCitationPill` 独立重复组件可合并入既有 `InlineSource`（减少 1 个组件维护与画廊冗余）；
  - `GET /jobs/:jobId/stream` SSE 通道可按 P2-2 评估降级为 2 秒条件轮询（不改变任何 AC）。
- **保持现状（无需改动）**：
  - 905/903 分期边界（台账预警、15 套模板、Playbook、927 侧边栏留在 903）；
  - 既有 `/api/v1/merchant/compliance/check` 与 `/rewrite` 权限逻辑（无需修改）；
  - 907 Zero-Overwrite 保护与 980 DFA 词库核心引擎。

---

## 5. 依赖确认状态与测试缺口回传

1. **第三方依赖确认（已完成）**：
   - 用户已于 2026-12-29 明确确认在 `packages/core-domains/package.json` 新增 **`jszip`** 与 **`diff`** 两个第三方 npm 依赖（同步复用仓内既有同版本 `mammoth@^1.13.1` 与 `pdfjs-dist@^6.5.438`），无未决依赖阻断项。
2. **业务测试缺口回传（交编排者安排）**：
   - 本 Feature 涉及三角色 × 单/多门店权限矩阵（含 IDOR 防越权）、运行中取消折后阶段实耗结算竞态、TRIAL 一次性配额、OOXML 复杂排版锚点降级及 931/934 原弹窗内联步进回填等高风险组合，当前尚无 `test/TEST_PLAN.md`。建议在实施前或提测验收前安排 `/my-create-test-plan 905` 补齐端到端业务验收用例。

---

## 6. 需求与验收（AC-01 ~ AC-10）复评覆盖核对

| AC 编号 | 对应设计章节与任务 | 覆盖状态 | 复评核验备注 |
|---|---|---|---|
| AC-01 | §2.1.1, §2.3.1, T2, T3 | **通过** | `P0-2` 已闭环（补审计观测列与索引、复用 `ResilienceExecutor`、全路径 `MARKETPLACE` 过滤） |
| AC-02 | §2.3.2, T4 | **通过** | `P0-3` 已通过 `PlatformConnectorInvokerPort` 解除循环依赖 |
| AC-03 | §2.3.2, §2.1.2, T4, T5 | **通过** | `P1-1` 已补齐 `AWAITING_COUNTERPARTY_CONFIRM`、`confirm-counterparty` 接口与 30 分钟超时释放 |
| AC-04 | §2.1.2, §2.3.5, T5, T8 | **通过** | 已采纳 `P2-2` 2s 条件轮询并补齐 `P1-4` 行级防越权 |
| AC-05 | §2.3.4, §2.1.3, T4, T5 | **通过** | `jszip`/`diff` 已获确认，补齐 `mammoth`/`pdfjs-dist` 声明与 `v1_text_snapshot` 保护 |
| AC-06 | §2.3.4, T4, T5 | **通过** | `diff` 依赖已确认，`v1_text_snapshot` 保障原件删除后比对仍可查阅 |
| AC-07 | §2.3.5, §2.1.3, T4, T5, T8 | **通过** | 931/934 原弹窗内联切换设计清晰，零叠层弹窗 |
| AC-08 | §2.3.3, §2.3.5, T6, T8 | **通过** | 已按 `P1-2` 收敛至既有 `InlineSource` 扩展，无重复气泡组件 |
| AC-09 | §2.1.2, §2.1.3, T1, T5 | **通过** | `P0-1`/`P1-3`/`P1-4` 全部闭环（`settleAggregatedCommit` + `held_points` + `system-capability-pack.ts` + `assertLegalRecordAccess`） |
| AC-10 | §2.3.5, T7, T8, T9 | **通过** | 已按 `P2-1` 明确 `legal-stage.css` 零字面量色值，T9 含 `web-design-guidelines` 离线逐行审计 |
