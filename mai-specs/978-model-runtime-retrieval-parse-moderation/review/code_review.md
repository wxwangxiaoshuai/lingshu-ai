# 978: 检索、解析与安全审核模型引擎 — 代码评审报告

> Feature：978（`mai-specs/978-model-runtime-retrieval-parse-moderation`）
> 需求真源：[spec/PRD.md](../spec/PRD.md)（v5） | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](design_review.md)
> 初评日期：2026-12-07 | 第 2 轮复评：2026-12-07 | 第 3 轮（v5 专项 + 复评）：2026-12-07 | 当前结论：**有条件合并（P0 = 0，P1 = 0，2 项 P2 非阻断）**

---

## 1. 总体结论

- **当前复评结论（第 3 轮复评 · v5 专项闭环）**：**有条件合并**（P0 = 0，P1 = 0；第 3 轮发现的 CR-08 与 CR-09 已全部修复并通过复核与门禁验证，仅余 2 项 P2 非阻断优化项，详见第 7 节）。
- **合并成立条件**：
  1. 在真实 PG 16 + Redis 7 环境执行 `0014_model_runtime_retrieval_parse_moderation.sql` 迁移与 `model-gateway.pg-redis.integration.test.ts`（覆盖 AC-05 / AC-06 / NFR-01 / NFR-02）并完成 `/llm-gateway` 浏览器端到端走查（AC-07）；
  2. 同工作区并发进行的 `packages/db/src/client.ts` `TX_SCOPE_BRAND` 改造（影响 `core-domains` 与 `apps/api` 其他非 978 模块）收口后，整仓 `pnpm typecheck` 全绿（Feature 978 自身全部模块已 0 类型错误）。
- **初评核心依据（保留历史记录）**：
  - 整体实现与 PRD v4、`TECH_DESIGN.md` 及 `design_review.md`（含第 3 轮 v4 3 项衔接条件）高度对齐：`model_type` + `config_json` + `MODEL_TYPE_MANIFEST`、995 单行 `FOR UPDATE` `renewHold`、985 `settleAggregatedCommit` 汇总强校验、`ModelFileResolverPort` 租户隔离、L3 防逃逸与 U1–U5 门禁均已落位，核心单测与 `pnpm check:constraints` 通过。
  - 但在深入推演失败路径与运行全量类型检查时，确认 **3 项阻断缺陷**：
    1. **CR-01（P0）**：`moderation-driver.ts` VLM 兜底审核在模型拒答或输出非 JSON 时静默返回 **`pass`**（Fail-Open，直接违背 BR-06 / AC-04），且 `clampBps` 会将 `scoreBps: 1` 误放大 10,000 倍成 `block`；
    2. **CR-02（P0）**：`modality-pipeline.ts` 将 `settleCommit` / `calculateSubCallMetering` 放在候选 `try/catch` 内，计费瞬态异常会导致对已成功的调用误切备重跑或 `releaseHold` 免单漏账；
    3. **CR-03（P0）**：`@lingshu/model-runtime` `tsc --noEmit` 编译失败（`modality-pipeline.test.ts:322` 类型错误）。
- **合并成立条件**：修复 CR-01 ~ CR-05 并通过全量 `typecheck`、单测及真库 PG/Redis 集成验证后复评。

---

## 2. 范围、基线与验证证据

- **比较基线**：`HEAD = 67e42207b9471786278f0c25670b458ff7fba1c1`（`main`）
- **工作区范围**：
  - Staged：无
  - Unstaged：42 个已跟踪文件修改（`+3041 / -438`），`git diff` SHA-256 指纹：`873f88fdaadc8705aa9fd476e5d247b7ff2722cc7fedd1e94a68369c1bd8bf05`
  - Untracked（归属 978）：14 个新增代码/迁移/测试文件（`0014_*.sql`、`modality-pipeline*.ts`、`capabilities/{embedding,rerank,ocr,moderation}.ts`、`protocols/{embedding,rerank,ocr,moderation}-driver.ts`、`model-file-resolver.adapter.ts`、`metering-rollup.test.ts`、`packages/shared/src/model-runtime.test.ts`）+ `mai-specs/978-*`
  - 工作区无关未跟踪文件（未纳入本次评审）：`.cursor/settings.json`、`mai-specs/977-model-runtime-async-media-speech/`
- **已执行检查记录**：
  | 检查项 | 命令 | 退出码 | 结果 |
  |---|---|---|---|
  | L3 + U1–U5 + UI 规范门禁 | `pnpm check:constraints` | `0` | 通过（SQL: 14, TS: 528, UI: 233；8/8 规则单测通过） |
  | 共享/计费/底座单测 | `pnpm --filter @lingshu/shared test && pnpm --filter @lingshu/billing test && pnpm --filter @lingshu/model-runtime test` | `0` | 通过（32 + 33 + 22 = 87 项通过） |
  | API 聚合结算与续约单测 | `pnpm --filter @lingshu/api exec vitest run src/modules/catalog-pricing/metering-rollup.test.ts` | `0` | 通过（2/2 通过） |
  | 跨包 TypeScript 类型检查 | `pnpm --filter @lingshu/{shared,db,billing,core-domains,model-runtime,api,web-admin} typecheck` | **`2`** | **失败**：`@lingshu/model-runtime` 报错 `src/core/modality-pipeline.test.ts(322,22)`；其余 6 包通过 |
- **验收条件（AC-01 ~ AC-08）覆盖矩阵**：
  | AC | 实现落位 | 当前证据 | 缺口 / 结论 |
  |---|---|---|---|
  | AC-01（Embedding 分批/维度/Abort） | `capabilities/embedding.ts`, `candidate-planner.ts`, `model-gateway.service.ts` | 单测通过（LLM_TOKEN 路径） | 存在 **CR-04**（FLAT_UNIT 部分结算按全量条数算）；缺真库 PG/Redis 集成 |
  | AC-02（Rerank 双协议与超限） | `capabilities/rerank.ts`, `protocols/rerank-driver.ts` | 单测通过（Mock 驱动） | `rerank-driver.ts` 双协议 HTTP 解析未见独立 Fixture 单测 |
  | AC-03（OCR 三路驱动与脱敏） | `capabilities/ocr.ts`, `protocols/ocr-driver.ts`, `model-file-resolver.adapter.ts`, `redactor.ts` | 单测覆盖 IDOR/MIME/PDF 脱敏 | 三路驱动（MinerU/PaddleOCR/Docling/Aliyun/VLM）缺 Fixture 单测 |
  | AC-04（Moderation 归一化与 Fail-Close） | `capabilities/moderation.ts`, `protocols/moderation-driver.ts` | 单测覆盖标准路径 | **CR-01（P0）阻断**：VLM 兜底解析失败会 Fail-Open 返回 `pass` 且 `scoreBps` 误放大 |
  | AC-05（聚合结算与 `renewHold`） | `credit-hold.service.ts`, `metering.service.ts`, `modality-pipeline.ts` | `metering-rollup.test.ts` 通过 | **CR-02（P0）阻断**；缺真 PG/Redis 跨模块与僵尸 Hold 回收集成测试 |
  | AC-06（`kb_ingest` 隔离与套餐分档） | `candidate-planner.ts`, `redis-rate-limiter.ts`, `auth-guard.ts` | 策略解析纯函数单测通过 | 缺 Redis 7 真实并发隔离（NFR-02）与 P95 ≤ 30ms 压测（NFR-01） |
  | AC-07（管理端增量 UI 与四形态试跑） | `apps/web-admin/src/pages/llm-gateway/*`, `PricingMeterFormDrawer.tsx` | 静态审查 + `typecheck` + U1–U5 通过 | **CR-05（P1）** 去研发化与向量试跑 8 维预览缺口；缺浏览器全流程走查 |
  | AC-08（L3 门禁与 UI 逐行审计） | `scripts/check-constraints.mjs` + 11 个前端文件 | `pnpm check:constraints` 通过；已完成离线逐行审计 | 存在 CR-05（P1）与 CR-07（P2）待修 |

---

## 3. 关键发现（按严重程度排序）

### [CR-01] P0 · 阻断：Moderation VLM 兜底审核存在 Fail-Open 静默放行及 `scoreBps` 误放大 10,000 倍

- **位置**：
  - [moderation-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/moderation-driver.ts#L211-L234)
  - [moderation-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/moderation-driver.ts#L63-L67)
- **归因与证据**：978 新增代码；静态代码路径已确认。
- **触发条件与问题机制**：
  1. **Fail-Open**：当审核走 VLM/Chat 兜底驱动时，面对涉黄/暴恐/涉政高危内容，上游 VLM 极易触发自身安全拒答（返回纯文本如“抱歉，我无法处理该内容”，无 JSON）或输出残缺 JSON。`line 211-219` 捕获失败后将 `parsed` 置为 `{}`，`categories` 变为空数组 `[]`，`decideModerationOutcome([], 4000, 8000)` 返回 **`'pass'`**（“未发现底线安全风险”）。高危内容被静默放行，直接违反 **BR-06 / AC-04**。
  2. **分值误放大**：`clampBps`（`line 65`）对 `score <= 1` 统一乘以 `10_000`。但 VLM 兜底与 `moderation_cloud` 的 `scoreBps` 字段本身已是 `0..10000` 万分比；当模型返回 `scoreBps: 1`（代表 0.01% 极低风险）时，会被误算为 `10_000` bps（100% 直接触发 `block` 误杀正常素材）。
- **最小修复**：
  1. VLM 兜底解析时若未匹配到 JSON、`JSON.parse` 失败或 `!Array.isArray(parsed.categories)`，抛出 `AppError.of({ code: 'MODEL_PROVIDER_UNAVAILABLE', httpStatus: 502, message: '内容安全兜底模型未返回合法结构化裁决', retryable: true })`（触发 Fail-Close 或切备模型）。
  2. 拆分 `clampRatioToBps(ratio)`（仅用于 OpenAI `0..1` 浮点 `category_scores` 与 `c.score`）与 `clampBpsValue(bps)`（直接钳制 `0..10_000`，用于 `scoreBps`）。
- **复验方式**：在 `modality-pipeline.test.ts` 新增单测：VLM 拒答非 JSON 文本时断言抛 `MODEL_PROVIDER_UNAVAILABLE`；返回 `scoreBps: 1` 时断言结果仍为 `pass` 且 `scoreBps === 1`。

---

### [CR-02] P0 · 阻断：`modality-pipeline.ts` 将计费结算置于候选重试 `try/catch` 内，计费异常会触发误重跑或免单释放 Hold

- **位置**：[modality-pipeline.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.ts#L390-L521)
- **归因与证据**：978 新增代码；静态代码路径已确认。
- **触发条件与问题机制**：
  - `params.executeAttempt(...)`（`line 391`）与成功后的计费结算 `calculatePlatformCost` / `calculateSubCallMetering` / `settleCommit`（`line 412-438`）位于同一候选 `try` 块中。
  - 对于 `rerank` / `ocr` / `moderation`，执行过程不会调用 `reportPartialUsage`，因此 `attemptPartialProgress` 始终为 `null`。若上游推理已成功返回，但随后的 `settleCommit` 或 `calculateSubCallMetering` 因 DB/Redis 瞬态异常报错：
    1. 进入 `catch (err)`（`line 499`），误调用 `circuitBreaker.recordFailure` 污染健康模型的熔断计数；
    2. 若错误被判为 `retryable`，循环会**切备候选再次调用上游**（重复推理、双倍上游成本）；
    3. 即使跳出循环进入外层 `catch`（`line 532`），因 `lastAttemptPartialProgress === null`，`settlePartialOrReleaseOnFailure` 会调用 `releaseHold(..., forceCancel: true)` 把**已成功消耗上游算力的 Hold 免费释放**（违反 BR-02 / AC-05）。
- **最小修复**：将 `executeAttempt` 单独包裹在候选内层 `try/catch` 中；一旦 `outcome` 返回即跳出候选循环（或标记 `attemptSucceeded = true`），在循环外执行计费结算与观测落库；结算阶段报错严禁回退 `releaseHold` 或切备候选。
- **复验方式**：在 `modality-pipeline.test.ts` 新增单测：Mock `ocr.parse` 成功但 `billingPort.settleCommit` 抛异常，断言不切备候选、不记熔断失败、且 `billingPort.releaseHold` 未被调用。

---

### [CR-03] P0 · 阻断：`@lingshu/model-runtime` TypeScript 类型检查失败

- **位置**：[modality-pipeline.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.test.ts#L322)
- **归因与证据**：978 新增测试；已执行 `pnpm --filter @lingshu/model-runtime typecheck` 复现（退出码 `2`）。
- **触发条件与问题机制**：`getActiveMeterPolicy: vi.fn(async () => ({ active: true, freeOnFailure: true, mode: 'FLAT_UNIT' }))` 缺少 `as const`，TypeScript 推断 `mode` 为 `string`，无法赋值给 `PricingMeterMode | undefined`，阻断 CI `typecheck`。
- **最小修复**：改为 `mode: 'FLAT_UNIT' as const`。
- **复验方式**：执行 `pnpm --filter @lingshu/model-runtime typecheck` 返回退出码 `0`。

---

### [CR-04] P1 · 阻断：`embedBatch` 在 `FLAT_UNIT` 计费模式下部分失败会按全量条数结算

- **位置**：[embedding.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/embedding.ts#L189-L191)
- **归因与证据**：978 新增代码；静态代码路径已确认。
- **触发条件与问题机制**：`onBatchDone` 回调固定上报 `flatUnits: req.texts.length`（全部输入文本数）。当 `emb.*` 模型按 `FLAT_UNIT` 计费且 `embedBatch` 执行 2/3 批后触发 Abort 或第 3 批失败时，部分结算会按全部 3 批条数扣费，违反 **BR-04（按已完成批次真实用量结算）**。
- **最小修复**：在 `executeEmbeddingBatches` 内累计 `completedItems += chunk.items.length`，将 `onBatchDone(accUsage, completedItems)` 传入并透传 `flatUnits: completedItems`。
- **复验方式**：在 `modality-pipeline.test.ts` 补充 `FLAT_UNIT` 模式下 2/3 批后 Abort 断言 `settleCommit` 收到的 `quantity === 已完成条数`。

---

### [CR-05] P1 · 建议合并前修复：管理端两处裸露底层枚举与向量试跑 8 维预览/文案缺口（双 UI 门禁审查）

- **位置**：
  - [ModelPlaygroundDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L571)
  - [InvocationDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/InvocationDetailDrawer.tsx#L117)
  - [model-gateway.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L439-L448) & [ModelPlaygroundDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L464-L473)
  - [ModelPlaygroundDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L620)
- **归因与证据**：978 新增/修改代码；对照 `lingshu-ui-ux/SKILL.md` §1.6 与 PRD FR-11 / UI-01 / COPY-07~09 核实。
- **问题机制**：
  1. `ModelPlaygroundDrawer.tsx:571` 直接渲染 `引擎：{ocrResult.engineType}`，界面裸露 `open_mineru` / `vlm_fallback` 等底层枚举（违反 `lingshu-ui-ux` 去研发化红线）；
  2. `InvocationDetailDrawer.tsx:117` 直接渲染 `detail.parentBizKey ?? 'kb.ingest'`，未按 COPY-09 映射为中文业务名（如 `kb.ingest` → 「知识库入库」）；
  3. 向量试跑接口（`model-gateway.routes.ts:439-448`）与抽屉（`ModelPlaygroundDrawer.tsx:464-473`）遗漏 FR-11 / UI-01 要求的「前 8 维等宽预览」与估算成本/Token 展示，且文案未对齐 COPY-07（`两段文本语义相似度：{percent}%`）；安全审核拦截徽标（`line 620`）为 `高危拦截` 而非 COPY-08 `已拦截`。
- **最小修复**：
  1. 复用/提取 `OCR_ENGINE_LABELS` 与 `PARENT_BIZ_KEY_LABELS` 消除裸英文枚举；
  2. `/playground/embedding` 追加 `vectorAPreview: (res.vectors[0] ?? []).slice(0, 8).map((n) => Number(n.toFixed(4)))`，前端展示等宽预览与成本/Token 并对齐 COPY-07 / COPY-08。

---

### [CR-06] P2 · 非阻断：BR-10 预扣估算口径局部偏低与试跑 POST 断连取消透传

- **位置**：
  - [ocr.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/ocr.ts#L38-L42)（未知页数 PDF 估算为 `1` 页，PRD BR-10 为 `Math.min(maxPagesPerCall, 10)`）
  - [rerank.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/rerank.ts#L24)（Token 估算 `Math.max(16, Math.ceil(totalChars / 2))`，PRD BR-10 为 `Math.max(32, Math.ceil(totalChars * 1.2))`）
  - [model-gateway.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L428-L525)（4 个新增多模态试跑 POST 端点未监听 `reply.raw.on('close')` 透传 `AbortSignal`，前端点击「停止试跑」时后端在途请求不会提前中止）
- **最小修复**：按需微调预估公式并在 4 个试跑路由补 `AbortController` 监听 `reply.raw.on('close')`。

---

## 4. 项目 UI 门禁逐行审计报告（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux` v4 核查结果
- **通过项**：零紫色、零硬编码 Hex、零原生 `<button>/<input>/<select>/<textarea>`、零视觉原子类（`pnpm check:constraints` U1–U5 全绿）；严格保持 `/llm-gateway` 3 个一级 Tab 零新增；宽表操作列已设 `sticky: 'right'`；文件上传与分值/相似度条均复用 `@lingshu/ui` `FileUploader` 与 `Progress`。
- **不合规项**：见 **CR-05**（`ModelPlaygroundDrawer.tsx:571` 裸露 `engineType` 枚举、`InvocationDetailDrawer.tsx:117` 裸露 `parentBizKey`）。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`）

```text
## apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx

apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:432 - Textarea missing meaningful `name` attribute
apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:435 - Textarea missing meaningful `name` attribute
apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:485 - Textarea missing meaningful `name` attribute
apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:586 - Textarea missing meaningful `name` attribute
apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx:571 - raw backend enum `ocrResult.engineType` rendered in UI (see CR-05)

## apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx

apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx:339 - mutable list `headerRows` uses array index `key={idx}`

## apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx

apps/web-admin/src/pages/llm-gateway/ModelAssetFormDrawer.tsx:281 - manifest placeholders at `packages/shared/src/model-runtime.ts:286,288` missing trailing `…`

## apps/web-admin/src/pages/llm-gateway/InvocationDetailDrawer.tsx

apps/web-admin/src/pages/llm-gateway/InvocationDetailDrawer.tsx:117 - raw `parentBizKey` (`kb.ingest`) rendered in UI without Chinese label mapping (see CR-05)

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormDrawer.tsx
✓ pass (978 delta)

## apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx
✓ pass (978 delta)

## apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx
✓ pass (978 delta)

## apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx
✓ pass (978 delta)

## apps/web-admin/src/pages/llm-gateway/LlmGatewayPage.tsx
✓ pass

## apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx
✓ pass (978 delta)
```

---

## 5. 待验证事项与业务测试缺口

以下高风险项尚未执行真实运行态验证，建议作为合并前置条件补齐：

1. **真库 PG 16 + Redis 7 迁移与端到端集成（AC-05 / AC-06 / NFR-01 / NFR-02）** — **未执行**
   - 执行 `0014_model_runtime_retrieval_parse_moderation.sql` 迁移（验证删列与 4 条系统策略 Seed）；
   - 运行 `apps/api/src/modules/model-gateway/model-gateway.pg-redis.integration.test.ts`（并补充 978 四类能力、`kb_ingest` 套餐分档并发隔离与 `renewHold` + `settleAggregatedCommit` 真库用例）。
2. **协议驱动 Fixture 单测补齐（AC-02 / AC-03 / AC-04）** — **未执行**
   - `rerank-driver.ts`（`rerank_standard` / `dashscope_rerank`）、`ocr-driver.ts`（MinerU / PaddleOCR / Docling / Aliyun / VLM）与 `moderation-driver.ts`（含 VLM 拒答 Fail-Close 与 `scoreBps` 边界）补充 HTTP Fixture 单测。
3. **管理端 `/llm-gateway` 浏览器端到端走查（AC-07）** — **未执行**
   - 验证开源 OCR 渠道免密接入、模型 Manifest 表单、共享原位计价抽屉（`FLAT_UNIT` / `LLM_TOKEN` 智能预选与即时生效）、向量策略维度/跨族红线拦截及 720px 四形态试跑闭环。

---

## 6. 第 2 轮复评核验记录（2026-12-07）

### 6.1 缺陷闭环复核表

| 编号 | 原级别 | 复评状态 | 复核依据（真实代码定位与实测证据） |
|---|---|---|---|
| **CR-01** | P0 | **已解决** | [moderation-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/moderation-driver.ts#L63-L74)、[L211-L244](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/moderation-driver.ts#L211-L244) 拆分 `clampRatioToBps` 与 `clampBpsDirect`，VLM 拒答/非 JSON/缺 `categories` 时严格抛出 `MODEL_PROVIDER_UNAVAILABLE`（Fail-Close）；[modality-pipeline.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.test.ts#L458-L517) 新增回归单测实测通过。 |
| **CR-02** | P0 | **已解决** | [modality-pipeline.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.ts#L288)、[L391-L547](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.ts#L391-L547) 将 `executeAttempt` 与计费结算彻底解耦并设置 `upstreamSucceeded` 守卫，结算阶段报错绝不记熔断失败、不切备重跑、不误调 `releaseHold`；[modality-pipeline.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.test.ts#L519-L549) 新增回归单测实测通过。 |
| **CR-03** | P0 | **已解决** | [modality-pipeline.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.test.ts#L322) 补齐 `mode: 'FLAT_UNIT' as const`，且同步更新 [model-runtime.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/model-runtime.repository.ts) `*Platform` 方法签名适配 `PlatformTx`/`AnyDbTx`；`pnpm --filter @lingshu/model-runtime typecheck` 与 `build` 均以退出码 `0` 通过。 |
| **CR-04** | P1 | **已解决** | [embedding.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/embedding.ts#L48)、[L99-L108](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/embedding.ts#L99-L108)、[L190-L192](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/embedding.ts#L190-L192) 改为累计真实 `completedItems` 上报 `flatUnits`；[modality-pipeline.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/modality-pipeline.test.ts#L551-L579) 新增 `FLAT_UNIT` 部分结算回归单测断言 `quantity: 2` 实测通过。 |
| **CR-05** | P1 | **已解决** | [packages/shared/src/model-runtime.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/model-runtime.ts#L491-L505) 新增 `OCR_ENGINE_LABELS` 与 `PARENT_BIZ_KEY_LABELS`；[model-gateway.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L439-L450) 与 [ModelPlaygroundDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L464-L482)、[L571](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L571)、[L620](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ModelPlaygroundDrawer.tsx#L620) 补齐向量前 8 维等宽预览、成本/词元、COPY-07/COPY-08 文案及中文引擎名；[InvocationDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/InvocationDetailDrawer.tsx#L115-L120) 对齐 COPY-09 消除裸 `kb.ingest`。 |
| **UI 审计细项** | P2 | **已解决** | `ModelPlaygroundDrawer.tsx` 4 处 `<Textarea>` 已补 `name`；`ProviderDetailDrawer.tsx` `headerRows` 改为稳定 `row.id`；`packages/shared/src/model-runtime.ts` 2 处 placeholder 已补 `…`。 |

### 6.2 第 2 轮实测验证记录

| 检查项 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 978 核心包构建与类型检查 | `pnpm --filter @lingshu/{shared,db,model-runtime} build && pnpm --filter @lingshu/{shared,db,billing,model-runtime,web-admin} typecheck` | `0` | 全部通过（0 错误） |
| 全部单测（含 CR-01/02/04 回归用例） | `pnpm --filter @lingshu/shared test && pnpm --filter @lingshu/billing test && pnpm --filter @lingshu/model-runtime test && pnpm --filter @lingshu/api exec vitest run src/modules/catalog-pricing/metering-rollup.test.ts` | `0` | 全部通过（32 + 33 + 25 + 2 = 92 项通过） |
| L3 + U1–U5 + UI 规范门禁 | `pnpm check:constraints` | `0` | 全部通过（SQL: 14, TS: 530, UI: 233；8/8 规则单测通过） |
| 整仓 `core-domains` / `api` `typecheck` | `pnpm --filter @lingshu/{core-domains,api} typecheck` | `2`（非 978 归因） | 报错全部来自同工作区并发改造 `packages/db/src/client.ts` `TX_SCOPE_BRAND` 波及的存量非 978 store（`auth/catalog-pricing/compliance/kyb/tenant/file/order/subscription`），978 自身文件 0 错误 |

**第 2 轮复评结论**：**有条件合并**（P0 = 0，P1 = 0；待真库 PG/Redis 集成与浏览器走查完成即可结项）。

---

## 7. 第 3 轮评审记录：v5 四层 1:1 渠道/协议/计费重构专项审查（2026-12-07）

- **比较基线与指纹**：`HEAD = 58e9267f70ab1863a84340d915f0904a7a24338c`，本轮受审文件累计 diff SHA-256：`2bb4257dd5213836305df9299a8c6aa76638f3a6e9d9853c8d7a662792e4be55`。
- **架构与契约核验**：
  - `MODEL_PROTOCOL_MANIFEST`（13 类协议严格 1:1 映射 5 大 `ModelType`、单行短名 ≤ 10 字）、`SERVICE_PROVIDER_PRESETS`（厂商地址收敛在 `packages/model-runtime`，满足 L3）、`ocr_zhipu_layout` `/layout_parsing` 驱动、`createModel`/`importVendorModels`/`updateProvider` 后端协议一致性校验，以及 995/985 零改表的按类型计费表单自适应均契约完整且通过单测（32 + 26 项）、`web-admin typecheck` 与 `pnpm check:constraints`（14/14）。
- **新发现清单（0 P0 / 2 P1 / 2 P2）**：

| 编号 | 级别 | 位置 | 问题机制与影响 | 复评状态与核验依据 |
|---|---|---|---|---|
| **CR-08** | P1 | [ProviderDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/ProviderDetailDrawer.tsx#L82-L162) | 异步 `listPresets()` 返回会触发依赖 `presets` 的初始化 `useEffect`，覆盖用户已切换的渠道类型或已输入字段。 | **已解决**：新增 `presetsLoadedRef` + `userTouchedRef` + `cancelled` 清理守卫，预设仅拉取一次；表单初始化不再依赖 `presets`，且异步返回仅在 `!cancelled && !props.editingProvider && !userTouchedRef.current` 时回填默认预设。 |
| **CR-09** | P1 | [PricingMeterFormDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx#L149-L157) | 编辑已有 `LLM_TOKEN + FIXED_POINTS` 规则时误读 `pointsPerUnit ?? 20`，忽略实际存储字段 `inputUncachedPointsPerMillion`。 | **已解决**：按 `m.mode === 'LLM_TOKEN'` 区分读取 `m.chargeConfig.inputUncachedPointsPerMillion ?? 200` 与 `m.chargeConfig.pointsPerUnit ?? 20`，与提交逻辑完全对称。 |
| **CR-10** | **P2（非阻断）** | [model-gateway.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway.routes.ts#L135) | OCR 内置试跑示例图 `SAMPLE_PNG_BASE64` 为 `1x1` 透明像素图，部分商业云版面解析接口（如智谱 GLM-OCR）可能因尺寸过小返回空内容或报错。 | 后续替换为带清晰中文文字的轻量示例图（或前端提示优先上传真实图片试跑）。 |
| **CR-11** | **P2（非阻断 · UI 审计）** | `ProviderDetailDrawer.tsx`（646 行）、`PricingMeterFormDrawer.tsx`（545 行） | `lingshu-ui-ux` v4 与 `web-design-guidelines` 逐行审计无 P0/P1 缺陷（单行协议名已修复换行、零原生控件、零裸枚举）；仅 2 个抽屉触发体量提示 U6（> 300 行）。 | 后续迭代可将「已挂载模型列表」拆为独立子组件降低单文件体积。 |

- **第 3 轮复评验证**：`pnpm --filter @lingshu/web-admin typecheck`（退出码 `0`）、`pnpm check:constraints`（退出码 `0`，SQL: 14 / TS: 531 / UI: 233，14/14 规则单测全绿，UI 规范校验通过）。
- **第 3 轮复评结论**：**有条件合并**（P0 = 0，P1 = 0；CR-08 与 CR-09 已闭环，待完成 `/llm-gateway` 浏览器端到端走查及外部 `TX_SCOPE_BRAND` 改造收口后即可结项）。
