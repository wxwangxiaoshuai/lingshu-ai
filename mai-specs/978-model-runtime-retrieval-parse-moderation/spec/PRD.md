# PRD：检索、解析与安全审核模型引擎（Embedding / Reranker / OCR / Moderation）

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（`spec/PRD.md`）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. Feature 979 已完成平台唯一模型执行与治理底座 `packages/model-runtime`（4 张 PG 表、Redis 热缓存/三池限流/分布式熔断、`PLATFORM_TENANT_ID` 平台租户 `COST_ONLY`、1:1 `modelKey === meterKey` 契约、`/llm-gateway` 3 Tab 运营台与 L3 防逃逸门禁），覆盖了 Chat / VLM 与 Jev 决策能力。
  2. 在 Wave 2 品牌知识库 RAG（W2-4）、商家资料解析与多模态素材安全审核全面开工前，底座尚缺少 **向量（Embedding）、重排（Reranker）、文档解析与 OCR（OCR）、多模态内容安全审核（Moderation）** 四个基础能力族。
  3. 这四类能力存在显著异于对话模型的工程与商业风险：
     - **向量空间污染风险**：Embedding 维度与模型家族一旦在 Fallback 中混用，将直接导致 `pgvector` 写入失败或召回彻底崩坏；
     - **离线批量挤占在线风险**：商家一次性上传数百页资料做 OCR + Embedding 若与实时客服共用限流池，将直接导致在线对话触发 `429` 卡死；
     - **打包一口价毛利倒挂与对账失真风险**：985 既有 `kb.ingest`（`2 点/页`）若作为固定一口价收费，遇到高清扫描件/复杂表格走 VLM-OCR 时会导致平台亏损，且静态估算成本与底层真实模型消耗无法财务对账；
     - **OCR 与 Rerank 协议碎片化**：主流商业云、开源自建文档解析（MinerU / PaddleOCR / Docling）与 VLM 兜底并存，需在底座层统一协议与输出契约。
- **目标**：
  1. 在 `packages/model-runtime` 统一治理底座上无侵入扩展四大强类型原语：**`embedding.embed` / `embedding.embedBatch`**、**`rerank.rerank`**、**`ocr.parse`**、**`moderation.check`**，统一收口商业云、开源自建与 VLM 兜底多路驱动。
  2. 确立 **「底层模型全原子计费 + 复合业务聚合结算（Composite Rollup）」** 闭环：每个 978 模型拥有 1:1 原子 `modelKey === meterKey` 真实进价与独立单价，既支持独立调用直扣，也支持 `kb.ingest` 等复合任务按子调用真实实算并聚合为单笔商家流水——**确保平台永不亏损、商家账单干净、财务 100% 账实对账**。
  3. 扩展第 4 个独立资源池 **`kb_ingest`**（知识库离线入库专用通道），实现批量入库与实时对话（`standard` / `priority`）的彻底流量隔离。
  4. 在管理端 `/llm-gateway` 既有 3 Tab 与 720px 上下文试跑抽屉内平滑增量承载四类能力配置、维度/通道护栏、专属试跑探活与聚合归因观测，零新增顶层 Tab、100% 去研发化。
- **成功指标**：
  - 全仓除 `packages/model-runtime` 外，Embedding / Reranker / OCR / Moderation 外部 SDK 与厂商端点直连数为 `0`（由 L3 门禁持续保障）；
  - `kb.ingest` 复合入库任务的聚合结算总成本与关联子调用 `model_invocation_logs.cost_cny_micros` 之和误差为 `0`，单任务毛利率 100% 锁定正值；
  - 租户在 `kb_ingest` 池满载执行大批量 OCR + Embedding 时，同租户 `standard` / `priority` 池实时对话成功率与限流额度受影响为 `0`；
  - 管理端 `/llm-gateway` 四类能力模型可完成「接入 → 配置能力参数 → 专属试跑 → 原位配价 → 策略编排 → 观测下钻」端到端零跳转闭环。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营管理员 | 接入向量、重排、文档解析（商业云/开源自建/VLM）与安全审核渠道与模型 | 作为平台运营，我希望在「模型网关 → 渠道与模型」沿用 979 流程注册这 4 类模型，配置向量维度、单批上限或支持文件格式，并原位滑出 985 计价抽屉完成单价生效（按 Token 或按页/按次），以便统一纳管全模态算力资产。 | FR-08, FR-09, FR-12, FR-13 |
| US-02 | 平台运营管理员 | 编排检索、解析与审核路由策略并配置防误配护栏 | 作为平台运营，我希望维护 `kb.embedding`、`kb.rerank`、`doc.ocr`、`safety.moderation` 等路由策略，系统能自动拦截向量维度不匹配或跨向量模型族混用，并允许将入库策略指定到「知识库入库专用通道」，以便守住检索质量与在线体验底线。 | FR-06, FR-07, FR-08, FR-10 |
| US-03 | 平台运营管理员 | 上线前原位验证向量相似度、重排打分、OCR 解析与审图效果 | 作为平台运营，我希望在模型行或策略行点「试跑 / 测试策略」时，720px 抽屉能自动切换为对应测试表单（如输入两段话看余弦相似度、上传单页 PDF 看解析 Markdown、传图看安全判定），以便即配即测、零技术门槛。 | FR-11 |
| US-04 | 平台运营与财务对账 | 按能力类型与结算方式（含复合业务聚合）核算真实采购成本 | 作为平台运营，我希望在「运行纵览」按能力类型与结算方式筛选调用记录，并能按聚合父单号（如知识库入库）下钻查看底下每一次底层模型调用的真实采购成本与明细，以便确保平台毛利不倒挂且账实一致。 | FR-05, FR-11 |
| US-05 | 上层业务模块（W2-4 知识库、素材中心、Agent） | 调用向量化、重排、OCR 或内容安全审核 | 作为业务模块开发者，我希望直接调用强类型的 `embedding` / `rerank` / `ocr` / `moderation` 原语，无需关心自动分批、维度校验、开源/商用 OCR 协议差异或限流熔断；在知识库入库时只需传 `AGGREGATE_TO_PARENT` 即可获得每步精确积分与成本用于最终聚合结算。 | FR-01 ~ FR-07 |
| US-06 | 工程架构与 CI 门禁 | 提交代码与合并前检查 | 作为架构负责人，我希望 L3 静态门禁同步覆盖 Rerank / OCR / Moderation 外部 SDK 与端点域名，杜绝业务代码绕过 `packages/model-runtime` 逃逸。 | FR-14 |

## 3. 总体业务流程

### BF-01：知识库入库「底层原子实算 + `kb.ingest` 聚合结算」与 `kb_ingest` 池隔离主链路

**参与者与起止**：上层业务（如 W2-4 品牌知识库入库任务）对租户上传的文档发起解析与向量化，经 `packages/model-runtime`（走 `kb_ingest` 独立池）与 985/995 计量结算中心完成单笔聚合扣费与全链路成本归因。

```mermaid
flowchart TD
    S["上层业务启动文档入库（如 20 页 PDF）"] --> H["调 985/995 按 kb.ingest 发起保守预冻结 Hold（防穿仓）"]
    H -->|余额不足| E1["返回 BILLING_INSUFFICIENT_CREDITS 终止入库"]
    H -->|Hold 成功| P1["调 ocr.parse（pool=kb_ingest, billing=AGGREGATE_TO_PARENT）"]
    P1 --> G1["kb_ingest 独立池限流/熔断 + OCR 驱动（商业云/开源/VLM）"]
    G1 --> C1["按 OCR 模型 985 规则实算 points1 & cost1，记观测日志挂接 parentHoldId"]
    C1 --> P2["切片后调 embedding.embedBatch（pool=kb_ingest, billing=AGGREGATE_TO_PARENT）"]
    P2 --> G2["自动分批 + 维度强校验 + 按 Embedding 模型 985 规则实算 points2 & cost2"]
    G2 --> C2["记观测日志挂接 parentHoldId，返回汇总 points2 & cost2"]
    C2 --> A["汇总总积分 SUM(points) 与总进价 SUM(cost)"]
    A --> CMT["调 985 settleAggregatedCommit 按 kb.ingest 单笔结算（多退少补）"]
    CMT --> END["商家见 1 条干净流水；财务按 parentHoldId 100% 账实对账"]
```

**流程说明**：入库期间无论消耗多少次 OCR 与分批 Embedding，均只在 `kb_ingest` 独立池排队，绝不挤占实时对话 `standard`/`priority` 池（FR-06, BR-07）；每一笔子调用按对应原子模型的 985 进价 × 毛利倍率精确计算，确保平台绝不倒挂（FR-05, BR-02）；非入库场景（如对话 RAG 检索、单独审图）不传 `billingContext`，直接走底层模型自身 `modelKey` 的原子 Hold/Commit。

### BF-02：四类能力模型接入、维度/计价护栏与 720px 自适应试跑流程

**参与者与起止**：平台运营在管理端 `/llm-gateway` 新增商业云或开源自建渠道，注册/同步四类能力模型，原位完成单价配置与试跑验证，最终纳入路由策略生效。

```mermaid
flowchart LR
    A["新增渠道（商业云 / 开源自建如 MinerU / 已有 VLM 渠道）"] --> B["测试连通性"]
    B --> C["注册或同步模型：配置能力类型与能力参数（如维度/单批上限）"]
    C --> D["行内点击「试跑」：720px 抽屉自适应形态验证（余弦相似度/重排/Markdown/审图）"]
    D --> E["原位点击「配置单价」：预选按 Token 或按页/按次并立即生效"]
    E --> F["编排路由策略：校验维度一致、防跨模型族混用、可选 kb_ingest 通道"]
    F --> G["热生效并纳入运行纵览观测"]
```

**流程说明**：沿用 979「渠道与模型 → 原位配价 → 路由策略 → 运行纵览」完整闭环，无新增顶层页面；Embedding 策略强制校验固定维度并阻断跨模型族混用（FR-07, BR-03），关联 FR-09 ~ FR-13。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 业务调用 `embedding.embed`（单条）或 `embedding.embedBatch`（批量） | `TenantContext`、互斥 `target`（`profile` 或 `model`）、文本或文本数组 `inputs[]`、可选 `dimensions`、可选 `normalizeL2`（默认 `true`）、可选 `billingContext`、`idempotencyKey`、`AbortSignal` | ① 校验策略/模型具备 `embedding` 能力且请求 `dimensions` 与策略绑定维度一致（未传则取策略默认维度）；② `embedBatch` 按目标模型 `config.maxBatchSize` 自动拆分为多个有序子批次并受控并发（默认并发 ≤ 3）调用底层协议（OpenAI 兼容 `/embeddings`、Google `embedContent` 等）；③ 对每条返回向量执行**维度强校验**（长度与目标 `dimensions` 不符立即抛 `MODEL_EMBEDDING_DIMENSION_MISMATCH`）及可选 L2 归一化；④ 任一分批遇可重试错误按 979 熔断/重试策略处理，途中触发 `AbortSignal` 立即中止未发批次并按已完成批次真实 Token 结算或释放；⑤ 汇总全部批次输入 Token 与成本，按原子计费或 `AGGREGATE_TO_PARENT` 结算并落 1 条主观测记录。 | 返回与输入严格等长且保序的 `vectors: number[][]`、`dimensions`、`batchCount`、`usage`、`billingSummary`（`points` / `costCnyMicros`）。 | FR-05, FR-07, BR-03, BR-04 |
| FR-02 | 业务调用 `rerank.rerank` | `TenantContext`、互斥 `target`、`query`、`documents: string[]`、可选 `topN`（默认返回全部）、可选 `returnDocuments`（默认 `false`）、可选 `billingContext`、`idempotencyKey`、`AbortSignal` | ① 校验目标具备 `rerank` 能力且 `documents.length` 不超过模型 `maxDocumentsPerCall`（超限抛 `MODEL_BATCH_LIMIT_EXCEEDED`）；② 支持两类协议驱动：**标准 Rerank HTTP 驱动**（兼容 Cohere / Jina / 硅基流动 / 自建 BGE `/rerank` 接口）与 **阿里云百炼 DashScope Rerank 驱动**；③ 归一化上游打分至 `relevanceScore`（`0..1`）与整数 `relevanceBps`（`0..10000`），按相关度严格降序截取 `topN`；④ 按该模型 985 规则（`FLAT_UNIT` 按次/按文档，或 `LLM_TOKEN`）完成计费与脱敏观测。 | 返回降序排列的 `results: Array<{ index, relevanceScore, relevanceBps, document? }>`、`usage`、`billingSummary`。 | FR-05, FR-08, BR-01, BR-02 |
| FR-03 | 业务调用 `ocr.parse` | `TenantContext`、互斥 `target`、输入源（`cosFileId` / 签名 `url` / 受控小文件 `buffer` + `mimeType`，严禁大 Base64 进日志）、解析模式 `outputFormat`（`markdown` / `plain_text` / `structured_json`）、可选页码范围 `pageRange`、可选 `billingContext`、`idempotencyKey`、`AbortSignal` | ① 校验文件 MIME 类型与页数上限（不支持的格式抛 `MODEL_UNSUPPORTED_MEDIA_TYPE`）；② 定义统一 `OcrProviderDriver` 接口，首期支持 **3 类可插拔驱动**：(a) **商业云文档解析/OCR 驱动**（阿里云百炼/通用文档解析、火山/腾讯 OCR 接入位）；(b) **开源自建文档解析 HTTP 兼容驱动**（兼容 **MinerU API**、**PaddleOCR / PP-StructureV3**、**Docling Serve** 标准 HTTP 协议，通过渠道 `baseUrl` 与自定义请求头零代码接入）；(c) **VLM 视觉兜底驱动**（复用 979 `chat.invoke` 视觉能力 + 内置结构化文档转 Markdown 提示词，零额外供应商开箱即用）；③ 统一归一化输出全文 `markdown`、逐页 `pages[]`（含 `pageNumber`、`content`、可选 `tables` 与区块坐标）及 `pageCount`；④ 按驱动对应 985 规则（按页 `FLAT_UNIT` 或 VLM `LLM_TOKEN`）计费或聚合实算，观测正文仅存 COS 引用与脱敏文本摘要。 | 返回强类型 `OcrParseResult`（`markdown`、`pages[]`、`pageCount`、`engineType`、`usage`、`billingSummary`）。 | FR-05, FR-06, FR-08, BR-05 |
| FR-04 | 业务调用 `moderation.check` | `TenantContext`、互斥 `target`、审核内容 `items`（支持纯文本、单/多张图片 COS 引用或图文混合）、可选审核场景档位 `policyProfile`（默认 `default_safety`）、可选 `billingContext`、`idempotencyKey`、`AbortSignal` | ① 定位为**多模态底线内容安全审核**（涉黄、涉政、暴恐、违禁品、违法违规与违规二维码），与 980 广告法违禁词闸门正交分工；② 支持 **3 类可插拔驱动**：(a) **OpenAI 兼容 `/moderations`**；(b) **国内云内容安全适配位**（阿里云内容安全 / 腾讯云天御标准 Adapter 接口）；(c) **VLM/Chat 结构化兜底审核驱动**（复用 979 视觉/文本结构化输出安全分类，开发期零额外账号闭环）；③ 统一归一化风险类别与置信度（`0..10000 bps`）及三态裁决：`pass`（通过）/ `review`（建议人工复核）/ `block`（拦截）；④ 按模型 985 规则（按次/按张 `FLAT_UNIT` 或 `LLM_TOKEN`）计费与脱敏观测（严禁记录违规原图 Base64）。 | 返回强类型 `ModerationCheckResult`（`decision`、`categories[]`、`reasonSummary`、`usage`、`billingSummary`）。 | FR-05, FR-08, BR-06 |
| FR-05 | 业务以「独立调用」或「复合业务聚合（如 `kb.ingest`）」模式执行模型调用 | 可选 `billingContext?: { mode: 'AGGREGATE_TO_PARENT'; parentBizKey: string; parentHoldId: string }`；父任务汇总调用 985 `settleAggregatedCommit` 与长程 `renewHold` | ① **独立调用（默认）**：按目标模型自身 `modelKey` 的 985 `ACTIVE` 规则与 BR-10 预扣口径执行标准 Hold → Commit/Release（支持 `LLM_TOKEN` 与 `FLAT_UNIT` 两种形态）；② **聚合子调用（`AGGREGATE_TO_PARENT`）**：底座校验子模型存在 `ACTIVE` 规则后，跳过 995 单独 Hold/Commit，执行完成后用 985 `calculateUsageMetering` 按子模型真实规则精确算出本次 `{ points, costCnyMicros }`，写入 `model_invocation_logs`（标 `billing_mode = 'AGGREGATED_SUB_CALL'`、`parent_biz_key`、`parent_hold_id`、`computed_points`）并返回给调用方；③ 扩展 985 `MeteringService` 新增 `settleAggregatedCommit(ctx, { holdId, actualPoints, costCnyMicros, breakdown })` 承接父任务按子调用汇总的 `SUM(points)` 与 `SUM(costCnyMicros)` 一次结算（多退少补），无正向消耗时转 `releaseHold`；④ 扩展 995 `CreditService` 与 985 `MeteringService` 新增窄方法 `renewHold(ctx, { holdId, extendSeconds })` 支撑长程 OCR/批量入库任务的心跳探活续约（见 BR-10）。 | 商家侧仅见 1 条清晰业务流水，平台每笔子调用均按真实进价×毛利倍率实算，零倒挂亏损、100% 账实对账，且长程解析任务永不因超时击穿 Hold TTL。 | FR-01 ~ FR-04, FR-13, BR-02, BR-10 |
| FR-06 | 业务或路由策略指定知识库入库专用资源池（`kb_ingest`） | `ModelResourcePool = 'standard' \| 'priority' \| 'platform' \| 'kb_ingest'`；路由策略 `poolOverride` 与按订阅套餐分档并发配置 | 在 979 三池限流架构上扩展第 4 个独立逻辑隔离池 `kb_ingest`（Redis Key：`ls:{tenantId}:model_runtime:{conc\|rpm\|tpm}:kb_ingest`）；当路由策略配置 `poolOverride: 'kb_ingest'`（系统内置 `kb.embedding` / `doc.ocr` 默认开启）时，并发槽位与分钟 RPM/TPM 仅在 `kb_ingest` 池内扣减与排队，与同租户实时在线池（`standard` / `priority`）完全隔离；**`kb_ingest` 池单租户并发上限按订阅套餐分档差异化控制**（默认 `TRIAL: 1`、`LITE: 2`、`PRO: 5`、`ENTERPRISE: 10`，支持在路由策略中按套餐调整，并尊重企业版定制权益覆写）。 | 租户后台批量入库数百页文档时，实时对话与客服并发额度零受影响，同时保障高阶付费套餐更快的入库吞吐体验。 | FR-01, FR-03, FR-10, BR-07 |
| FR-07 | 平台运营保存 `embedding` 类型路由策略，或运行时执行向量模型 Fallback | 路由策略 `embeddingDimensions`、候选模型链、`allowCrossFamilyFallback`（默认 `false`） | ① `embedding` 路由策略必须填写固定输出维度 `embeddingDimensions`（如 `1024` / `1536`）；② 保存策略时强校验链中所有候选模型均具备 `embedding` 能力且 `config.supportedDimensions` 包含该维度，任一不符则拦截保存；③ 以 `config.embeddingFamily ?? providerModelId` 判定向量空间家族：若候选链中存在不同向量家族的备模型，默认拦截保存并提示「不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备」（展示 COPY-03）；④ 运行时仅在允许的候选链内执行跨渠道 Fallback，绝不静默切换不同维度或不同向量空间模型。 | 彻底杜绝 `pgvector` 维度不匹配报错与跨空间混用导致的检索失效，同时兼容多渠道/多节点托管同一开源向量模型（如 BGE-M3）。 | FR-01, FR-10, BR-03 |
| FR-08 | 系统初始化 Seed 与新增能力协议驱动 | 扩展协议驱动列表、4 条系统内置路由策略 Seed | ① 扩展协议枚举，在 979 四大协议基础上新增：`rerank_standard`（Cohere/Jina/BGE 兼容）、`dashscope_rerank`（百炼重排）、`ocr_open_http`（开源 MinerU/PaddleOCR/Docling 兼容）、`ocr_cloud_aliyun`（商业云文档解析）、`moderation_standard`（OpenAI/兼容安全审核）、`moderation_cloud`（国内云内容安全适配位）；Embedding 复用 `openai_chat`/`openai_responses`/`google_gemini` 协议，VLM-OCR 与 VLM-Moderation 复用 979 视觉协议；② 预置 4 条系统内置路由策略 Seed（`kb.embedding`、`kb.rerank`、`doc.ocr`、`safety.moderation`，`profile_type = 'system'` 不可删除）。 | 开箱具备全能力族协议驱动与默认系统策略，支持后续 W2-4 零配置直连。 | FR-01 ~ FR-04, FR-09, FR-10 |
| FR-09 | 平台运营在 `/llm-gateway`「渠道与模型」管理全类型模型资产 | 渠道协议选择、模型主类型 `modelType`、模型能力多选、基于 Manifest 的类型专属参数 `config`、类型筛选 | ① 新增/编辑渠道时协议下拉新增开源文档解析、重排与安全审核协议，保留自定义接入地址与请求头支持（开源自建 MinerU / PaddleOCR 填内网地址即接入）；② 「全部模型」二级 Tab 支持按模型主类型 `modelType` 快捷筛选（全部 / 对话与多模态 / 向量检索 / 结果重排 / 文档解析 / 内容审核）；注册/编辑模型抽屉先选「模型类型」（创建后只读），由 `MODEL_TYPE_MANIFEST` 动态渲染该类型专属配置表单（`llm` 渲染上下文窗口与最大输出、`embedding` 渲染维度与单批上限、`ocr` 渲染解析引擎与支持格式等），并保留能力标签多选（如 `llm` 兼勾 `ocr`/`moderation` 做兜底路由）；③ 列表与渠道详情支持一键点击「配置单价」唤起共享原位计价抽屉（按 `modelType` 自动预选计量方式）与「试跑」。 | 无新增顶层 Tab，全模态模型资产统一纳管、界面保持克制清爽。 | FR-08, FR-12, FR-13, UI-01 |
| FR-10 | 平台运营在 `/llm-gateway`「路由策略」编排四类能力策略 | 系统内置/自定义策略列表、560px 编排抽屉 | ① 系统内置策略区新增展示「知识库向量化」「检索结果重排」「文档解析与识别」「内容安全审核」4 条内置策略（标明归属模块、触发时机与能力要求，不可删除）；② 560px 编排抽屉提供完整的主备模型链交互（从候选模型下拉添加、上下调整优先级、移出备模型），按策略能力自动执行实时校验：向量策略必填「固定输出维度」，选入不支持该维度的模型触发 COPY-04、混选不同向量模型族触发 COPY-03 红线拦截，同模型跨渠道标为「同模型跨渠道容灾」；③ 「资源通道隔离」选项新增「知识库入库专用通道（与在线对话隔离）」，并支持按订阅套餐（体验版 / 基础版 / 专业版 / 企业版）分档配置入库并发上限。 | 运营零代码安全维护检索、解析与审核主备路由及套餐分档吞吐策略。 | FR-06, FR-07, FR-08, UI-01 |
| FR-11 | 平台运营点击模型/策略「试跑 / 测试策略」，或在「运行纵览」查看观测 | 锁定模型或策略、各能力专属友好输入表单、运行纵览通用筛选条件 | ① **720px 上下文试跑抽屉自适应 4 种新形态**（均走 `tn_platform` `COST_ONLY`，不扣商家积分）：(a) **向量试跑**：输入文本 A 与文本 B → 展示实际向量维度、前 8 维等宽预览、**两段文本余弦相似度百分比进度条**、总 Token 与估算成本；(b) **重排试跑**：输入查询问题 + 3~5 条候选段落 → 展示重排后名次卡片与相关度分值条；(c) **文档解析试跑**：选择示例图片/单页 PDF 或上传本地小文件（≤ 5MB）→ 展示解析后的 Markdown 渲染预览、页数、使用引擎类型与耗时；(d) **安全审核试跑**：输入待审文本或选择示例图片 → 展示「通过 / 建议复核 / 拦截」语义徽标与各风险类别分值条；② **运行纵览增量（保持平台级通用抽象）**：筛选栏新增通用的「能力类型」下拉与「结算方式」下拉（全部结算方式 / 独立扣费 / 复合业务聚合子调用 / 平台内部成本，严禁为单一业务硬编码独立筛选按钮）及可选「归属业务单」筛选，调用明细与 640px 详情抽屉展示能力徽标、聚合归属业务单（如有）及按真实进价核算的采购成本。 | 全能力所见即所得探活，通用明细无业务硬编码、成本归因一目了然。 | FR-01 ~ FR-05, UI-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-12 | 扩展 979 数据模型、`packages/shared` 契约与错误码 | 979 `model_assets`、`model_routing_profiles`、`model_invocation_logs` 与 `packages/shared/src/model-runtime.ts` | **原行为**：979 仅允许 `modelKey` 以 `llm.` 开头，`model_assets` 无主类型区分且将 `context_window_tokens` / `max_output_tokens` 硬编码为顶层非空列，`MODEL_CAPABILITIES` 仅含 6 项对话/决策能力，`ModelResourcePoolSchema` 仅含 3 池，`model_routing_profiles` 仅单值 `tenant_max_concurrency`，`model_invocation_logs` 无聚合父单归因列。<br>**本次行为**：① 新增 `ModelType`（`llm` / `embedding` / `rerank` / `ocr` / `moderation`）与轻量声明式 `MODEL_TYPE_MANIFEST`，`modelKey` 正则扩展为 `^(llm\|emb\|rerank\|ocr\|mod)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$`（总长仍 ≤ 64，与 `modelType` 1:1 确定性映射）；② `MODEL_CAPABILITIES` 追加 `embedding` / `rerank` / `ocr` / `moderation`；`ModelResourcePoolSchema` 追加 `kb_ingest`；③ 迁移 SQL `0014`（零物理外键、全中文 `COMMENT`）：`model_assets` 新增 `model_type`（`TEXT NOT NULL DEFAULT 'llm'`，建 `(model_type, status)` 索引）与 `config_json`（`JSONB NOT NULL DEFAULT '{}'::jsonb`，按 `model_type` 承载差异化参数），**并直接删除原顶层 `context_window_tokens` / `max_output_tokens` 两列**（迁入 `llm` 类型专属 `config_json`）；`model_routing_profiles` 新增可空 `embedding_dimensions` (INT)、`allow_cross_family_fallback` (BOOLEAN 默认 `false`) 与 `plan_concurrency_json` (JSONB 按 `TRIAL/LITE/PRO/ENTERPRISE` 分档并发覆写)；`model_invocation_logs` 新增可空 `parent_biz_key` (TEXT)、`parent_hold_id` (TEXT 建索引)、`computed_points` (INT)，并补充 `(billing_mode, created_at DESC)` 与 `(parent_biz_key, created_at DESC)` 索引支撑通用筛选；④ `packages/shared/src/errors.ts` 新增 `MODEL_EMBEDDING_DIMENSION_MISMATCH`、`MODEL_BATCH_LIMIT_EXCEEDED`、`MODEL_UNSUPPORTED_MEDIA_TYPE`。 | 彻底理清模型主类型与多选能力边界、收口差异化配置至 `config_json` + Manifest，平滑承载 978 四类能力及后续 977 多模态扩展。 | FR-01 ~ FR-08, BR-01, BR-03, BR-07 |
| FR-13 | 扩展 985 共享计价抽屉（`PricingMeterFormDrawer`）、985/995 聚合与续约能力及 `kb.ingest` 规则 | 模型网关原位点击「配置单价」、`/billing` 新建/编辑计价规则、985 `MeteringService` 与 995 `CreditService` | **原行为**：979 升级后的 `PricingMeterFormDrawer` 在 `/llm-gateway` 原位打开时锁定为 `LLM_TOKEN`；`/billing` 仅在 `LLM_TOKEN` 时提供模型资产下拉关联；`kb.ingest` 仅支持静态单价 `2 点/页` 与静态成本 `5000` 微元/页；995 `CreditService` 尚无 Hold 租约续期能力。<br>**本次行为**：① 在 `/llm-gateway` 原位打开计价抽屉时，根据模型能力族自动预选默认计量形态（`embedding` / `vlm_ocr` 预选 `LLM_TOKEN`，`rerank` / 专用 `ocr` / `moderation` 预选 `FLAT_UNIT` 并预设常用单位「次 / 页 / 张」），运营可切换并**保存直接生效（`ACTIVE`）**；② 在 `/billing` 新建 `FLAT_UNIT` 规则时，新增可选「关联模型资产（可选）」下拉，选中 `rerank.*`/`ocr.*`/`mod.*` 模型后自动锁定 `meterKey = modelKey`，不选则保持原纯业务计费项（如 `geo.probe`）手工填写；③ 保留 `kb.ingest` 既有 Seed 作为父级保守预冻结基准（建议默认 `3 点/页` 可热配）与对外账单名，985 `MeteringService` 新增 `settleAggregatedCommit` 承接父任务按子调用真实汇总的 `actualPoints` 与 `costCnyMicros` 结算；④ 在 995 `CreditService` 与 985 `MeteringService` 新增 `renewHold(ctx, { holdId, extendSeconds })` 支撑长程任务探活续约（同步复用给后续 977 异步媒资作业）。 | 统一支持四类模型按 Token 或按量原位配价，完整打通 `kb.ingest` 聚合结算与长程 Hold 续约闭环。 | FR-05, FR-09, BR-02, BR-10, UI-02 |
| FR-14 | 开发者运行 `pnpm check:constraints` 或 CI 流水线检查 | 全仓 `apps/*` 与 `packages/*` 源码及 `package.json` | **原行为**：979 L3 防逃逸门禁仅拦截 `ai`、`@ai-sdk/*`、`openai`、`@anthropic-ai/sdk`、`@google/genai` 及主流对话模型域名。<br>**本次行为**：在 [check-constraints.mjs](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/scripts/check-constraints.mjs) 追加拦截 `cohere-ai`、`@jina-ai/*` 及主流云 OCR / Rerank / 内容安全直连端点域名（如 `api.jina.ai`、`api.cohere.com`、`green-cip.cn-*.aliyuncs.com`、`tms.tencentcloudapi.com`、`ims.tencentcloudapi.com` 等），仅允许 `packages/model-runtime` 内部引用。 | 978 四类能力同样受全仓 L3 防逃逸铁律保护，零绕过。 | NFR-04 |

## 5. UI 视觉与交互（按需）

### UI-01：管理端「模型网关」978 增量扩展（`/llm-gateway`）

**设计依据与原型**：
- 高保真静态 HTML 原型：[prototype/index.html](prototype/index.html)（复用 `mai-specs/_ui/base.css` 与 979 `/llm-gateway` 视觉骨架，`file://` 可直接打开，重点还原 4 类新能力筛选与参数配置、向量维度与入库通道策略校验、720px 四形态自适应试跑抽屉及运行纵览能力族/聚合归因观测，含底部状态切换栏）；
- 宿主设计规范：[lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[979 静态原型](../../979-model-runtime-core-and-ops/spec/prototype/index.html)；
- **核心体验红线**：零新增顶层 Tab（严格保持 979「运行纵览 / 路由策略 / 渠道与模型」3 Tab 结构）；零紫色、零硬编码 Hex；全页面 100% 去研发化中文业务语言（严禁裸露 `embedding`、`rerank`、`OCR`、`Moderation`、`kb_ingest`、`AGGREGATE_TO_PARENT`、`parentHoldId`、`FLAT_UNIT`、`LLM_TOKEN` 等底层标识符，统一使用「向量检索 / 结果重排 / 文档解析 / 内容审核 / 知识库入库通道 / 聚合子调用 / 按量计费 / 按词元计费」等业务中文）；宽表操作列 `sticky: 'right'`，表格行内操作统一品牌蓝文字按钮。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| Tab 3「渠道与模型」：能力筛选与参数扩展 | 变更 | ① 「模型渠道」新增渠道抽屉协议列表新增「标准重排协议」「阿里云百炼重排」「开源文档解析（MinerU / PaddleOCR / Docling）」「商业云文档解析」「内容安全审核」；② 「全部模型」新增能力类型快捷筛选（全部 / 对话与视觉 / 向量检索 / 结果重排 / 文档解析 / 内容审核）；注册/编辑模型抽屉勾选对应能力时，条件展开精简参数组（如向量模型展开「默认向量维度」「支持维度」「单批最大条数」，文档解析展开「解析引擎类型」「支持文件格式」）。 | FR-09 |
| Tab 2「路由策略」：维度护栏、主备链交互与分档通道 | 变更 | ① 系统内置策略区新增 4 条检索/解析/审核内置策略，展示维度或通道徽标（如「1024 维」「入库专用通道」）；② 560px 编排抽屉提供完整主备模型链交互（从下拉选择并添加候选模型、上下调序、删除备模型）：当策略类型为「向量检索」时必填「固定输出维度」，选入维度不匹配模型实时拦截（COPY-04）、混选不同向量模型族实时拦截（COPY-03），同模型跨渠道展示「同模型跨渠道容灾」绿标；③ 「通道隔离」下拉新增「知识库入库专用通道（与在线对话隔离）」，并按订阅套餐分 4 格配置单租户并发上限（体验版 / 基础版 / 专业版 / 企业版）。 | FR-06, FR-07, FR-10 |
| 上下文唤起：720px 自适应试跑抽屉（4 种新形态） | 变更 | 在四类新模型或策略行点击「试跑 / 测试策略」时，720px 抽屉自动锁定对象并呈现对应业务表单：① **向量检索**：2 个文本输入框 + 1 键填入示例 → 展示输出维度、前 8 维预览、**余弦相似度百分比条**（语义接近度直观可视）与耗时/估算成本；② **结果重排**：1 个查询问题 + 可增删候选段落列表 → 展示重排后序号、相关度分值条与原文摘要；③ **文档解析**：内置 2 份业务示例图/单页 PDF 快选或上传 ≤ 5MB 本地文件 → 展示解析出的 Markdown 预览、识别页数、解析引擎与耗时；④ **内容审核**：文本/示例图切换输入 → 展示「通过 / 建议复核 / 拦截」大号状态徽标与风险类别分值条。 | FR-11 |
| Tab 1「运行纵览」：能力类型与通用结算方式筛选 | 变更 | ① 调用明细筛选栏保持平台级通用设计，新增「能力类型」下拉与「结算方式」下拉（全部结算方式 / 独立扣费 / 复合业务聚合子调用 / 平台内部成本，**严禁为单一业务硬编码独立切换按钮**）；② 表格展示能力徽标与「结算归属」轻标签（如「知识库入库聚合子调用」）；③ 640px 调用详情抽屉中，若为聚合子调用，顶部展示通用「归属业务单：{业务名}（单笔聚合结算，不重复扣分）」卡片及本次精确核算的采购成本与折算积分。 | FR-05, FR-11 |

**状态与反馈**：
- **默认态**：沿用 979 默认态，3 Tab 完整呈现含 4 类新能力的数据与策略；
- **加载态**：试跑执行中（含大批量向量分批或文档解析）展示平滑进度状态与可随时点击的「停止试跑」（联动 `AbortSignal`）；
- **错误与拦截态**：向量维度不匹配或跨向量模型族编排时在表单原位阻断并展示 COPY-03 / COPY-04；上传超限或不支持格式展示 COPY-05；开源文档解析服务不可达展示 COPY-06 并引导检查内网接入地址；
- **权限态**：沿用 979 `admin.model_gateway.read` / `admin.model_gateway.manage` 与 `admin.pricing.manage` 权限守卫，无写权限时隐藏或置灰配置与原位配价入口。

### UI-02：共享原位计价抽屉按能力族智能适配（增量变更）

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| `PricingMeterFormDrawer`（`/llm-gateway` 与 `/billing` 共享） | 变更 | ① 在 `/llm-gateway` 对 978 四类模型原位点击「配置单价」时，不再锁死「按词元计费」，而是按能力族智能预选（向量/视觉文档解析默认「按词元计费」，重排/专用文档解析/内容审核默认「按量计费」并预填常用计价单位「次 / 页 / 张」），运营可自由切换并一键「保存并立即生效」；② `/billing` 新建「按量计费」规则时支持可选关联模型资产下拉（已配价置灰）。 | FR-13 |

**状态与反馈**：与 979 UI-02 一致，保存中 `loading` 防重、毛利倒挂红线提示、缺 `admin.pricing.manage` 置灰禁用。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **模型主类型与 1:1 自然键不可变规则**：扩展 979 BR-01，每个模型资产必须归属唯一 `model_type`（`llm` / `embedding` / `rerank` / `ocr` / `moderation`，创建后只读），并按 1:1 映射生成自然键 `<prefix>.<providerCode>.<modelSlug>`（`<prefix>` 严格对应 `llm` / `emb` / `rerank` / `ocr` / `mod`），总长度 ≤ 64 字符（对齐 985 `METER_KEY_PATTERN`），**创建后只读锁定不可修改**；同一 `modelKey` 在 985 中至多对应 1 条计价规则。 | FR-08, FR-09, FR-12 |
| BR-02 | **原子实算 + 复合聚合防倒挂与零重复扣费规则**：① 978 四类模型全部作为一等原子计费能力，未在 985 配置 `ACTIVE` 规则前严禁加入面向租户的生产路由（`tn_platform` 内部试跑除外）；② 独立调用直接按模型自身 `modelKey` 走 985 Hold/Commit；③ 传入 `billingContext.mode === 'AGGREGATE_TO_PARENT'` 时，底座严禁再次向 995 发起 Hold/Commit（防双重扣费），但必须按该子模型在 985 的 `ACTIVE` 规则实时计算 `{ points, costCnyMicros }` 并写入 `model_invocation_logs`（关联 `parent_biz_key` 与 `parent_hold_id`）；④ 父任务（如 `kb.ingest`）汇总所有子调用的 `SUM(points)` 与 `SUM(costCnyMicros)` 调 `settleAggregatedCommit` 一次结算（多退少补），保障平台每一笔子调用均锁定正毛利且账实 100% 可对账。 | FR-05, FR-13 |
| BR-03 | **向量维度与向量空间一致性红线**：① `embedding` 策略必须绑定固定 `embeddingDimensions`；② 运行时对厂商返回的每一条向量强制校验 `vector.length === expectedDimensions`，不符直接抛 `MODEL_EMBEDDING_DIMENSION_MISMATCH` 且严禁落库；③ 以 `config.embeddingFamily ?? providerModelId` 判定向量空间家族，默认 `allowCrossFamilyFallback = false`，禁止同一向量策略在不同向量家族之间自动 Fallback（仅允许同一向量家族跨主/备渠道或自建多节点容灾），防止不同向量空间混入同一 `pgvector` 表导致召回崩坏。 | FR-01, FR-07, FR-10 |
| BR-04 | **自动分批与中途 Abort 部分结算规则**：`embedding.embedBatch` 按模型 `maxBatchSize` 自动分片执行，全部分片共享同一个父 `idempotencyKey`（子批次派生 `:b0`/`:b1`）；若执行中途触发 `AbortSignal` 或非重试错误，立即中止未发送批次，并按已完成批次累加的真实输入 Token 执行结算（零完成批次则 `releaseHold(forceCancel: true)`），不丢失已消耗成本。 | FR-01 |
| BR-05 | **OCR 职责边界与媒体脱敏规则**：`ocr.parse` 仅承担视觉/文档模型解析（商业云 / 开源自建如 MinerU、PaddleOCR、Docling / VLM 兜底），不承载纯文本 `TXT/MD/Docx` 本地提取与业务切片（归 W2-4）；输入文件优先走 993 COS 引用/签名 URL，观测表与日志**严禁落库原始图片或 PDF 的 Base64 载荷**，仅存 COS 文件 ID、页数与脱敏文本摘要。 | FR-03, FR-08 |
| BR-06 | **内容安全审核与 980 合规闸门边界**：`moderation.check` 专职底线内容安全（涉黄/涉政/暴恐/违禁/违规图片与文本），与 980 广告法违禁词改写正交独立；支持 VLM/Chat 兜底驱动时，其返回结果仍统一归一化为 `pass / review / block` 与 `categories[]`；当上游审核服务不可用且无可用备模型时，返回明确错误 `MODEL_PROVIDER_UNAVAILABLE` 由上层业务按场景决定拦截（Fail-Close）还是转人工复核，底座不静默放行高危内容。 | FR-04 |
| BR-07 | **`kb_ingest` 资源池严格隔离与按订阅套餐分档并发规则**：`kb_ingest` 池在 Redis 中使用完全独立的并发 ZSET 与 RPM/TPM 桶（`ls:{tenantId}:model_runtime:*:kb_ingest`），与 `standard` / `priority` / `platform` 三池互不共享额度；单租户入库并发上限按订阅套餐分档生效（默认 `TRIAL: 1`、`LITE: 2`、`PRO: 5`、`ENTERPRISE: 10`，可按策略配置并受企业版定制权益覆写）；超限时返回 `MODEL_RATE_LIMITED`（`retryable: true`）供 981 BullMQ 任务退避重试，绝不影响该租户实时在线交互。 | FR-06, FR-10 |
| BR-08 | **继承 979 安全、脱敏与观测分级保留铁律**：所有 978 新增模型调用 100% 复用 979 AES-256-GCM 渠道凭证加密、敏感信息脱敏器、异步非阻塞观测写入（DB 故障绝不阻塞主调用）及 30 天正文大字段置空 / 180 天结构化指标与成本元数据保留策略。 | FR-01 ~ FR-05 |
| BR-09 | **管理端权限与审计复用**：沿用 979 `admin.model_gateway.read`、`admin.model_gateway.manage` 及 985 `admin.pricing.manage` 权限矩阵；所有新增/修改/停用操作强制记录 `audit_logs` 并 `INCR` Redis 配置版本号实现 ≤ 5 秒全实例热生效。 | FR-09 ~ FR-13 |
| BR-10 | **四类能力预扣（Hold）估算口径与通用长程任务探活续约（Heartbeat Renewal）规则**：① **独立原子调用预扣口径**：(a) `ocr.parse`：按页 `FLAT_UNIT` 图片固定 `1` 页、PDF 取 `pageRange`/`estimatedPages`（未知兜底 `Math.min(maxPagesPerCall, 10)`）；VLM-OCR `LLM_TOKEN` 按每页输入 `1500` Token + 输出 `Math.min(mergedMaxOutputTokens, 1500)` Token 保守估算；(b) `embedding`：`estimatedInputTokens = Math.max(16, Math.ceil(totalInputChars × 1.2))`（`embedBatch` 全批次共享 1 个 Hold）；(c) `rerank`：按次 `1` / 按文档 `documents.length` / 按 Token `Math.max(32, Math.ceil((queryChars + docsChars) × 1.2))`；(d) `moderation`：按条/按图片张数，VLM 兜底按 `imageCount × 1000 + Math.ceil(textChars × 1.2)` 入 + `256` 出；② **复合 `kb.ingest` 父级预扣**：纯文本按 `Math.max(1, Math.ceil(totalChars / 5000))` 点估算；需 OCR 文档按 985 `kb.ingest` 可热配基准单价（默认 `3 点/页`）× `estimatedPages` 预冻结（受 995 单次预冻结上限 `maxSingleHoldPoints` 约束，超大文档由上层按页分批），最终按子调用实算总和多退少补（极端超预估由 995 自动补扣）；③ **业务无关的短初始 TTL + 心跳探活续约**：995 `CreditService` 与 985 `MeteringService` 提供彻底业务无关的 `renewHold(ctx, { holdId, extendSeconds, maxLifetimeSeconds? })`（同步服务 978 长程 OCR/分批向量、W2-4 `kb.ingest`、977 异步媒资等一切长程作业）。长程任务保持短初始 TTL（`120s`~`180s`），活跃期间按阶段或 Watchdog（每 `ttl / 2`）顺延 `expires_at`（受最大累计生存上限默认 `7200s` 防死循环护栏保护）；若目标 Hold 已非 `HELD` 态（`COMMITTED`/`RELEASED`/`EXPIRED`），`renewHold` 幂等返回 `{ renewed: false, status }` 不阻断主链路（极端网络分区误过期仍由 995 既有 `Late Commit` 兜底不丢账）；进程崩溃则心跳停止并在 2~3 分钟内由 995 僵尸回收器自动释放。 | FR-01 ~ FR-05, FR-13 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **治理层额外开销与分批效率**：单次 `embedding` / `rerank` / `ocr` / `moderation` 治理拦截（热缓存路由 + 限流 + 计费计算）额外延迟 P95 ≤ 30ms；`embedBatch` 分批执行支持受控并发，避免串行长尾阻塞。 | 本地 PG + Redis 7 真库基准测试。 |
| NFR-02 | **资源池隔离有效性**：在模拟租户 `kb_ingest` 池 100% 打满并发槽位的压测下，同租户 `standard` / `priority` 池实时调用成功率保持 100%、不出现误限流。 | PG + Redis 7 并发隔离集成测试。 |
| NFR-03 | **数据安全与脱敏红线**：开源自建/商业云 OCR 与审图请求日志 0 泄漏 Base64 原图与 API Key；新增表字段零物理外键且强制中文 `COMMENT`。 | 脱敏自动化单测 + `pnpm check:constraints`。 |
| NFR-04 | **L3 防逃逸与 UI 工程门禁**：`pnpm check:constraints`（含扩展后的 L3 防逃逸规则 + U1–U5）100% 通过；管理端增量界面通过 `web-design-guidelines` 离线逐行审计，P0/P1 缺陷清零。 | CI 门禁 + 离线逐行审计报告。 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/model-runtime` 增量扩展：`embedding.{embed,embedBatch}`、`rerank.rerank`、`ocr.parse`（商业云 + 开源 MinerU/PaddleOCR/Docling 兼容 + VLM 兜底）、`moderation.check`（标准审核 + 国内云适配位 + VLM 兜底）四大强类型原语与协议驱动（FR-01 ~ FR-04, FR-08）；
  - 底层原子计费 + `AGGREGATE_TO_PARENT` 聚合实算、985 `MeteringService.settleAggregatedCommit` 扩展，以及 995/985 业务无关的长程任务 Hold 心跳探活续约 `renewHold`（FR-05, FR-13, BR-10）；
  - 第 4 个独立资源池 `kb_ingest`（按订阅套餐分档并发）与 Embedding 维度/跨模型族 Fallback 红线护栏（FR-06, FR-07）；
  - `packages/shared` 与 `packages/db` 增量契约与迁移（FR-12）、L3 防直连门禁扩展（FR-14）；
  - 管理端 `/llm-gateway` 既有 3 Tab 与 720px 自适应试跑抽屉增量扩展、共享原位计价抽屉按能力族适配（FR-09 ~ FR-11, FR-13）。
- **不包含**：
  - 企业品牌知识库业务表（`brand_kb_documents` / `brand_kb_chunks`）、纯文本 `TXT/MD/Docx` 本地提取、文本切片（Chunking）与混合召回业务服务（归后续 **W2-4 `brand-kb-pgvector-rag`**）；
  - 异步长耗时文生图 / 视频混剪 / ASR / TTS 及 COS 成品转存（归 **977**）；
  - 商家端知识库上传与召回测试界面（归后续商家端工作台需求）。
- **依赖**：
  - **强依赖 Feature 979**：`packages/model-runtime` 底座、4 张模型网关表、Redis 熔断与限流骨架、`/llm-gateway` 3 Tab 与共享 `PricingMeterFormDrawer`；
  - **复用既有底座**：985 `MeteringService` / `PricingService`、995 `CreditService`、993 COS 文件引用能力。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [spec/prototype/index.html](prototype/index.html) | 978 管理端 `/llm-gateway` 增量界面与 720px 四形态试跑交互（FR-09 ~ FR-11, FR-13, UI-01, UI-02） | 已核验（复用 `mai-specs/_ui/base.css`） |
| RES-02 | 979 底座真源 | [979 TECH_DESIGN](../../979-model-runtime-core-and-ops/design/TECH_DESIGN.md) / [979 PRD](../../979-model-runtime-core-and-ops/spec/PRD.md) | 承接 979 四表模型、6 层治理管线与 3 Tab 壳层 | 已核验 |
| RES-03 | 985 计量服务 | [metering.service.ts](../../../apps/api/src/modules/catalog-pricing/metering.service.ts) / [catalog-seed-data.ts](../../../packages/billing/src/domain/catalog-seed-data.ts) | 承接 985 原子计费规则与 `kb.ingest` 聚合结算（FR-05, FR-13） | 已核验 |
| RES-04 | 视觉与 UI 规范 | [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) / [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 管理端增量 UI 设计与审计准绳（UI-01, UI-02, NFR-04） | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 渠道与模型 → 新增模型：能力类型选项 | `对话与推理` / `视觉理解` / `向量检索` / `结果重排` / `文档解析` / `内容审核` | 禁用英文裸枚举 |
| COPY-02 | 路由策略 → 通道隔离选项（新增） | `知识库入库专用通道（与在线对话隔离）` | 对应底层 `kb_ingest` |
| COPY-03 | 路由策略 → 向量策略混选不同模型族保存拦截 | `不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备，避免污染知识库索引。` | 强阻断错误提示 |
| COPY-04 | 路由策略 → 向量策略候选模型不支持目标维度 | `模型「{modelName}」不支持 {dimensions} 维输出，请更换模型或调整策略固定维度。` | `{modelName}` 中文名，`{dimensions}` 整数 |
| COPY-05 | 720px 文档解析试跑 → 文件格式或体积超限 | `暂不支持该文件格式或体积超过 5MB，请上传 JPG、PNG 或单页 PDF 文件。` | 附重新选择按钮 |
| COPY-06 | 720px 试跑 → 开源文档解析服务不可达 | `未能连接到文档解析服务，请检查渠道接入地址、鉴权头与服务运行状态。` | 附「检查渠道」快捷链接 |
| COPY-07 | 720px 向量试跑 → 相似度结果标签 | `两段文本语义相似度：{percent}%` | `{percent}` 保留 1 位小数，等宽数字 |
| COPY-08 | 720px 安全审核试跑 → 三态裁决徽标 | `审核通过` / `建议人工复核` / `已拦截` | 分别对应 `pass` / `review` / `block` |
| COPY-09 | 运行纵览 → 640px 详情抽屉聚合子调用横幅 | `归属业务单：{parentBizLabel}（由父任务聚合单笔结算，本次仅核算真实采购成本）` | `{parentBizLabel}` 如「知识库入库」 |
| COPY-10 | 共享原位计价抽屉 → 按能力族切换提示 | `已按「{capabilityLabel}」自动推荐「{modeLabel}」，保存后立即生效并可用于生产路由。` | 仅首次创建时展示 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ModelType`（新增主类型） | `llm` / `embedding` / `rerank` / `ocr` / `moderation` | 对话与多模态 / 向量检索 / 结果重排 / 文档解析 / 内容审核 | 创建后只读锁定，与 `ModelKeyPrefix` 1:1 映射，驱动 `MODEL_TYPE_MANIFEST` 差异化配置与表单渲染 |
| `ModelCapability`（增量追加） | `embedding` / `rerank` / `ocr` / `moderation` | 向量检索 / 结果重排 / 文档解析 / 内容审核 | 与 979 既有 6 项并列，支持多选（如 `modelType = 'llm'` 的 VLM 同时具备 `vision` 与 `ocr`） |
| `ModelKeyPrefix`（增量扩展） | `llm` / `emb` / `rerank` / `ocr` / `mod` | 对话与视觉 / 向量 / 重排 / 文档解析 / 内容审核 | 创建后只读锁定，总长 ≤ 64 |
| `ModelResourcePool`（增量追加） | `kb_ingest` | 知识库入库专用通道 | `kb.embedding` / `doc.ocr` 系统策略默认开启 |
| `ModelWireProtocol`（1:1 按 5 大渠道类型划分，单行精简命名） | 对话：`openai_chat` / `openai_responses` / `anthropic_messages` / `google_gemini`<br>向量：`embedding_openai` / `embedding_gemini`<br>重排：`rerank_standard` / `dashscope_rerank`<br>文档解析：`ocr_zhipu_layout` / `ocr_paddle` / `ocr_cloud_aliyun`<br>内容审核：`moderation_standard` / `moderation_aliyun` | OpenAI 兼容 / OpenAI Responses / Anthropic Messages / Google Gemini；标准重排协议 / 百炼重排协议；智谱版面解析 / PaddleOCR 协议 / 阿里云文档解析；标准审核协议 / 阿里云内容安全 | 协议与 `ModelType` 严格 1:1 绑定（由 `MODEL_PROTOCOL_MANIFEST` 驱动）；业内标准协议不带厂商名与路径尾巴，保持单行不换行；内置渠道按渠道类型联动过滤（私有化向量/重排与标准审核均归入「自定义接入」） |
| `BillingMode`（观测表增量） | `AGGREGATED_SUB_CALL` | 聚合子调用（不单独扣碎账，实算成本并归属父单） | 与 979 `CREDIT_HOLD_COMMIT` / `COST_ONLY` 并列 |
| 系统内置路由策略 Seed（新增 4 条） | `kb.embedding` | 知识库向量化（默认 1024 维、`kb_ingest` 池） | `profile_type = 'system'`，不可删除 |
| 系统内置路由策略 Seed | `kb.rerank` | 检索结果重排（标准在线池） | `profile_type = 'system'`，不可删除 |
| 系统内置路由策略 Seed | `doc.ocr` | 文档解析与识别（`kb_ingest` 池，支持商业云/开源/VLM） | `profile_type = 'system'`，不可删除 |
| 系统内置路由策略 Seed | `safety.moderation` | 内容安全审核（支持文本与图片底线审核） | `profile_type = 'system'`，不可删除 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：`embedding.embed` / `embedBatch` 自动分批、维度红线与中途取消结算

**关联**：FR-01, FR-07, BR-03, BR-04

- **Given**：已注册 `emb.*` 向量模型（`defaultDimensions: 1024`、`maxBatchSize: 10`）并配置 985 `ACTIVE` 计价规则，绑定至 `kb.embedding` 策略（固定维度 `1024`）。
- **When**：① 传入 25 条文本调用 `embedding.embedBatch`；② 模拟上游返回 `768` 维异常向量；③ 传入 30 条文本并在第 2 批完成后触发 `AbortSignal`；④ 在管理端尝试向 `kb.embedding` 策略添加仅支持 `1536` 维的模型，或添加不同模型标识的 `1024` 维备模型。
- **Then**：① 自动拆为 3 批（10/10/5）执行，返回 25 条严格保序的 1024 维归一化向量，并合并记录 1 条主观测与总 Token 结算；② 维度不符立即抛出 `MODEL_EMBEDDING_DIMENSION_MISMATCH` 且不返回脏向量；③ Abort 立即中止第 3 批，按已完成 2 批真实 Token 精准结算；④ 策略保存被明确拦截（COPY-04 / COPY-03），仅允许同模型跨渠道主备。
- **验证方式**：纯函数单测 + Mock 上游 & 真 PG/Redis 集成测试。

### AC-02：`rerank.rerank` 双协议驱动归一化与超限保护

**关联**：FR-02, FR-08, BR-01

- **Given**：分别配置标准 `/rerank` 协议渠道（兼容 Jina/Cohere/BGE）与阿里云百炼 DashScope Rerank 渠道，模型均已在 985 配置 `ACTIVE` 规则。
- **When**：① 传入 `query` + 10 条 `documents` + `topN: 3` 分别调用两类协议；② 传入超过 `maxDocumentsPerCall` 的文档数组。
- **Then**：① 两类协议均返回严格按 `relevanceScore` / `relevanceBps` 降序的 3 条结果且原始 `index` 准确无误，完成 985 计费与脱敏观测；② 超限前置返回 `MODEL_BATCH_LIMIT_EXCEEDED`。
- **验证方式**：双协议 Fixture 单测 + 集成测试。

### AC-03：`ocr.parse` 三路驱动兼容（商业云 / 开源自建 / VLM 兜底）与媒体脱敏

**关联**：FR-03, FR-08, BR-05, NFR-03

- **Given**：分别配置商业云文档解析驱动、开源自建 HTTP 驱动（Mock MinerU / PaddleOCR 兼容响应）与 VLM 视觉兜底驱动，均接入 `doc.ocr` 策略。
- **When**：① 传入 993 COS 图片与多页 PDF 引用分别调用三路驱动；② 传入不支持的 `.exe` 文件类型；③ 检查 `model_invocation_logs` 与 `pino` 日志。
- **Then**：① 三路驱动均输出统一的 `OcrParseResult`（含 `markdown`、`pages[]`、`pageCount`、`engineType`）；② 不支持格式返回 `MODEL_UNSUPPORTED_MEDIA_TYPE`；③ 观测表与日志中零 Base64 原图/PDF 载荷残留，仅存 COS 引用与脱敏摘要。
- **验证方式**：三路驱动契约单测 + 脱敏检查 + 集成测试。

### AC-04：`moderation.check` 多模态审核归一化与 Fail-Close 安全边界

**关联**：FR-04, FR-08, BR-06

- **Given**：配置标准审核驱动与 VLM 兜底审核驱动并接入 `safety.moderation` 策略。
- **When**：① 分别传入正常文本、疑似敏感文本、高危违规图文调用 `moderation.check`；② 模拟全部审核通道不可用。
- **Then**：① 统一归一化输出 `pass` / `review` / `block` 与各风险类别 `scoreBps`，不与 980 广告法改写产生递归耦合；② 全部通道不可用时明确抛出 `MODEL_PROVIDER_UNAVAILABLE`，绝不静默返回 `pass`。
- **验证方式**：单测 + 故障注入集成测试。

### AC-05：「底层原子实算 + `kb.ingest` 聚合结算」、预扣口径与长程 Hold 探活续约

**关联**：FR-05, FR-13, BR-02, BR-10

- **Given**：租户拥有充足积分；OCR 模型（按页或 VLM 按 Token）与 Embedding 模型（按 Token）均在 985 配置 `ACTIVE` 进价与加价倍率规则。
- **When**：① 模拟上层知识库长程入库任务：按 BR-10 预扣口径发起短 TTL（如 `120s`）`kb.ingest` Hold（获 `parentHoldId`），执行长耗时解析期间触发 2 次 `renewHold` 心跳续约，携带 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId }` 依次调用 `ocr.parse` 与 `embedding.embedBatch`，最后汇总调用 985 `settleAggregatedCommit`；② 模拟任务进程意外中断停止续约；③ 对同一 `ocr.parse` 模型不传 `billingContext` 发起独立调用（验证按页与 VLM-OCR 预扣估算与多退少补）。
- **Then**：① `renewHold` 成功顺延 `expires_at`（超过最大累计生存上限则拒绝续约），入库全流程在 995 积分账本中仅产生 **1 条** `kb.ingest` 扣费流水（零重复扣费），扣减积分等于子调用实算积分之和、`costCnyMicros` 等于所有关联 `parent_hold_id` 的 `model_invocation_logs.cost_cny_micros` 之和（误差为 `0` 且毛利恒为正）；② 停止续约的崩溃任务在原短 TTL 到期后被 995 僵尸回收器自动释放；③ 独立调用按 BR-10 口径完成预扣与真实结算。
- **验证方式**：PG + Redis 7 真库跨模块（`model-runtime` × 985 × 995）端到端集成测试。

### AC-06：`kb_ingest` 独立资源池隔离与按套餐分档并发验证

**关联**：FR-06, BR-07, NFR-01, NFR-02

- **Given**：分别配置 `LITE` 租户（`kb_ingest` 并发上限 `2`，`standard` 并发上限 `3`）与 `PRO` 租户（`kb_ingest` 并发上限 `5`，`priority` 并发上限 `10`）。
- **When**：① `LITE` 租户在 `kb_ingest` 池占满 2 个并发槽位并发起第 3 个入库请求，同时在 `standard` 池发起实时对话/重排请求；② `PRO` 租户同时在 `kb_ingest` 池发起 5 个并发入库请求。
- **Then**：① `LITE` 第 3 个入库请求返回 `MODEL_RATE_LIMITED`（`retryable: true`），但同租户 `standard` 池实时调用 100% 正常通过、零误限流；② `PRO` 租户 5 个并发入库全部放行；③ 治理层 P95 额外开销 ≤ 30ms。
- **验证方式**：Redis 7 多套餐分档并发隔离与延迟基准测试。

### AC-07：管理端 `/llm-gateway` 增量交互、原位配价适配与四形态 720px 试跑

**关联**：FR-09 ~ FR-11, FR-13, UI-01, UI-02, BR-09

- **Given**：具备 `admin.model_gateway.manage` 与 `admin.pricing.manage` 权限的管理员登录管理端 `/llm-gateway`。
- **When**：① 新增开源文档解析渠道并注册 `ocr.*` 模型、配置能力参数；② 原位点击「配置单价」验证自动预选 `FLAT_UNIT`（按页）并保存立即生效，再对 `emb.*` 模型验证自动预选 `LLM_TOKEN`；③ 分别对向量、重排、文档解析、内容审核模型/策略打开 720px 试跑抽屉执行验证；④ 在「运行纵览」按能力类型与「知识库入库」聚合归属筛选并查看 640px 详情抽屉。
- **Then**：① 全程在 3 个一级 Tab 内闭环、零跳转、零裸英文枚举；② 原位配价保存即时变绿标「已配价」且 `modelKey` 只读锁定；③ 720px 试跑抽屉 4 种形态均以 `tn_platform` 正确展示余弦相似度 / 重排分值条 / Markdown 预览 / 审图判定徽标；④ 运行纵览准确展示聚合子调用归属与真实采购成本。
- **验证方式**：管理端浏览器全流程走查 + API 集成测试。

### AC-08：L3 防逃逸门禁扩展与 `web-design-guidelines` 离线逐行审计

**关联**：FR-14, NFR-03, NFR-04

- **Given**：在 `apps/api` 测试分支尝试引入 `cohere-ai` 或硬编码 `api.jina.ai` / 国内云 OCR 端点；完成管理端 978 前端增量页面开发。
- **When**：运行 `pnpm check:constraints`，并按 `.agents/skills/web-design-guidelines/references/command.md` 对 978 新增/修改前端文件执行离线逐行审计。
- **Then**：L3 门禁准确阻断新增的 Rerank / OCR / Moderation 逃逸写法；UI 门禁 U1–U5 全绿；离线可访问性与语义审计 P0/P1 缺陷清零。
- **验证方式**：CI 门禁脚本 + 离线审计报告。

## 待确认事项

无（`kb.ingest` 原子实算 + 聚合结算闭环、`model_assets` 增量复用、OCR 商业云/开源自建/VLM 三路适配、Reranker/Moderation 协议与分工、`kb_ingest` 独立资源池及管理端增量交互均已确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-07 | 初稿创建：基于 979 落位架构与需求压实讨论定稿（原子实算 + `kb.ingest` 聚合结算、`model_assets` 扩展 JSONB、OCR 商业云/开源 MinerU·PaddleOCR·Docling/VLM 三路驱动、`kb_ingest` 第 4 资源池、管理端 3 Tab 与 720px 四形态自适应试跑） | 全文 |
| 2026-12-07（v2） | 依据用户审阅意见修订：① 运行纵览移除单一业务硬编码按钮，改为平台通用「结算方式」下拉筛选；② `kb_ingest` 池单租户并发上限升级为按订阅套餐（TRIAL/LITE/PRO/ENTERPRISE）分档差异化配置；③ 补齐路由策略抽屉 Embedding 主备模型链完整交互（添加/调序/移除/实时维度与跨族校验）；④ 补齐四类能力预扣（Hold）估算口径及 995/985 `renewHold` 业务无关的长程任务心跳探活续约机制（BR-10） | FR-05, FR-06, FR-10 ~ FR-13, UI-01, BR-07, BR-10, AC-05, AC-06, prototype/index.html, BRIEF.md |
| 2026-12-07（v3） | 全文对照 979/985/995 真实代码复审收口：① `BR-10` 补齐 `renewHold` 非 `HELD` 态幂等返回 + 995 `Late Commit` 兜底与 `maxSingleHoldPoints` 超大文档边界；② `FR-07`/`BR-03` 改用 `embeddingFamily ?? providerModelId` 判定向量空间家族以兼容多渠道托管同一开源模型；③ `FR-12` 补齐通用结算方式与父业务键索引；④ 同步 `US-04` 与 `§7 Scope` 范围清单 | US-04, FR-07, FR-12, BR-03, BR-10, §7 Scope |
| 2026-12-07（v4） | 依据用户架构决策升级 `model_assets` 模型抽象：① 新增 `model_type`（`llm`/`embedding`/`rerank`/`ocr`/`moderation`，创建后只读，1:1 映射 `model_key` 前缀）；② 差异化参数统一命名为 `config_json`（JSONB）并引入轻量声明式 `MODEL_TYPE_MANIFEST` 驱动后端校验与前端动态表单渲染；③ 直接删除原顶层 `context_window_tokens` / `max_output_tokens` 列（迁入 `llm` 类型专属 `config_json`） | FR-01, FR-07, FR-09, FR-12, BR-01, BR-03, 枚举表, BRIEF.md |
| 2026-12-07（v5） | 依据管理端走查沉淀统一「渠道类型 → 内置渠道 → 单行接口协议 → 模型资产与计费形态」四层 1:1 正交范式：① 渠道协议按 5 大服务类型严格 1:1 划分（新增 `embedding_openai`/`embedding_gemini`/`ocr_zhipu_layout`/`ocr_paddle`/`moderation_aliyun`，私有化 OCR 收口为 PaddleOCR、商业云审核收口为阿里云），彻底移除模型表单中冗余的解析/审核引擎下拉框；② 内置渠道预设（`SERVICE_PROVIDER_PRESETS`）按渠道类型联动过滤，消除跨类型厂商误现，私有化向量/重排与标准审核统一走「自定义接入」；③ 业内标准协议名精简单行展示（≤10 字，说明收进 tooltip）；④ 定价抽屉与毛利试算按 `MODEL_TYPE_MANIFEST`（`hasOutputTokens`/`supportsPromptCache`）自动隐藏无意义的输出与四维缓存字段（995/985 数据模型 0 改动）；⑤ 渠道抽屉直接展示已挂载模型列表与「新增模型」直达入口，模型注册按所选渠道自动锁定模型类型。后续 977 等新模态均沿用此范式扩展。 | FR-03, FR-04, FR-08, FR-09, FR-12, FR-13, UI-01, UI-02, 枚举表 |
