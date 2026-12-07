# 978: 检索、解析与安全审核模型引擎（Embedding / Reranker / OCR / Moderation）技术方案

> Feature：978 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v4） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@97deb40` | 状态：待评审

[返回需求简报](../BRIEF.md) | [供评审代码附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接已确认的 [PRD（v3）](../spec/PRD.md)，完整覆盖 **FR-01 ~ FR-14**、**UI-01 ~ UI-02**、**BR-01 ~ BR-10** 与 **NFR-01 ~ NFR-04**，对应 8 项端到端验收标准 **AC-01 ~ AC-08**（详见 PRD §9）：

- **AC-01**：`embedding.embed` / `embedBatch` 自动分批（受控并发 ≤ 3）、逐条维度强校验（`MODEL_EMBEDDING_DIMENSION_MISMATCH`）、L2 归一化、中途 `AbortSignal` 按已完成批次结算及管理端维度/跨族拦截（COPY-03 / COPY-04）；
- **AC-02**：`rerank.rerank` 双协议驱动（`rerank_standard` 兼容 Cohere/Jina/BGE、`dashscope_rerank` 百炼重排）归一化打分（`0..1` & `0..10000 bps`）与超限拦截（`MODEL_BATCH_LIMIT_EXCEEDED`）；
- **AC-03**：`ocr.parse` 三路可插拔驱动（商业云 `ocr_cloud_aliyun` / 开源自建 `ocr_open_http` 兼容 MinerU·PaddleOCR·Docling / VLM 视觉兜底）、MIME/页数校验（`MODEL_UNSUPPORTED_MEDIA_TYPE`）与零 Base64 媒体脱敏；
- **AC-04**：`moderation.check` 三路审核驱动归一化输出 `pass / review / block` 与分值条，与 980 广告法改写正交独立，全通道不可用时 Fail-Close 抛 `MODEL_PROVIDER_UNAVAILABLE`；
- **AC-05**：「底层原子实算 + `kb.ingest` 聚合结算（`AGGREGATE_TO_PARENT` + `settleAggregatedCommit`）」零重复扣费、账实 0 误差、毛利恒正，及 995/985 业务无关长程任务 `renewHold` 探活续约与崩溃自动回收；
- **AC-06**：第 4 个独立资源池 `kb_ingest` 与实时在线池（`standard` / `priority`）零干扰隔离、按订阅套餐分档并发（`TRIAL:1` / `LITE:2` / `PRO:5` / `ENTERPRISE:10`）及治理层 P95 额外延迟 ≤ 30ms；
- **AC-07**：管理端 `/llm-gateway` 既有 3 Tab 增量承载、共享 `PricingMeterFormDrawer` 按能力族智能预选计量形态、720px 四形态自适应试跑抽屉（`tn_platform` `COST_ONLY`）与运行纵览通用能力/结算方式筛选；
- **AC-08**：L3 防直连门禁扩展至 Rerank / OCR / Moderation 外部 SDK 与云端点；前端增量通过 `@lingshu/ui` v4 规范与 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心目标**：在 Feature 979 已落位的 `packages/model-runtime` 底座上，以最小增量复杂度无侵入扩展 **Embedding、Reranker、OCR、Moderation** 四大强类型原语与多路协议驱动，建立 **「底层全原子计费 + 复合业务聚合结算 + 长程 Hold 心跳续约」** 闭环与 **`kb_ingest` 套餐分档隔离池**，并在管理端 `/llm-gateway` 零新增顶层 Tab 平滑纳管。
- **必做范围**：
  1. `packages/shared`：新增 `ModelType`（`llm`/`embedding`/`rerank`/`ocr`/`moderation`）、按类型强校验的 `MODEL_CONFIG_SCHEMAS` / `parseModelConfigByType` 与轻量声明式 `MODEL_TYPE_MANIFEST`；扩展协议/能力/池/计费模式枚举、`MODEL_KEY_PATTERN` 五前缀（与 `modelType` 1:1 映射）、`PlanConcurrencyMapSchema`、`TenantEntitlements.kbIngestConcurrency`、4 条系统策略键及 3 个新错误码；
  2. `packages/db`：迁移 `0014_model_runtime_retrieval_parse_moderation.sql`（复用 979 4 表：`model_assets` 新增 `model_type` + `config_json` + `(model_type, status)` 索引并**直接删除原顶层 `context_window_tokens` / `max_output_tokens` 列**；其余表增列/索引/4 条系统策略 Seed 与 4 个既有枚举列中文 `COMMENT` 刷新，零物理外键）；
  3. `packages/core-domains`（995）& `apps/api/src/modules/catalog-pricing`（985）：新增业务无关 `renewHold`（含 `maxLifetimeSeconds` 校验）与聚合结算 `settleAggregatedCommit`（强校验 `breakdown` 汇总一致性），升级 `kb.ingest` 基准预冻结默认单价与 `ModelBillingPort`（支持 `FLAT_UNIT` + `LLM_TOKEN`），新增租户隔离 `ModelFileResolverPort`；
  4. `packages/model-runtime`：新增通用多模态治理管线 `modality-pipeline.ts`（含单候选部分消耗防串账与聚合异常 `partialBillingSummary` 回传）、按套餐分档 `kb_ingest` 限流解析（动态 ZSET TTL）、4 大能力原语与多路驱动、PDF/媒体脱敏增强；
  5. `apps/api` & `apps/web-admin`：`auth-guard.ts` 透传企业版 `kbIngestConcurrency`；扩展 `/api/v1/admin/model-gateway/*` 控制面校验（`createModel`/`importVendorModels` 按 `modelType` + `parseModelConfigByType` 强校验并确定性生成 `modelKey`、放宽非对话策略 `defaultMaxOutputTokens >= 0`、`updateModel` 引用护栏、内网开源免密渠道、运行纵览 `computedPoints` 口径）与 4 个试跑端点；增量扩展 `/llm-gateway` 3 Tab、`ProviderDetailDrawer`、`ModelAssetFormDrawer`（按 `MODEL_TYPE_MANIFEST` 动态渲染表单）、720px 四形态试跑抽屉及共享 `PricingMeterFormDrawer`；
  6. `scripts/check-constraints.mjs`：扩展 L3 防逃逸门禁覆盖 Rerank / OCR / Moderation 外部 SDK 与端点。
- **不做范围**：企业品牌知识库业务表（`brand_kb_documents` / `brand_kb_chunks`）、纯文本 `TXT/MD/Docx` 本地提取与切片、混合召回业务服务（归后续 W2-4）；异步长耗时文生图/视频/ASR/TTS（归 977）；商家端知识库工作台。
- **硬约束与 UI 门禁复用**：
  - 严格复用 979 `model_providers` / `model_assets` / `model_routing_profiles` / `model_invocation_logs` 四表、AES-256-GCM 凭证加密、Redis 熔断与 ZSET 并发/RPM/TPM Lua 限流器、985 `MeteringService` 与 995 `CreditService`；
  - 已核对 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`：零紫色、零硬编码 Hex，`apps/web-admin` 严禁裸用原生表单控件与视觉原子类（门禁 U1–U5），100% 去研发化中文业务文案（严格对齐 PRD COPY-01 ~ COPY-10），任务分解纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Callers["上层调用方（受 L3 防逃逸门禁保护）"]
        W24["W2-4 品牌知识库入库/召回"]
        MAT["素材中心 / Agent 多模态审核"]
        ADM["apps/api 管理端 720px 四形态试跑"]
    end

    subgraph Runtime["packages/model-runtime（979 底座 + 978 增量）"]
        direction TB
        FAC["4 大新增原语\nembedding.{embed,embedBatch} | rerank.rerank | ocr.parse | moderation.check"]
        PIPE["modality-pipeline.ts（统一多模态治理管线）\n能力/维度校验 → kb_ingest 套餐分档限流 → 熔断 → 三轨计费 + Watchdog 续约 → 脱敏观测"]
        DRV["多路协议驱动\nEmbedding(OpenAI/Gemini) | Rerank(Standard/DashScope)\nOCR(Cloud/OpenHTTP:MinerU·Paddle·Docling/VLM) | Moderation(Standard/Cloud/VLM)"]
        FAC --> PIPE --> DRV
    end

    subgraph Billing["985 / 995 计费与长程续约闭环"]
        M985["985 MeteringService\nestimateAndHold / settleCommit / settleAggregatedCommit / renewHold"]
        C995["995 CreditService\nholdCredits / commitHold / releaseHold / renewHold (单行 FOR UPDATE)"]
        M985 --> C995
    end

    subgraph Store["持久化与分布式治理"]
        PG["PG16（0014 增量列与局部索引）\nmodel_assets / model_routing_profiles / model_invocation_logs"]
        RD["Redis 7\nls:{tenantId}:model_runtime:*:{standard|priority|platform|kb_ingest}"]
    end

    W24 & MAT & ADM --> FAC
    W24 -.->|"父级 Hold + settleAggregatedCommit"| M985
    PIPE --> M985 & PG & RD
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| 资产表模型抽象与 Manifest | 复用 979 `model_assets`，新增 `model_type`（只读主类型，1:1 映射 `model_key` 前缀）与 `config_json`（JSONB），直接 `DROP` 原 LLM 专属顶层列 `context_window_tokens` / `max_output_tokens` 迁入 `llm` 类型 `config_json`，并由 `MODEL_TYPE_MANIFEST` 统一驱动后端校验与前端动态表单渲染。 | 备选：保留顶层两列作镜像（冗余列长期背债）或按类型拆 5 张子表（维护成本高）。 | 已确认（PRD v4 决策，方案 B） | §2.1.1 / [CODE_DESIGN 模块一/二](CODE_DESIGN.md) |
| 治理管线复用方式 | 新增 `modality-pipeline.ts` 复用 979 限流/熔断/观测/错误分类组件，独立承接 `FLAT_UNIT` + `AGGREGATED_SUB_CALL` + Watchdog 续约，**零改动破坏** 979 `runtime-pipeline.ts` 与 `stream-pipeline.ts`。 | 备选：把 4 种模态全塞进 `executeSyncWithGovernance`（参数膨胀、破坏 `chat.invoke` 类型简洁性）。 | 已确认 | §2.3.3 / [CODE_DESIGN 模块四](CODE_DESIGN.md) |
| 995 `renewHold` 锁粒度 | 仅对单条 `credit_holds` 行执行 `SELECT ... FOR UPDATE` 更新 `expires_at`，不锁 `credit_accounts`、不触碰 Redis 余额缓存；非 `HELD` 态幂等返回 `{ renewed: false }`。 | 备选：同时锁账户行并写 Redis（会阻塞同租户实时扣费并发，且无必要）。 | 已确认（BR-10） | §2.3.2 / [CODE_DESIGN 模块三](CODE_DESIGN.md) |
| Embedding 跨族容灾判定 | 以 `configJson.embeddingFamily ?? providerModelId` 判定向量空间家族，默认 `allowCrossFamilyFallback = false` 强阻断跨族混用，同时兼容多渠道托管同一开源模型（如 BGE-M3）。 | 备选：仅比较 `providerModelId`（不同云商命名如 `BAAI/bge-m3` vs `bge-m3` 会误拦）。 | 已确认（PRD v3/v4） | §2.3.5 / [CODE_DESIGN 模块六](CODE_DESIGN.md) |
| OCR / Rerank 协议适配层 | 纯 Node 24 原生 `fetch` 实现轻量 HTTP 驱动（私有化 PaddleOCR `/layout-parsing`、智谱 GLM-OCR `/layout_parsing`、阿里云文档解析、标准 `/rerank`、百炼 Rerank、标准 `/moderations` 与阿里云内容安全），VLM 兜底直接复用 979 `ProtocolExecutor.generateText`，**零新增第三方 npm 依赖**。 | 备选：引入 `cohere-ai` / 厂商 SDK（引入重依赖且违反 L3 克制原则）。 | 已确认（v5 收口） | §2.3.4 / [CODE_DESIGN 模块五](CODE_DESIGN.md) |
| 渠道类型 × 协议 × 计费四层 1:1 范式 | 在 `packages/shared` 定义 `MODEL_PROTOCOL_MANIFEST`（协议严格 1:1 映射 `serviceType`/`ModelType`，单行短名 ≤ 10 字），在 `packages/model-runtime` 定义按 `serviceType` 分片的 `SERVICE_PROVIDER_PRESETS`；前端渠道接入遵循「渠道类型 → 内置渠道 → 接口协议与连接信息」自上而下联动；模型表单移除冗余引擎下拉，定价抽屉与毛利试算按 `MODEL_TYPE_MANIFEST`（`hasOutputTokens`/`supportsPromptCache`）隐藏无关字段（995/985 零改表）。后续 977（文生图/视频/ASR/TTS）完全沿用此范式扩展。 | 备选：所有协议混在一个平铺下拉框、模型层再重复选引擎类型（交互混乱且易错配）。 | 已确认（v5 走查定稿） | §2.3.5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

复用 979 既有 4 张模型网关表，通过 `packages/db/migrations/0014_model_runtime_retrieval_parse_moderation.sql` 执行增量变更（零物理外键、全中文 `COMMENT`）：

| 表名 | 新增列 / 索引 | 类型与默认 | 业务依据与访问路径 |
|---|---|---|---|
| `model_assets` | `model_type` | `TEXT NOT NULL DEFAULT 'llm'` | 模型主类型（`llm`/`embedding`/`rerank`/`ocr`/`moderation`，创建后只读），1:1 映射 `model_key` 前缀并驱动 `MODEL_TYPE_MANIFEST` |
| `model_assets` | `config_json` | `JSONB NOT NULL DEFAULT '{}'::jsonb` | 按 `model_type` 区分的模型专属静态配置（`llm` 含 `contextWindowTokens`/`maxOutputTokens`、`embedding` 含维度/批次/家族、`rerank` 含最大文档数、`ocr` 含引擎/页数/MIME、`moderation` 含引擎/模态） |
| `model_assets` | `DROP context_window_tokens, max_output_tokens` | 删除既有两列（方案 B） | 原 LLM 专属列迁入 `config_json`，彻底消除非对话模型的表列污染（同步更新 979 `candidate-planner.ts` 读取点） |
| `model_assets` | `idx_mmod_type_status` | `(model_type, status)` | 管理端按模型主类型与启用态精确筛选 |
| `model_routing_profiles` | `embedding_dimensions` | `INTEGER NULL` | 向量策略必填固定维度（BR-03），保存与运行时双校验 |
| `model_routing_profiles` | `allow_cross_family_fallback` | `BOOLEAN NOT NULL DEFAULT FALSE` | 默认强阻断跨向量家族 Fallback |
| `model_routing_profiles` | `plan_concurrency_json` | `JSONB NULL` | `kb_ingest` 池按 `TRIAL/LITE/PRO/ENTERPRISE` 分档单租户并发上限覆写（BR-07） |
| `model_invocation_logs` | `parent_biz_key` | `TEXT NULL` | 复合业务聚合父业务键（如 `kb.ingest`），支撑运行纵览通用筛选 |
| `model_invocation_logs` | `parent_hold_id` | `TEXT NULL` | 复合业务聚合父级 995 Hold ID（逻辑外键），支撑按父单 100% 账实对账与下钻 |
| `model_invocation_logs` | `computed_points` | `INTEGER NULL` | 聚合子调用按子模型 985 规则实算的折算积分（独立调用为 `NULL`） |
| `model_invocation_logs` | `idx_minv_parent_hold_id` | 局部 B-Tree（`WHERE parent_hold_id IS NOT NULL`） | 按父单 ID 下钻聚合子调用与财务对账 |
| `model_invocation_logs` | `idx_minv_billing_mode_created` | `(billing_mode, created_at DESC)` | 运行纵览按通用「结算方式」下拉分页筛选 |
| `model_invocation_logs` | `idx_minv_parent_biz_created` | 局部 B-Tree（`WHERE parent_biz_key IS NOT NULL`） | 运行纵览按「归属业务单」筛选 |

同时在 `0014` 末尾以 `ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING` 幂等写入 4 条系统内置策略 Seed：`kb.embedding`、`kb.rerank`、`doc.ocr`、`safety.moderation`。完整 DDL 见 [CODE_DESIGN 模块二](CODE_DESIGN.md)。

#### 2.1.2 数据流设计

以下时序图展示核心高风险链路：**复合任务 `kb.ingest` 长程解析 + `renewHold` 探活续约 + 底层原子实算聚合结算 + 失败回收路径**。

```mermaid
sequenceDiagram
    participant Caller as 上层业务（如 W2-4 入库）
    participant M985 as 985 MeteringService
    participant C995 as 995 CreditService
    participant RT as packages/model-runtime
    participant Prov as OCR / Embedding 上游

    Caller->>M985: estimateAndHold(kb.ingest, ttl=180s)
    M985->>C995: holdCredits(预冻结估算点, 锁费率快照)
    C995-->>Caller: parentHoldId (HELD)

    par 长程任务探活（每 60s）
        Caller->>M985: renewHold(parentHoldId, extendSeconds=120)
        M985->>C995: 单行 FOR UPDATE 顺延 expires_at (上限 7200s)
        C995-->>Caller: { renewed: true, status: HELD }
    and Step 1: 文档解析（kb_ingest 独立池）
        Caller->>RT: ocr.parse(pool=kb_ingest, billingContext=AGGREGATE_TO_PARENT)
        RT->>RT: 校验子模型 ACTIVE + kb_ingest 套餐分档限流 + 熔断
        RT->>Prov: 调用 OCR 驱动（商业云/开源/VLM）
        Prov-->>RT: Markdown + pages[] + usage
        RT->>M985: calculateSubCallMetering(ocr.modelKey, actualUsage)
        RT-->>Caller: OcrParseResult + billingSummary{points1, cost1}
        Note right of RT: 异步落库 model_invocation_logs(parent_hold_id, computed_points)
    end

    Note over Caller: 文本切片完成后批量向量化
    Caller->>RT: embedding.embedBatch(pool=kb_ingest, billingContext=AGGREGATE_TO_PARENT)
    RT->>Prov: 受控并发(<=3)自动分批 + 逐条维度强校验 + L2 归一化
    Prov-->>RT: vectors[][] + totalTokens
    RT->>M985: calculateSubCallMetering(emb.modelKey, actualUsage)
    RT-->>Caller: EmbeddingBatchResult + billingSummary{points2, cost2}

    alt 正常完成（SUM(points) > 0）
        Caller->>M985: settleAggregatedCommit(parentHoldId, SUM(points), SUM(cost), breakdown)
        M985->>C995: commitHold(单笔多退少补 / 超预估自动补扣)
        C995-->>Caller: 1 条干净商家账本流水（账实误差 = 0）
    else 全零消耗 / 解析前失败
        Caller->>M985: settleAggregatedCommit(actualPoints=0) 或 releaseHold
        M985->>C995: releaseHold(ZERO_USAGE / 崩溃由 995 僵尸回收器释放)
    end
```

#### 2.1.3 接口设计

**1. `packages/model-runtime` 新增四大强类型原语（挂入 `ModelRuntimeClient`）**：

| 原语签名 | 核心入参 | 返回值 | 关键约束与错误码 |
|---|---|---|---|
| `client.embedding.embed(ctx, req)` | `target`、`idempotencyKey`、`text: string`、`dimensions?`、`normalizeL2?`（默认 `true`）、`billingContext?`、`signal?` | `{ vector: number[], dimensions, meta, billingSummary }` | 维度不符抛 `MODEL_EMBEDDING_DIMENSION_MISMATCH` |
| `client.embedding.embedBatch(ctx, req)` | `target`、`idempotencyKey`、`texts: readonly string[]`、`dimensions?`、`normalizeL2?`、`billingContext?`、`signal?` | `{ vectors: number[][], dimensions, batchCount, meta, billingSummary }` | 按 `maxBatchSize` 自动分批、并发 ≤ 3；中途 Abort 按已完成批次结算 |
| `client.rerank.rerank(ctx, req)` | `target`、`idempotencyKey`、`query`、`documents: readonly string[]`、`topN?`、`returnDocuments?`、`billingContext?`、`signal?` | `{ results: Array<{ index, relevanceScore, relevanceBps, document? }>, meta, billingSummary }` | 超 `maxDocumentsPerCall` 抛 `MODEL_BATCH_LIMIT_EXCEEDED` |
| `client.ocr.parse(ctx, req)` | `target`、`idempotencyKey`、`source`（`cosFileId`/`signedUrl`/`buffer` + `mimeType`）、`outputFormat`、`pageRange?`、`estimatedPages?`、`billingContext?`、`signal?` | `{ markdown, pages[], pageCount, engineType, meta, billingSummary }` | 不支持 MIME 抛 `MODEL_UNSUPPORTED_MEDIA_TYPE`；观测零 Base64 |
| `client.moderation.check(ctx, req)` | `target`、`idempotencyKey`、`items: readonly ModerationItem[]`、`policyProfile?`、`billingContext?`、`signal?` | `{ decision: 'pass'\|'review'\|'block', categories[], reasonSummary, meta, billingSummary }` | 全通道不可用抛 `MODEL_PROVIDER_UNAVAILABLE`（Fail-Close） |

**2. 995 / 985 新增服务接口**：
- `creditService.renewHold(ctx, { holdId, extendSeconds, maxLifetimeSeconds? })` → `{ holdId, renewed, status, expiresAt, reason? }`
- `meteringService.renewHold(ctx, input)` → 透传 995 `renewHold`
- `meteringService.settleAggregatedCommit(ctx, { holdId, actualPoints, costCnyMicros, breakdown, meta? })` → `SettleCommitResult`

**3. 管理端 `/api/v1/admin/model-gateway/*` 增量接口**（均沿用 `admin.model_gateway.read` / `admin.model_gateway.manage` 权限守卫，试跑强制 `PLATFORM_TENANT_ID`）：
- `GET /model-gateway/invocations`：新增通用查询参数 `capabilityFamily?`、`billingMode?`（`CREDIT_HOLD_COMMIT` | `AGGREGATED_SUB_CALL` | `COST_ONLY`）、`parentBizKey?`、`parentHoldId?`；
- `GET /model-gateway/models`：新增查询参数 `modelType?`（按模型主类型筛选）与可选 `capability?`；返回 DTO 新增 `modelType`、`configJson`、`meterMode`、`unitName`、`unitCostMicros`、`pointsPerUnit`（移除顶层 `contextWindowTokens`/`maxOutputTokens`，改为从 `configJson` 读取）；
- `POST /model-gateway/models` & `PATCH /model-gateway/models/:id`：新增 `modelType`（仅创建必填，更新禁止修改）与 `configJson`（经 `parseModelConfigByType` 按 Manifest 强校验）；`createModel` 与 `importVendorModels` 均按 `buildModelKey(providerCode, slug, modelType)` 1:1 确定性生成 `<prefix>.<providerCode>.<modelSlug>`；
- `POST /model-gateway/profiles` & `PATCH /model-gateway/profiles/:profileKey`：新增 `embeddingDimensions?`、`allowCrossFamilyFallback?`、`planConcurrencyJson?`，保存时执行 Embedding 维度与家族红线校验；
- `POST /model-gateway/playground/embedding`：接收 `{ target, textA, textB, dimensions? }` → 调 `embedBatch([textA, textB])` 并计算余弦相似度百分比返回；
- `POST /model-gateway/playground/rerank`：接收 `{ target, query, documents, topN? }` → 调 `rerank.rerank` 返回降序名次与分值条；
- `POST /model-gateway/playground/ocr`：接收受控示例 ID 或 ≤ 5MB 单文件（`JPG/PNG/WebP/单页 PDF`）→ 调 `ocr.parse` 返回 Markdown、页数与引擎类型；
- `POST /model-gateway/playground/moderation`：接收 `{ target, text?, sampleImageId? }` → 调 `moderation.check` 返回三态裁决与风险类别分值条。

### 2.2 配置变更

无新增外部环境变量或独立配置中心；复用 979 `MODEL_CREDENTIAL_SECRET`、`REDIS_URL`、`DATABASE_URL` 及 995 `maxSingleHoldPoints`。唯一 Seed 默认值微调如下：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `kb.ingest` 预冻结基准单价 | `packages/billing/src/domain/catalog-seed-data.ts`（985 规则 Seed） | 默认由 `2 点/页` 调整为 `3 点/页`（`costConfig.unitCostMicros: 5000`），仅作父级保守 Hold 估算基准，运营可在 `/billing` 热改 | 首次 Seed / 运营热生效 |
| `kb_ingest` 套餐分档并发 | `model_routing_profiles.plan_concurrency_json` + `DEFAULT_KB_INGEST_PLAN_CONCURRENCY` | `TRIAL: 1`、`LITE: 2`、`PRO: 5`、`ENTERPRISE: 10`（企业版支持权益覆写） | ≤ 5s Redis 配置版本号热生效 |

### 2.3 分模块详细设计

#### 2.3.1 共享契约与增量存储（`packages/shared` & `packages/db`）
- `packages/shared/src/model-runtime.ts`：新增 `MODEL_TYPES`、`MODEL_TYPE_TO_KEY_PREFIX`、5 类 `ModelConfigSchema` + `parseModelConfigByType` 与声明式 `MODEL_TYPE_MANIFEST`；扩展协议/能力/池/计费模式枚举、`MODEL_KEY_PATTERN` 五前缀与 `buildModelKey` 三参兼容重载；补充全部新增类型/协议/能力/结算方式中文展示名常量（供前后端唯一真源，杜绝裸英文枚举）。
- `packages/shared/src/tenant.ts`：`TenantEntitlements` 新增可选字段 `readonly kbIngestConcurrency?: number`，由 `apps/api/src/plugins/auth-guard.ts` 与 Worker 上下文从 `tenants.entitlements_snapshot` 显式透传，强类型支撑企业版定制入库并发覆写。
- `packages/db/src/repositories/model-runtime.repository.ts`：`modelInvocationLogRepository.listPlatform` 新增 `capabilityFamily`、`billingMode`、`parentBizKey`、`parentHoldId` 条件过滤；`ModelInvocationLogSummaryRow` 与 `listMetricsWindowPlatform` 追加 `parentBizKey`、`parentHoldId`、`computedPoints`（继续严格禁止列表查询 `SELECT` 正文大字段）。

#### 2.3.2 995 `renewHold`、985 聚合结算与租户隔离 `ModelFileResolverPort`
- `packages/db/src/repositories/credit.repository.ts` 新增 `findHoldForUpdate(tx, tenantId, holdId)` 与 `updateHoldExpiresAt(tx, tenantId, holdId, expiresAt)`（强制 `WHERE tenant_id = $1 AND id = $2` 显式多租户隔离）。
- `credit-hold.service.ts` 新增 `renewHold`：校验 `30 <= extendSeconds <= 600` 与 `60 <= maxLifetimeSeconds <= 86400`、限制单调不回退且不超过 `createdAt + maxLifetimeSeconds`（默认 `7200s`），非 `HELD` 态幂等返回 `{ renewed: false, status }`。
- `metering.service.ts` 新增 `settleAggregatedCommit`（前置强校验 `breakdown` 非空时 `SUM(points) === actualPoints` 且 `SUM(costCnyMicros) === costCnyMicros`、禁止正成本零积分释放）与 `renewHold`；`model-billing.adapter.ts` 全面升级为 `MeteringUsageInput` 多态适配，并补齐 `calculateSubCallMetering`（纯读 985 Redis 热缓存规则 + `calculateUsageMetering`，零 995 写操作）。
- `packages/model-runtime/src/types.ts` 新增租户隔离的窄接口 `ModelFileResolverPort`（`resolveFileForInference(ctx, fileId)`），由 `apps/api` 复用 993 Storage 服务显式注入 `PipelineDeps`，强制以 `ctx.tenantId` 校验文件归属防 IDOR 并签发短时只读 URL 供 `ocr.parse` / `moderation.check` 消费。

#### 2.3.3 多模态治理管线、BR-10 预扣估算与脱敏（`packages/model-runtime/src/core/` & `domain/`）
- `candidate-planner.ts`：新增 `resolveEffectiveRateLimits`（实现 `kb_ingest` 按 `ctx.entitlements?.kbIngestConcurrency > planConcurrencyJson[planCode] > DEFAULT_KB_INGEST_PLAN_CONCURRENCY[planCode]` 分档）与 `resolveModalityCandidatePlan`（校验候选模型具备目标能力且在 Embedding 模式下校验目标维度）；`redis-rate-limiter.ts` 将并发 ZSET 键 TTL 由固定 `300s` 升级为 `max(300, ceil((expireAtMs - nowMs)/1000) + 60)`。
- `modality-pipeline.ts`：统一实现三轨计费分发（`COST_ONLY` / `AGGREGATED_SUB_CALL` / `CREDIT_HOLD_COMMIT`）、长程独立调用 Watchdog 心跳续约（`totalTimeoutMs > 60s` 时每 `60s` 触发 `renewHold`）、BR-10 按模式预扣估算与中途 Abort/部分完成兜底结算：**每次候选尝试独立追踪 `attemptPartialProgress`，一旦某候选已产生正向部分消耗即禁止静默切备候选防跨渠道串账；`AGGREGATE_TO_PARENT` 中途失败时在抛出 `AppError.detail` 中附带 `partialBillingSummary`，供父任务纳入 `settleAggregatedCommit` 守住账实 0 误差**。
- `redactor.ts`：在原有 `data:image/*` 基础上追加 `data:application/pdf;base64,...` 与 JSON 字段 `"file_base64"` / `"pdf_base64"` / `"image_base64"` / `"content_base64"` 脱敏替换为 `[MEDIA_BASE64_REDACTED]`，确保观测表与 `pino` 日志 0 泄漏原始文件载荷（NFR-03）。

#### 2.3.4 四大能力原语与多路协议驱动（`packages/model-runtime/src/capabilities/` & `protocols/`）
- **Embedding（`embedding.ts` + `embedding-driver.ts`）**：支持 `openai_chat` / `openai_responses`（POST `/embeddings` 传 `dimensions`）与 `google_gemini`（`batchEmbedContents`）；内置受控并发 ≤ 3 分批、**局部 `AbortController` 首个错误早停（任一 worker 命中维度不符或不可重试错误立即中止兄弟 worker 与在途 HTTP 请求）**、逐条维度强校验（`MODEL_EMBEDDING_DIMENSION_MISMATCH`）与可选 L2 归一化；单次独立调用整批共享 1 个 Hold（按 BR-10 `Math.max(16, Math.ceil(totalInputChars * 1.2))` 估算）。
- **Reranker（`rerank.ts` + `rerank-driver.ts`）**：前置校验 `documents.length <= maxDocumentsPerCall`（超限抛 `MODEL_BATCH_LIMIT_EXCEEDED`）；支持 `rerank_standard`（POST `/rerank`，兼容 Cohere/Jina/硅基流动/自建 BGE）与 `dashscope_rerank`（百炼 `text-rerank` 协议）；统一将分数归一化至 `relevanceScore`（`0..1` 钳制）与整数 `relevanceBps`（`Math.round(score * 10000)`）并严格降序截取 `topN`。
- **OCR（`ocr.ts` + `ocr-driver.ts`）**：前置经 `ModelFileResolverPort` 租户隔离解析 `cosFileId`、校验 MIME 白名单（默认 `image/jpeg`、`image/png`、`image/webp`、`application/pdf`，不符抛 `MODEL_UNSUPPORTED_MEDIA_TYPE`）与页数上限；通过 `OcrProviderDriver` 统一收敛三路实现（首期全走 Node 24 原生 `fetch` + Bearer/CustomHeader 鉴权，零重型云 SDK）：
  1. `ocr_open_http`：按 `configJson.ocrEngineType` 适配 **MinerU API**（`/file_parse`）、**PaddleOCR / PP-StructureV3**（`/layout-parsing`）、**Docling Serve**（`/v1/convert/source`）的 HTTP 表单/JSON 协议与 Markdown/逐页响应抽取，支持自定义 `baseUrl`、`customHeaders` 与内网免密；
  2. `ocr_cloud_aliyun`：首期统一采用 HTTP Bearer / 自定义 Header 鉴权对接百炼/兼容文档解析端点（暂不引入重型 AK/SK 原生 SDK）；
  3. VLM 视觉兜底：复用 979 `ProtocolExecutor.generateText` + 内置保真表格/排版转 Markdown 系统提示词，图片走 COS 签名 URL 或受控 Buffer。
- **Moderation（`moderation.ts` + `moderation-driver.ts`）**：图片 `cosFileId` 先经 `ModelFileResolverPort` 校验归属并换取短时签名 URL；支持 `moderation_standard`（OpenAI 兼容 `/moderations`）、`moderation_cloud`（首期采用 HTTP Bearer/Header 鉴权兼容云审核网关）与 VLM/Chat 结构化兜底；默认阈值 `reviewBps = 4000` / `blockBps = 8000`（可按 `policyProfile` 覆写），统一映射为 `pass` / `review` / `block` 三态裁决，全通道不可用时 Fail-Close 抛出 `MODEL_PROVIDER_UNAVAILABLE`。
- **渠道探活扩展（`protocols/discovery.ts`）**：为新增 6 类协议补充轻量健康探活（如 `ocr_open_http` 优先探测 `/health` 或 `/docs`，`rerank_standard` / `moderation_standard` 发送最小合法请求或 `/models`），开源服务不可达时返回明确可读错误供前端展示 COPY-06。

#### 2.3.5 管理端控制面与前端增量（`apps/api` & `apps/web-admin`）
- **后端控制面（`model-gateway.service.ts` & `routes.ts`）**：
  - 将 `loadAllLlmMetersMap()` 升级为 `loadAllModelMetersMap()`（去掉 `mode: 'LLM_TOKEN'` 过滤，兼容 `FLAT_UNIT` 模型配价状态）；
  - `createModel` 与 `importVendorModels` 均按 `buildModelKey(provider.providerCode, slug, modelType)` 1:1 确定性生成 `<prefix>.<providerCode>.<modelSlug>`，并经 `parseModelConfigByType(modelType, configJson)` 强校验专属配置；`updateModel` 禁止修改 `modelType`，且修改 `capabilities` 或 `configJson` 时若模型正被 `ACTIVE` 策略引用，同步执行能力与 Embedding 维度/家族不变量复检；
  - `ProfileBodySchema.defaultMaxOutputTokens` 下限放宽至 `min(0)`（仅对话/视觉/推理策略校验 `>= 64`）；`CreateProviderBodySchema` 对 `ocr_open_http` / `rerank_standard` 允许内网无鉴权空 `apiKey`；
  - `saveProfile` 接入 `validateEmbeddingProfileConstraints`（强制固定维度、候选维度匹配 COPY-04、同家族校验 COPY-03）；
  - `getOverviewMetrics` 同步聚合 `computedPoints`（区分 `totalDirectChargedPoints` 与 `totalAggregatedComputedPoints`，策略排行标注「含聚合归因积分」）；新增 4 个试跑路由与通用观测筛选参数。
- **前端增量（`apps/web-admin` — 严格遵守 `lingshu-ui-ux` v4 规范与 v5 四层 1:1 交互范式）**：
  - **Tab 3 `ProvidersAndModelsTab.tsx` / `ProviderDetailDrawer.tsx` / `ModelAssetFormDrawer.tsx`**：
    - 「模型渠道」与「全部模型」均支持 5 大服务类型快捷筛选；
    - `ProviderDetailDrawer` 编辑态顶部直接展示「已挂载模型列表」（支持行内编辑/配价/试跑）与「同步厂商清单 / 新增模型」快捷操作；新增态遵循 **「渠道类型 → 按类型联动的内置渠道 → 单行精简接口协议（说明收进 tooltip）→ 短编码/名称/地址/密钥/请求头」** 自上而下自然流，私有化向量/重排与标准审核均归入「自定义接入」；
    - `ModelAssetFormDrawer` 首位选「所属渠道」，由 `MODEL_PROTOCOL_MANIFEST` 1:1 自动锁定「模型主类型」并仅渲染该类型纯规格参数（彻底移除解析/审核引擎下拉），能力标签仅列出 `allowedCapabilities`（如 `llm` 支持多选 `ocr`/`moderation` 作视觉兜底）。
  - **Tab 2 `RoutingProfilesTab.tsx` & `RoutingProfileFormDrawer.tsx`**：系统内置策略区展示 4 条新策略及维度/通道 `StatusBadge`；560px 编排抽屉实现完整主备模型链交互（添加/上移/下移/移出）、向量固定维度与实时维度/跨族拦截（COPY-03 / COPY-04）、「知识库入库专用通道」选项及 4 格套餐分档并发输入。
  - **720px 自适应试跑抽屉 `ModelPlaygroundDrawer.tsx`**：按锁定模型/策略主能力自动切换 4 种新试跑形态（向量余弦相似度百分比条 COPY-07 与前 8 维等宽预览、重排打分条、文档解析 Markdown 预览与 ≤ 5MB 文件/示例选择 COPY-05/COPY-06、安全审核三态徽标 COPY-08 与风险分值条），文件上传与分值/相似度条严格复用 `@lingshu/ui` 既有 `FileUploader` 与 `Progress`（杜绝原生 `<input type="file">`），试跑中支持点击「停止试跑」联动 `AbortController`。
  - **Tab 1 `OverviewTab.tsx` & `InvocationDetailDrawer.tsx`**：筛选栏新增通用「能力类型」与「结算方式」下拉（不硬编码单一业务按钮），KPI 与策略排行同步呈现直扣与聚合归因积分；640px 详情抽屉若为 `AGGREGATED_SUB_CALL`，顶部展示 `InlineCallout`（COPY-09 中文业务名映射）及本次精确核算的采购成本与折算积分。
  - **共享原位计价抽屉 `PricingMeterFormDrawer.tsx` & `AdminMarginSimulatorPanel.tsx`**：基于 `MODEL_TYPE_MANIFEST`（`hasOutputTokens` / `supportsPromptCache`）与 `inferModelTypeFromMeterKey` 全局自适应——`embedding`/`rerank` 按词元计费时仅展示「百万输入成本（元）」（隐藏输出成本、四维缓存与红利归属，试算面板同步隐藏输出 Tokens）；`ocr`/`moderation` 切词元计费时隐藏四维缓存；解除 `isLockedModel` 对 `mode` 下拉的禁用（改为 `disabled={isEdit}`），按类型推荐计量形态与单位；`/billing` 新建 `FLAT_UNIT` 时开放可选关联模型资产下拉。

### 2.4 供评审的代码设计（for review check）

本次涉及 995 事务锁、985 聚合结算、多模态三轨治理管线、自动分批与维度护栏、三路 OCR/双路 Rerank/三路 Moderation 协议抽象及管理端红线校验，完整供评审代码骨架与代表性实现已拆入同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)：

| 评审模块 | 核心审查重点 | 附录位置 |
|---|---|---|
| 模块一：`packages/shared` 契约扩展 | `ModelType` 与 `MODEL_TYPE_TO_KEY_PREFIX` 1:1 映射、5 前缀 `MODEL_KEY_PATTERN`、按类型强校验的 `MODEL_CONFIG_SCHEMAS` 与声明式 `MODEL_TYPE_MANIFEST` | [CODE_DESIGN §模块一](CODE_DESIGN.md#模块一共享契约与错误码扩展packagesshared) |
| 模块二：`0014` 增量迁移 DDL | 零物理外键、全中文 `COMMENT`、`model_assets` 新增 `model_type`/`config_json` 并删除原两列（方案 B）、局部索引避免独立调用膨胀、4 条系统策略幂等 Seed | [CODE_DESIGN §模块二](CODE_DESIGN.md#模块二增量迁移-sql-与-drizzle-schemapackagesdb) |
| 模块三：995 `renewHold` & 985 `settleAggregatedCommit` | 单行 `FOR UPDATE` 不锁账户行、非 `HELD` 态幂等返回、`maxLifetimeSeconds` 硬顶、零消耗防 `COMMITTED` 伪装 | [CODE_DESIGN §模块三](CODE_DESIGN.md#模块三995-renewhold985-settleaggregatedcommit-与-modelbillingport-升级) |
| 模块四：`modality-pipeline.ts` 与 `kb_ingest` 分档 | 套餐分档并发优先级、三轨计费零双重扣费、Watchdog 定时器清理、中途 Abort 部分结算 | [CODE_DESIGN §模块四](CODE_DESIGN.md#模块四多模态通用治理管线套餐分档-kb_ingest-池与-br-10-预扣packagesmodel-runtime) |
| 模块五：4 大原语与多路驱动 | `embedBatch` 受控并发 ≤ 3 与逐条维度强校验、OCR 三路驱动统一输出、Moderation Fail-Close 边界 | [CODE_DESIGN §模块五](CODE_DESIGN.md#模块五四大能力原语与多路协议驱动packagesmodel-runtime) |
| 模块六：控制面校验与共享计价抽屉 | Embedding 维度/家族双红线拦截、`loadAllModelMetersMap` 兼容 `FLAT_UNIT`、L3 防逃逸正则扩展 | [CODE_DESIGN §模块六](CODE_DESIGN.md#模块六管理端控制面校验试跑端点与共享计价抽屉appsapi--appsweb-admin--scripts) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| 长程 OCR / 批量 Embedding 耗时超过初始 Hold TTL（180s），或任务进程崩溃 | 正常任务若不续约会被 995 回收；崩溃任务若 TTL 过长会长期锁死商家可用积分 | 保持 180s 短初始 TTL + 每 60s `renewHold` Watchdog（上限 7200s）；崩溃后心跳停止 2~3 分钟自动回收；极端网络分区误过期由 995 既有 `Late Commit` 兜底 | PG + Redis 7 集成测试（覆盖续约成功、超上限拒绝、停止续约回收与 Late Commit） |
| Embedding 多渠道托管同一开源模型（如 BGE-M3）但各厂商 `providerModelId` 命名不同 | 仅按 `providerModelId` 比较会误触发 COPY-03 跨族拦截，阻碍主备容灾 | `config_json` 引入可选 `embeddingFamily`，优先按 `embeddingFamily ?? providerModelId` 判定家族 | 管理端策略保存单测 + 集成测试 |
| `model-gateway.service.ts` 原 `loadAllLlmMetersMap()` 过滤 `mode: 'LLM_TOKEN'` | 按量计费（`FLAT_UNIT`）的 `rerank.*`/`ocr.*`/`mod.*` 模型会被误判为未配价，无法加入路由策略 | 改为 `loadAllModelMetersMap()` 一次拉取全部模式计价规则，`summarizeMeter` 同步返回 `FLAT_UNIT` 单价与单位 | 978 API 集成测试（`FLAT_UNIT` 模型配价后绑定路由策略） |
| 开源文档解析服务（MinerU / PaddleOCR / Docling）版本间字段差异或内网超时 | 响应解析失败或长时间阻塞 Worker | 驱动层按 `ocrEngineType` 兼容主流字段结构并做严格 `AbortSignal` 超时控制；探活失败展示 COPY-06 引导排查内网地址 | 三路驱动多版本 Fixture 单测 |
| 试跑或业务调用上传大型 PDF/图片导致 Base64 落库观测表或日志 | 撑爆 PG 存储并泄漏商家敏感文件原文 | 试跑接口限制 ≤ 5MB 与 MIME 白名单；观测请求摘要仅存 `cosFileId`/文件元信息；`redactor.ts` 追加 PDF 与二进制 Base64 兜底正则 | 脱敏单测 + 观测表载荷断言 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 979 既有 `chat` / `stream` / `jev` 调用方与 `llm.*` 资产 | 业务调用接口 100% 兼容；`0014` 按用户确认采用方案 B 直接 `DROP` 原 `model_assets.context_window_tokens` / `max_output_tokens` 并迁入 `config_json`（由用户重新维护本地测试数据），同步更新 979 `candidate-planner.ts` 与 `model-gateway.service.ts` 读取点 | `model_assets` 表结构破坏性精简（不兼容旧版代码直读已删两列），同仓同步改完后一起发布；`ModelBillingPort` 同步升级为 `MeteringUsageInput` | 先执行 `0014` SQL 迁移，再同步部署新版 `api` / `web-admin` |
| 985 既有 `kb.ingest` 规则与 995 `credit_holds` | 100% 向后兼容：`credit_holds` 零表结构变更，`renewHold` 与 `settleAggregatedCommit` 均为纯增量方法 | 旧版 `kb.ingest` 规则若已落库，不受 Seed 影响，运营可按需在 `/billing` 调整为 `3 点/页` | 无跨端发版依赖 |
| `apps/web-admin` `/llm-gateway` 与 `/billing` | 兼容：`PricingMeterFormDrawer` 新增可选 `capabilities` 与 `FLAT_UNIT` 模型关联下拉，旧调用方不传时退回默认行为 | 无 | 随后端同批发布 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T1：扩展共享契约与错误码 | 模块一（FR-08, FR-12） | 修改：`packages/shared/src/model-runtime.ts`、`packages/shared/src/errors.ts`、`packages/shared/src/tenant.ts` | 无 | `ModelType`、`MODEL_TYPE_MANIFEST`、`parseModelConfigByType`、5 前缀 `MODEL_KEY_PATTERN`、`PlanConcurrencyMapSchema`、`TenantEntitlements.kbIngestConcurrency`、4 条新策略键、3 个新错误码与全中文标签单测通过 |
| T2：迁移 SQL、Schema 与仓储 | 模块二（FR-12, BR-01） | 新增：`packages/db/migrations/0014_model_runtime_retrieval_parse_moderation.sql`<br>修改：`packages/db/src/schema/model-runtime.ts`、`packages/db/src/repositories/model-runtime.repository.ts`、`packages/db/src/repositories/credit.repository.ts` | T1 | 真库迁移可执行（含 `model_type`/`config_json` 及 `DROP` 两列）、零物理外键、全中文 `COMMENT`（含既有 4 列刷新）、4 条系统策略 Seed 幂等落库、仓储按 `modelType` 筛选及 `computedPoints` 聚合与 `findHoldForUpdate` 单测通过 |
| T3：995 `renewHold`、985 `settleAggregatedCommit`、`ModelBillingPort` 与 `ModelFileResolverPort` | 模块三（FR-03~05, FR-13, BR-02, BR-10） | 新增：`apps/api/src/modules/model-gateway/model-file-resolver.adapter.ts`<br>修改：`packages/core-domains/src/credit/{domain/credit.types.ts,credit.store.ts,credit-hold.service.ts}`、`apps/api/src/modules/catalog-pricing/{domain/catalog-pricing.types.ts,metering.service.ts}`、`packages/billing/src/domain/catalog-seed-data.ts`、`packages/model-runtime/src/types.ts`、`packages/model-runtime/src/core/{runtime-pipeline.ts,stream-pipeline.ts}`、`apps/api/src/modules/model-gateway/model-billing.adapter.ts` | T2 | `renewHold` 续约/超上限/非 HELD 幂等与参数校验全绿；`settleAggregatedCommit` 汇总一致性校验、零误差对账与零重复扣费（AC-05）；`ModelFileResolverPort` 跨租户 IDOR 拒绝单测通过；979 既有测试适配 `configJson` 后全绿 |
| T4：多模态治理管线、`kb_ingest` 分档限流与媒体脱敏 | 模块四（FR-06, BR-04, BR-07, NFR-01~03） | 新增：`packages/model-runtime/src/core/modality-pipeline.ts`<br>修改：`packages/model-runtime/src/core/candidate-planner.ts`、`packages/model-runtime/src/domain/redactor.ts`、`packages/model-runtime/src/infra/redis-rate-limiter.ts`、`apps/api/src/plugins/auth-guard.ts` | T3 | `candidate-planner.ts` 改为从 `asset.configJson` 读取 `llm.maxOutputTokens`；`kb_ingest` 池按 `TRIAL/LITE/PRO/ENTERPRISE` 及企业版覆写分档并发隔离与延迟 ≤ 30ms 验证通过（AC-06）；部分消耗防串账与 `AGGREGATE_TO_PARENT` 异常 `partialBillingSummary` 回传测试通过；PDF/图片 Base64 脱敏单测通过 |
| T5：4 大能力原语与多路协议驱动 | 模块五（FR-01~04, FR-08, BR-03~06） | 新增：`packages/model-runtime/src/capabilities/{embedding.ts,rerank.ts,ocr.ts,moderation.ts}`、`packages/model-runtime/src/protocols/{embedding-driver.ts,rerank-driver.ts,ocr-driver.ts,moderation-driver.ts}`<br>修改：`packages/model-runtime/src/index.ts`、`packages/model-runtime/src/protocols/{discovery.ts,presets.ts}` | T4 | AC-01 ~ AC-04 契约单测（含 `embedBatch` 局部 `AbortController` 早停与 COS 文件解析）与 Mock 上游 + 真 PG/Redis 集成测试全绿 |
| T6：管理端控制面 API 校验与四形态试跑端点 | 模块六（FR-07, FR-09~11） | 修改：`apps/api/src/modules/model-gateway/{model-gateway.service.ts,model-gateway.routes.ts}` | T5 | `createModel`/`importVendorModels` 按 `modelType` + `parseModelConfigByType` 强校验并确定性生成 `modelKey`、Embedding 维度/跨族红线拦截（COPY-03/COPY-04）、`defaultMaxOutputTokens >= 0` 保存 `kb.embedding`/`kb.rerank`、`updateModel` 禁止改 `modelType` 并校验引用策略、内网免密开源渠道、`FLAT_UNIT` 计价识别、`getOverviewMetrics` `computedPoints` 汇总与 4 个试跑端点集成测试通过 |
| T7：管理端 `/llm-gateway` 增量 UI 与共享计价抽屉适配 | 模块六（FR-09~11, FR-13, UI-01, UI-02） | 修改：`apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/components/pricing/PricingMeterFormDrawer.tsx`、`apps/web-admin/src/pages/llm-gateway/{ProviderDetailDrawer.tsx,ModelAssetFormDrawer.tsx,ProvidersAndModelsTab.tsx,RoutingProfilesTab.tsx,RoutingProfileFormDrawer.tsx,ModelPlaygroundDrawer.tsx,OverviewTab.tsx,InvocationDetailDrawer.tsx}` | T6 | 3 Tab 零新增、`ProviderDetailDrawer` `customHeaders` 与 `ModelAssetFormDrawer` 按 `MODEL_TYPE_MANIFEST` 动态渲染表单就绪、`PricingMeterFormDrawer` 按 `modelType` 推荐并解除 `mode` 锁定与 `FLAT_UNIT` 可选关联模型、720px 四形态试跑（复用 `@lingshu/ui` `FileUploader`/`Progress`）浏览器全流程验收通过（AC-07） |
| T8：L3 防逃逸门禁扩展与 `web-design-guidelines` 离线逐行审计 | FR-14, NFR-04（AC-08） | 修改：`scripts/check-constraints.mjs` | T7 | `pnpm check:constraints`（L3 + U1–U5）全绿；按 `.agents/skills/web-design-guidelines/references/command.md` 完成 978 前端改动文件离线逐行审计，P0/P1 缺陷清零 |
