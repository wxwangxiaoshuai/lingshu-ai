# 978: 检索、解析与安全审核模型引擎 — 技术方案评审报告

> Feature：978 | 评审对象：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求真源：[spec/PRD.md](../spec/PRD.md)（v4） | 代码基线：`main@97deb40` | 初评日期：2026-12-07 | 复评日期：2026-12-07（第 3 轮 · v4）

## 1. 总体结论

- **当前复评结论（第 3 轮 · v4 专项）**：**有条件通过**（无 P0 阻断项；第 1 轮全部 P0/P1/P2 均已闭环；针对 v4 新增的 `model_type` + `config_json` + `MODEL_TYPE_MANIFEST` + 方案 B `DROP COLUMN` 专项核查，对照 979 全仓真实代码新发现 **3 项 P1 衔接条件** 与 **1 项 P2 建议**，落实第 7 节所列 3 项明确条件即可直接进入实施，无需再做第 4 轮复评）。
- **初评核心依据（保留历史记录）**：
  - 方案整体架构方向合理、MVP 克制度较好：复用 979 四表与 Redis 限流/熔断底座、新增独立 `modality-pipeline.ts` 避免污染 `chat`/`stream`、995 `renewHold` 仅锁单条 `credit_holds` 行（不锁 `credit_accounts`，经核验与 `commitHold`/`holdExpirySweepJob` 无 AB-BA 死锁环）且零新增第三方 npm 依赖，整体契合 PRD（v3）目标与硬约束。
  - 但对照 979 / 985 / 995 真实代码逐行核查后，发现 **3 项 P0 阻断缺陷**（并发分批与部分结算丢账/错账、0014 Seed 与既有 Zod 校验冲突导致策略无法保存、`ctx.entitlements.quotas` 类型不存在导致编译失败与企业版覆写死代码）以及 **4 项 P1 重要缺口**（COS 文件解析 Port 缺失、`settleAggregatedCommit` 与运行纵览指标口径、管理端 `importVendorModels`/前端文件与 `PricingMeterFormDrawer` 既有锁定冲突、云厂商 OCR/审核鉴权与开源协议契约模糊），必须在编码前修正方案。

- **本次评审重点与未覆盖范围**：
  - **已覆盖**：PRD（v3）FR-01~14 / BR-01~10 / AC-01~08 对应关系；979（`packages/shared`、`packages/db`、`packages/model-runtime`、`apps/api/src/modules/model-gateway`、`apps/web-admin/src/pages/llm-gateway`）、985（`metering.service.ts`、`pricing.service.ts`、`PricingMeterFormDrawer.tsx`）、995（`credit-hold.service.ts`、`credit-commit.service.ts`、`credit-maintenance.jobs.ts`、`credit.repository.ts`）真实代码核验；UI 门禁（`lingshu-ui-ux` v4、`scripts/check-constraints.mjs`、`@lingshu/ui` 复用边界）。
  - **未覆盖**：静态 HTML 原型 `spec/prototype/index.html` 的逐行样式审计（编码后统一走 `web-design-guidelines` 离线逐行审计）；各上游厂商（MinerU / PaddleOCR / Docling / 百炼）线上真实响应体联调（依赖实施期 Fixture 与集成测试验证）。

---

## 2. 关键发现清单（按优先级排序）

| 编号 | 级别 | 类别 | 问题摘要 | 证据位置 |
|---|---|---|---|---|
| F-01 | **P0** | 并发 / 计费正确性 | `executeModalityWithGovernance` 跨候选 Fallback 与 `embedBatch` 中途失败/Abort 存在部分用量丢账、错账及并发 worker 死代码 | `CODE_DESIGN.md:671, 719-726, 895, 965-1017` |
| F-02 | **P0** | 契约冲突 | `0014` Seed 写入 `default_max_output_tokens = 0`，与既有 `ProfileBodySchema`（`min(64)`）冲突导致策略无法保存；非对话模型资产表单同源冲突 | `CODE_DESIGN.md:239, 249` vs `model-gateway.routes.ts:56, 70, 77, 92` & `ModelAssetFormDrawer.tsx:71-78` |
| F-03 | **P0** | 编译 / 死代码 | `resolveEffectiveRateLimits` 读取不存在的 `ctx.entitlements.quotas`，`tsc` 编译失败且企业版定制并发覆写无数据来源 | `CODE_DESIGN.md:577-580` vs `packages/shared/src/tenant.ts:7-10` & `auth-guard.ts:211-213` |
| F-04 | **P1** | 架构边界 / 安全 | `ocr.parse` 与 `moderation.check` 缺少租户隔离的 `ModelFileResolverPort`（COS `cosFileId` 解析断层 + 潜在 IDOR 风险） | `TECH_DESIGN.md:164`、`CODE_DESIGN.md:1035-1068` vs `runtime-pipeline.ts:41-49` |
| F-05 | **P1** | 账实一致 / 观测 | `settleAggregatedCommit` 未校验 `breakdown` 汇总一致性；运行纵览 `getOverviewMetrics` 忽略 `computedPoints` 会呈现“有成本无积分”假倒挂 | `CODE_DESIGN.md:396-466` vs `model-gateway.service.ts:694-716` |
| F-06 | **P1** | 控制面 / 前端遗漏 | `importVendorModels` 漏改前缀推导、`updateModel` 漏校验已引用策略、T7 漏列 2 个前端抽屉且 `PricingMeterFormDrawer` 存在硬编码锁定冲突 | `model-gateway.service.ts:353, 466-498`、`PricingMeterFormDrawer.tsx:93, 315, 351`、`TECH_DESIGN.md:276` |
| F-07 | **P1** | 协议契约缺口 | `ocr_cloud_aliyun` / `moderation_cloud` 鉴权方式（单 API Key vs AK/SK）及开源 OCR 三引擎请求/响应契约、审核默认阈值未落位 | `CODE_DESIGN.md:1070-1101` |
| F-08 | **P2** | 边界体验 | 内网无鉴权开源 OCR/Rerank 渠道被 `CreateProviderBodySchema` 的 `apiKey.min(4)` 误拦 | `model-gateway.routes.ts:32` |
| F-09 | **P2** | 参数与 TTL 加固 | `renewHoldImpl` 未校验 `maxLifetimeSeconds` 合法性；`redis-rate-limiter.ts` 固定 `EXPIRE concKey 300` | `CODE_DESIGN.md:326-329`、`redis-rate-limiter.ts:50` |
| F-10 | **P2** | UI 复用与元数据 | 720px 文档解析试跑上传与进度条需显式绑定 `@lingshu/ui` `FileUploader`/`Progress`；`0014` 顺手刷新 4 个既有枚举列中文 `COMMENT` | `packages/ui/src/{file-uploader,progress}.tsx`、`scripts/check-constraints.mjs:185` |

---

## 3. 详细评审意见与可执行修正动作

### [P0-1] `executeModalityWithGovernance` 与 `executeEmbeddingBatches` 并发/失败/部分结算逻辑缺陷

- **证据**：
  - `CODE_DESIGN.md:671`：`partialProgress` 定义在候选循环外，未按候选重置。
  - `CODE_DESIGN.md:719-726`：切备候选时对旧 `activeHold` 无条件执行 `releaseHold(..., forceCancel: true)`。
  - `CODE_DESIGN.md:895-913`：`finally` 中失败时使用 `partialProgress` 与 `lastCandidate` 结算，但 `AGGREGATE_TO_PARENT` 失败抛出异常时未将已实算的 `{ points, costCnyMicros }` 回传给上层父任务。
  - `CODE_DESIGN.md:965-1017`：`executeEmbeddingBatches` 的 `worker()` 中未 `try/catch` 写入 `firstError`，导致 `line 967` 的 `if (firstError || ...)` 在并发执行期间恒为 `false`，且无局部 `AbortController` 中止在途兄弟批次。
- **触发条件与影响**：
  1. 主渠道完成 2/3 批后第 3 批 503 切备渠道 → 主渠道已消耗的 2 批 Token 被免费释放且零观测记录；若备渠道第 1 批即失败，`finally` 会拿主渠道残留的 `partialProgress` 按备渠道费率错账结算。
  2. `AGGREGATE_TO_PARENT` 下 `embedBatch` 已跑完 2/3 批后 Abort/失败 → 底座记录了子调用日志与 `computedPoints`，但抛出普通 `AppError` 未携带部分计费摘要，上层 `kb.ingest` 无法将其纳入 `settleAggregatedCommit`，直接破坏 **AC-05（账实误差 = 0）** 与 **BR-04（不丢已消耗成本）**。
  3. 第 1 批返回维度不匹配（`MODEL_EMBEDDING_DIMENSION_MISMATCH`）时，其余 2 个并发 worker 不会中止，继续拉取剩余批次浪费上游算力。
- **可执行修正动作**：
  1. **禁止已产生部分消耗后静默切候选**：在 `executeModalityWithGovernance` 候选循环内每次迭代重置 `attemptPartialProgress = null`；若某候选在产生 `attemptPartialProgress`（`> 0`）后失败，**不再继续 Fallback 到下一个候选**（或先对当前候选完成部分结算/记录独立观测后再中止，避免跨候选串账）。
  2. **异常携带部分聚合账单**：新增/扩展 `AppError.detail`（如 `partialBillingSummary: { invocationId, modelKey, points, costCnyMicros }`），当 `AGGREGATE_TO_PARENT` 在产生部分消耗后失败/Abort 时写入 `detail`，供上层父任务在异常分支同样汇总进 `settleAggregatedCommit`。
  3. **修复 `executeEmbeddingBatches` 并发早停**：在函数内创建 `localAc = new AbortController()`，与 `input.signal` 组合为 `batchSignal = AbortSignal.any([input.signal, localAc.signal])`；`worker()` 内 `try/catch` 捕获首个错误时立即赋值 `firstError = err; localAc.abort(err);`，确保兄弟 worker 与在途 HTTP 请求立即中止。

---

### [P0-2] `0014` Seed 与既有 `ProfileBodySchema` / `ModelAssetFormDrawer` 校验冲突

- **证据**：
  - `CODE_DESIGN.md:239, 249`：`0014` Seed 为 `kb.embedding`、`kb.rerank` 写入 `default_max_output_tokens = 0`。
  - 真实代码 `apps/api/src/modules/model-gateway/model-gateway.routes.ts:92`：`defaultMaxOutputTokens: z.coerce.number().int().min(64).max(1_000_000).optional()`。
  - 真实代码 `model-gateway.routes.ts:56, 70, 77` 与 `apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx:71-82`：强制要求 `contextWindowTokens >= 1024`、`maxOutputTokens >= 64` 且 `maxOutputTokens <= contextWindowTokens`。
- **触发条件与影响**：
  - 运营在管理端打开系统内置策略 `kb.embedding` 或 `kb.rerank`（从库读出 `defaultMaxOutputTokens = 0`）并保存主备模型链时，后端 `PATCH /model-gateway/profiles/:profileKey` 直接 422 拦截，**AC-07 核心闭环阻断**。
  - 注册无输出 Token 概念的专用向量/重排/OCR/审核模型（如 512 上下文的 BGE 模型或 MinerU OCR）时，前后端校验误拦。
- **可执行修正动作**：
  1. `ProfileBodySchema.defaultMaxOutputTokens` 下限改为 `min(0)`（仅当 `requiredCapabilities` 含 `chat`/`vision`/`reasoning` 时要求 `>= 64`），同步核查 `param-merger.ts:55` 对 `defaultMaxOutputTokens = 0` 的行为（仅在调用 LLM/VLM 时取 `>= 1`）。
  2. `CreateModelBodySchema` / `UpdateModelBodySchema` / `ImportModelsBodySchema` 与 `ModelAssetFormDrawer.tsx`：非对话类专用模型（不含 `chat`/`vision`/`reasoning`）允许 `maxOutputTokens >= 0`（默认 `0`）、`contextWindowTokens >= 0`（允许 512 等小上下文向量/重排模型），并在抽屉中按能力隐藏无关的「最大输出上限」输入框。

---

### [P0-3] `resolveEffectiveRateLimits` 读取不存在的 `ctx.entitlements.quotas`

- **证据**：
  - `CODE_DESIGN.md:577-580`：读取 `(ctx.entitlements?.quotas as Record<string, number | undefined> | undefined)?.['kbIngestConcurrency']`。
  - 真实代码 `packages/shared/src/tenant.ts:7-10`：`TenantEntitlements` 仅包含 `{ readonly planCode?: PlanCode }`，无 `quotas` 字段。
  - 真实代码 `apps/api/src/plugins/auth-guard.ts:211-213`：`req.tenantContext.entitlements` 仅构造 `{ planCode: quota.planCode }`。
- **触发条件与影响**：
  - TypeScript 严格模式编译直接失败；且即使补充类型，若入口不注入该字段，PRD FR-06 / BR-07 承诺的“尊重企业版定制权益覆写”实为死代码。
- **可执行修正动作**：
  1. 在 `packages/shared/src/tenant.ts` 的 `TenantEntitlements` 中显式新增可选字段 `readonly kbIngestConcurrency?: number;`（纳入 T1）。
  2. 在 `apps/api/src/plugins/auth-guard.ts`（以及后续 Worker 上下文构造处）从 `identity.tenant.entitlementsSnapshot` 解析并透传 `kbIngestConcurrency`（若存在且为正整数）（纳入 T4/T6）。
  3. `resolveEffectiveRateLimits` 强类型读取 `ctx.entitlements?.kbIngestConcurrency`，消除 `as Record<...>` 强转。

---

### [P1-1] 缺少租户隔离的 `ModelFileResolverPort`（`cosFileId` 解析断层与 IDOR 风险）

- **证据**：
  - `PRD.md:86-87`（FR-03/FR-04）、`PRD.md:235`（AC-03）要求 `ocr.parse` 与 `moderation.check` 支持传入 993 `cosFileId`。
  - `packages/model-runtime/src/core/runtime-pipeline.ts:41-49` 的 `PipelineDeps` 无任何文件存储解析 Port，`TECH_DESIGN.md` 与 `CODE_DESIGN.md` 均未定义 `cosFileId` 如何转为可访问的签名 URL 或 Buffer。
- **触发条件与影响**：
  - 实施阶段若在 `packages/model-runtime` 直接查 `storage_files` 表会破坏包边界与领域解耦；若未以 `ctx.tenantId` 校验文件归属，可能被恶意传入其他租户的 `cosFileId` 导致跨租户文件泄漏（IDOR）。
- **可执行修正动作**：
  - 在 `packages/model-runtime/src/types.ts` 新增窄接口 `ModelFileResolverPort`：
    `resolveFileForInference(ctx: TenantContext, fileId: FileId): Promise<{ signedUrl: string; mimeType: string; sizeBytes: number; fileName?: string }>`
  - 在 `apps/api` 中复用 993 Storage 服务实现该 Adapter（强制按 `ctx.tenantId` 显式过滤校验文件归属并签发短时只读 URL），通过显式工厂注入 `PipelineDeps`。

---

### [P1-2] `settleAggregatedCommit` 汇总一致性校验与运行纵览 `computedPoints` 口径断层

- **证据**：
  - `CODE_DESIGN.md:396-466`：`settleAggregatedCommitImpl` 接收 `actualPoints`、`costCnyMicros` 与 `breakdown`，未校验三者加总一致。
  - 真实代码 `apps/api/src/modules/model-gateway/model-gateway.service.ts:694-716` 与 `packages/db/src/repositories/model-runtime.repository.ts:756`：`getOverviewMetrics` 仅累加 `chargedPoints`；而聚合子调用落库 `chargedPoints = 0`、`computedPoints = subRes.points`（`CODE_DESIGN.md:781, 799, 840-841`）。
- **触发条件与影响**：
  - 若调用方漏累加某笔子调用，`settleAggregatedCommit` 静默放行将破坏 AC-05 零误差账实对账。
  - 管理端「运行纵览」KPI 与策略成本排行中，`kb.embedding` / `doc.ocr` 聚合子调用计入了真实采购成本却显示 `0` 积分，误导运营以为发生毛利倒挂。
- **可执行修正动作**：
  1. `settleAggregatedCommit` 增加前置不变量校验：`breakdown` 非空时强制校验 `SUM(breakdown.points) === actualPoints` 且 `SUM(breakdown.costCnyMicros) === costCnyMicros`（不等抛 `VALIDATION_FAILED`）；当 `actualPoints === 0` 时要求 `costCnyMicros === 0` 方可走 `RELEASED_ZERO_USAGE`。
  2. `modelInvocationLogRepository.listMetricsWindowPlatform` 同步查询 `computedPoints`，在 `getOverviewMetrics` 中明确区分 `totalDirectChargedPoints` 与 `totalAggregatedComputedPoints`（或在 `profileRanking` 中汇总 `chargedPoints + (computedPoints ?? 0)` 并标注“含聚合归因积分”）。

---

### [P1-3] 管理端控制面与前端任务遗漏、以及 `PricingMeterFormDrawer` 既有锁定冲突

- **证据**：
  - `apps/api/src/modules/model-gateway/model-gateway.service.ts:353`：`importVendorModels` 仍调用 `buildModelKey(provider.providerCode, slug)`（默认前缀 `llm`）。
  - `model-gateway.service.ts:466-498`：`updateModel` 仅在 `status === 'DISABLED'` 时检查引用，未拦截移除被生效策略依赖的 `capabilities` 或 `supportedDimensions` / `embeddingFamily`。
  - `TECH_DESIGN.md:276`（T7）漏列 `ProviderDetailDrawer.tsx`（当前无 `customHeaders` 表单字段，违反 FR-09）与 `ModelAssetFormDrawer.tsx`。
  - `apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx:93, 309-311, 315, 351`：`isLockedModel` 时锁定 `mode` 下拉（`disabled={isEdit || isLockedModel}`）、仅 `mode === 'LLM_TOKEN'` 才加载关联模型下拉、顶部提示硬编码「元 / 百万 Token」。
- **可执行修正动作**：
  1. `importVendorModels` 同步改用 `buildModelKey(provider.providerCode, slug, inferModelKeyPrefix(caps))`。
  2. `updateModel` 修改 `capabilities` 或 `capabilityConfigJson` 时，若该模型正被 `ACTIVE` 策略引用，复用 `validateEmbeddingProfileConstraints` 与能力校验拦截破坏性变更。
  3. T7 补全 `ProviderDetailDrawer.tsx`（含键值对 `customHeaders` 编辑，采用 `@lingshu/ui` 控件）与 `ModelAssetFormDrawer.tsx`；在 `PricingMeterFormDrawer.tsx` 解除 `isLockedModel` 对 `mode` 下拉的禁用、为 `FLAT_UNIT` 补齐可选关联模型资产下拉（支持清除回手工输入）、按 `mode` 切换 COPY-10 提示并将 `FLAT_UNIT` 原位配价初始 `unitCostYuan` 留空防误存假价。

---

### [P1-4] 云厂商 OCR / 审核鉴权契约与开源 OCR 协议细节缺口

- **证据**：
  - `CODE_DESIGN.md:1070-1101` 对 `ocr_open_http`、`ocr_cloud_aliyun`、`moderation_cloud` 仅给 3 行注释，未说明鉴权模型与最小协议映射。
  - `model_providers` 表仅含单个 `encrypted_api_key` 字段，无法原生承载阿里云/腾讯云标准 OpenAPI 的 `AccessKeyId + AccessKeySecret` 双凭证签名。
- **可执行修正动作（兼做 MVP 减法收口）**：
  1. 明确 `ocr_cloud_aliyun` / `moderation_cloud` 首期采用 **HTTP Bearer / 自定义 Header 鉴权契约**（对接阿里云百炼 API Key 端点或企业网关适配层），严禁引入重型云厂商原生 SDK；若确需 AK/SK，在设计中显式约定 `apiKey` 编码格式或暂延后至具体供应商采购确认后再补。
  2. 在 `CODE_DESIGN.md` 补全 `ocr_open_http` 对 MinerU / PaddleOCR / Docling 三种引擎的最小请求体（URL vs multipart）与响应文本抽取字段映射表，以及 `moderation` 默认三态阈值常量（如 `review >= 4000 bps`、`block >= 8000 bps`）。

---

### [P2] 建议改进与顺手加固项

- **F-08（内网开源渠道免密支持）**：`model-gateway.routes.ts:32` 要求 `apiKey.min(4)`，内网自建 MinerU / PaddleOCR / Docling 可能无鉴权；建议当 `protocol` 为 `ocr_open_http` 或 `rerank_standard` 时允许 `apiKey` 为空串（存空密文，掩码显示「无鉴权」）。
- **F-09（参数校验与并发 ZSET TTL）**：`renewHoldImpl` 显式校验 `maxLifetimeSeconds` 为 `60..86400` 整数；`packages/model-runtime/src/infra/redis-rate-limiter.ts:50` 的 `EXPIRE concKey 300` 改为 `math.max(300, math.ceil((expireAtMs - nowMs) / 1000) + 60)`，防止未来长程调用超过 300s 导致并发键提前过期。
- **F-10（UI 组件复用与迁移元信息）**：T7 明确 720px 文档解析试跑文件上传复用 `@lingshu/ui` 既有 `FileUploader`（`packages/ui/src/file-uploader.tsx`），相似度/重排/审核分值条复用 `Progress`（`packages/ui/src/progress.tsx`），杜绝裸 `<input type="file">` 触发 L3/U4 门禁；`0014` 顺手更新 `model_providers.protocol`、`model_assets.capabilities`、`model_routing_profiles.pool_override`、`model_invocation_logs.billing_mode` 的 `COMMENT ON COLUMN`。

---

## 4. 本次取舍矩阵

| 分类 | 具体事项 | 说明 |
|---|---|---|
| **本次必须补齐** | P0-1 ~ P0-3、P1-1 ~ P1-4 | 直接影响编译通过、账实 0 误差（AC-05）、策略保存闭环（AC-07）与 COS 租户安全（AC-03） |
| **可以简化 / 延后** | `ocr_cloud_aliyun` / `moderation_cloud` 原生 AK/SK 签名 SDK | 首期统一走标准 HTTP Bearer/Header 契约与 VLM 兜底闭环；待采购具体云厂商原生接口时再按 Port 扩展 |
| **保持现状** | 979 `runtime-pipeline.ts` / `stream-pipeline.ts` 独立保留；995 `renewHold` 单行 `FOR UPDATE` 锁设计 | 经核验无死锁风险且隔离度好，保持原设计 |

---

## 5. 业务测试缺口回传

- 现有 AC-01 ~ AC-08 覆盖面较完整，但在实施验证与业务测试阶段需补充 3 个高风险负例场景（可由编排者安排纳入 `my-create-test-plan` 或集成测试）：
  1. `embedBatch` 在 `AGGREGATE_TO_PARENT` 模式下完成 2/3 批后 Abort / 第 3 批非重试失败 → 验证兄弟并发 worker 立即中止、异常携带部分计费摘要、父任务 `settleAggregatedCommit` 账实误差仍为 0；
  2. 跨租户传入另一租户的 `cosFileId` 调用 `ocr.parse` / `moderation.check` → 验证 `ModelFileResolverPort` 拒绝越权访问；
  3. 管理端编辑并保存系统内置策略 `kb.embedding` / `kb.rerank`（`default_max_output_tokens = 0`）+ 通过「同步厂商模型」导入向量/重排模型 → 验证前缀自动为 `emb.*`/`rerank.*` 且策略可正常保存。

---

## 6. 第 2 轮复评核验记录（2026-12-07）

逐项核对修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)，全部历史发现均已闭环：

| 编号 | 原级别 | 复评状态 | 复核依据（修订后方案与代码设计定位） |
|---|---|---|---|
| F-01 | P0 | **已解决** | `CODE_DESIGN.md` 模块四将 `attemptPartialProgress` 收敛至候选循环内、产生正向消耗后禁止静默切备候选，并在 `catch` 中完成部分结算且将 `partialBillingSummary` 写入 `AppError.detail` 回传父任务；模块五 `executeEmbeddingBatches` 增加 `localAc` 局部早停与 `worker()` `try/catch` 立即中止在途批次；`TECH_DESIGN.md` §2.3.3/§2.3.4/T4/T5 已同步。 |
| F-02 | P0 | **已解决** | `CODE_DESIGN.md` 模块六与 `TECH_DESIGN.md` §2.3.5/T6/T7 明确放宽 `ProfileBodySchema.defaultMaxOutputTokens` 至 `min(0)`（仅对话/视觉/推理策略校验 `>= 64`）及非对话模型 `contextWindowTokens >= 0`、`maxOutputTokens >= 0`。 |
| F-03 | P0 | **已解决** | `CODE_DESIGN.md` 模块一/四与 `TECH_DESIGN.md` §2.3.1/§2.3.3/T1/T4 新增 `TenantEntitlements.kbIngestConcurrency`（`packages/shared/src/tenant.ts`）并由 `auth-guard.ts` 透传，`resolveEffectiveRateLimits` 强类型读取消除编译错误与死代码。 |
| F-04 | P1 | **已解决** | `CODE_DESIGN.md` 模块三/五与 `TECH_DESIGN.md` §2.3.2/§2.3.4/T3 新增租户隔离 `ModelFileResolverPort` 与 `model-file-resolver.adapter.ts`，强制以 `ctx.tenantId` 校验 `cosFileId` 归属防 IDOR。 |
| F-05 | P1 | **已解决** | `CODE_DESIGN.md` 模块三为 `settleAggregatedCommitImpl` 补充 `breakdown` 汇总一致性与正成本零积分拦截校验；模块六与 `TECH_DESIGN.md` §2.3.1/§2.3.5/T2/T6 补齐 `listMetricsWindowPlatform` 与 `getOverviewMetrics` 的 `computedPoints` 聚合口径。 |
| F-06 | P1 | **已解决** | `CODE_DESIGN.md` 模块六与 `TECH_DESIGN.md` §2.3.5/T6/T7 补齐 `importVendorModels` 前缀推导、`updateModel` 生效策略不变量守卫、T7 纳入 `ProviderDetailDrawer.tsx`（含 `customHeaders`）与 `ModelAssetFormDrawer.tsx`，并明确 `PricingMeterFormDrawer` 解除 `isLockedModel` 对 `mode` 的禁用及开放 `FLAT_UNIT` 可选模型关联。 |
| F-07 | P1 | **已解决** | `CODE_DESIGN.md` 模块五与 `TECH_DESIGN.md` §2.3.4 明确首期 `ocr_cloud_aliyun`/`moderation_cloud` 走 HTTP Bearer/Header 契约（零重型云 SDK）、补全 MinerU/PaddleOCR/Docling 三引擎端点与字段映射及 `MODERATION_DEFAULT_THRESHOLDS`（`4000`/`8000 bps`）。 |
| F-08 ~ F-10 | P2 | **已解决** | 已同步纳入 `ocr_open_http`/`rerank_standard` 免密空 `apiKey`、`renewHoldImpl` `maxLifetimeSeconds` 范围校验、`redis-rate-limiter.ts` 动态 ZSET TTL、`FileUploader`/`Progress` 复用约束与 `0014` 既有 4 列中文 `COMMENT` 刷新。 |

**复评结论**：**通过**（P0 = 0，P1 = 0，P2 = 0）。实施期仍须覆盖第 5 节登记的 3 项高风险负例验证。

---

## 7. 第 3 轮评审记录：v4 专项深度复核（2026-12-07）

针对 v4 引入的 **`model_type` + `config_json` + `MODEL_TYPE_MANIFEST` + 方案 B 直接 `DROP COLUMN context_window_tokens, max_output_tokens`**，全仓检索了 `packages/` 与 `apps/` 的所有既有引用，核查结果如下：

### 7.1 新发现清单（0 P0 / 3 P1 / 1 P2）

| 编号 | 级别 | 类别 | 问题摘要 | 真实代码证据 |
|---|---|---|---|---|
| **V4-01** | **P1** | 厂商同步发现契约 | `inferModelCapabilities` 无条件为所有模型塞入 `['chat', 'structured']`，导致 `discoverVendorModels` 发现的向量/重排/OCR/审核模型会被误判为 `llm`；且 `DiscoveredVendorModel` 与 `ProviderDetailDrawer` 仍携带旧 `contextWindowTokens`/`maxOutputTokens`、缺 `inferredModelType` 与 `defaultConfigJson` | `packages/model-runtime/src/protocols/presets.ts:63`、`discovery.ts:119-121`、`types.ts:186-193`、`ProviderDetailDrawer.tsx:184` |
| **V4-02** | **P1** | Schema 不变量缺失 | `LlmModelConfigSchema` 漏掉跨字段校验 `maxOutputTokens <= contextWindowTokens`（原 `ModelAssetFormDrawer.tsx:79` 有此守卫）；`EmbeddingModelConfigSchema` 漏掉 `supportedDimensions.includes(defaultDimensions)` 校验 | `CODE_DESIGN.md` 模块一 vs `ModelAssetFormDrawer.tsx:79` |
| **V4-03** | **P1** | 方案 B 删列波及点 | `ProvidersAndModelsTab.tsx:145` 表格列直接渲染 `r.contextWindowTokens / r.maxOutputTokens`（删列后会渲染异常）；`candidate-planner.ts:289, 296` 与 `runtime-pipeline.test.ts:66-67` 直接读取 `asset.maxOutputTokens` | `ProvidersAndModelsTab.tsx:145`、`candidate-planner.ts:289, 296`、`api/model-gateway-api.ts:54-55, 157-158` |
| **V4-04** | **P2** | 空配置容错 | `0014` 迁移后若开发库残留 `config_json = '{}'` 的存量 `llm` 行，`candidate-planner.ts` 读取 `maxOutputTokens` 须带安全兜底（`?? 8_192`），避免未重配前出现 `NaN` | `candidate-planner.ts:289` |

### 7.2 有条件通过的落实条件（负责人：实施研发 / 随 T1–T7 落实）

1. **条件 1（解决 V4-01）**：在 `packages/model-runtime/src/protocols/presets.ts` 中先按协议与模型名关键字（`embed`/`bge`/`e5`/`rerank`/`ocr`/`mineru`/`paddle`/`docling`/`moderation`/`guard`）推断 `inferredModelType: ModelType`，再按 `MODEL_TYPE_MANIFEST[modelType].defaultCapabilities` 构造 `inferredCapabilities`（不再无条件塞入 `chat`/`structured`）；同步升级 `DiscoveredVendorModel`、`AdminDiscoveredModelDto` 与 `ProviderDetailDrawer.tsx` 透传 `inferredModelType` 与 `defaultConfigJson`（移除旧 `contextWindowTokens`/`maxOutputTokens`）。
2. **条件 2（解决 V4-02）**：在 `packages/shared/src/model-runtime.ts` 为 `LlmModelConfigSchema` 补齐 `.refine((v) => v.maxOutputTokens <= v.contextWindowTokens, ...)`，为 `EmbeddingModelConfigSchema` 补齐 `.refine((v) => v.supportedDimensions.includes(v.defaultDimensions), ...)`。
3. **条件 3（解决 V4-03 / V4-04）**：
   - `ProvidersAndModelsTab.tsx:145` 将原「上下文 / 最大输出」列升级为按 `modelType` 渲染的通用「规格摘要」列（如 `llm`：`128K / 8K`、`embedding`：`1024维 · 32条/批`、`rerank`：`≤100篇/次`、`ocr`：`MinerU · ≤20页`、`moderation`：`文本/图片`）；
   - `candidate-planner.ts:289, 296` 改为从 `asset.configJson` 安全读取 `maxOutputTokens`（`llm` 缺省兜底 `8_192`，非 `llm` 取 `0`），并同步更新 `model-gateway-api.ts` 与 `runtime-pipeline.test.ts` 的字段引用。

**第 3 轮结论**：**有条件通过**（满足上述 3 项条件即可直接实施，无需第 4 轮复评）。
