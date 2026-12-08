# 978: 检索、解析与安全审核模型引擎（Embedding/Reranker/OCR/Moderation）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/model-runtime,packages/db,packages/shared,apps/api,apps/web-admin |

## 一句话描述

在 packages/model-runtime 统一治理底座上扩展检索与解析能力族：交付向量模型（embedding.embed/embedBatch 含维度校验与自动分批）、重排模型（rerank.rerank）、文档解析与 OCR（ocr.parse）及内容安全审核模型（moderation.check）四类强类型原语与 Adapter；对接 kb.ingest 双轨计量与知识库入库资源池隔离；在 web-admin 运营台扩展对应模型探活（向量维度、重排打分、OCR/审图试跑）与调用观测。

## 背景

紧接 Model Runtime 核心底座（W2-3a），在品牌知识库 RAG、多模态素材审核与商家资料解析开工前，先在底座层补齐 Embedding、Reranker、OCR 与 Moderation 四个基础能力族，实现全模态统一运营与计费。

## 关键决策

- **底层模型全原子计费 + `kb.ingest` 聚合结算（Composite Rollup）+ Hold 心跳续约**：4 类模型全部作为一等原子计费能力（1:1 `modelKey === meterKey`，前缀扩展为 `llm` / `emb` / `rerank` / `ocr` / `mod`）；独立调用按 BR-10 预扣口径执行 Hold/Commit；知识库入库等复合任务通过 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId }` 按每笔子调用真实进价与折算积分实算、记观测归因，最终由父任务调用 985 `settleAggregatedCommit` 单笔聚合结算（多退少补），确保平台永不倒挂亏损、商家账单干净、财务 100% 账实对账；并在 995/985 新增 `renewHold` 支撑长程解析任务按短初始 TTL + 探活心跳续约（防击穿上限且崩溃 2~3 分钟自动释放）。
- **979 资产表升级（`model_type` + `config_json` + 声明式 Manifest）**：复用 979 `model_assets` 表，新增主类型列 `model_type`（`llm` / `embedding` / `rerank` / `ocr` / `moderation`，创建后只读，与 `model_key` 前缀 1:1 确定性映射）与类型专属参数列 `config_json`（JSONB），并直接删除原顶层 `context_window_tokens` / `max_output_tokens` 两列（迁入 `llm` 类型专属 `config_json`）；在 `packages/shared` 定义轻量声明式 `MODEL_TYPE_MANIFEST`，后端按 `model_type` 强校验、前端按 Manifest 自动渲染表单，同时保留 `capabilities` 多选以支持 VLM 兼任 OCR/审核兜底路由。
- **Embedding 维度红线与向量空间保护**：`embedding` 策略强制绑定固定输出维度，运行时逐条强校验返回向量长度；默认禁止跨不同向量模型族自动 Fallback（仅允许同一模型跨主/备渠道容灾），并内置自动分批与中途 Abort 按已完成批次结算。
- **OCR 纯模型执行层 + 三路可插拔驱动**：`ocr.parse` 专注视觉/文档模型解析（不侵入纯文本提取与切片），统一适配商业云文档解析、开源自建 HTTP 方案（兼容 MinerU / PaddleOCR / Docling）与 979 VLM 视觉兜底三路驱动；观测日志严禁落库原图/PDF Base64。
- **Reranker / Moderation 与 `kb_ingest` 按套餐分档隔离池**：Reranker 覆盖标准 `/rerank`（Cohere/Jina/BGE）与百炼 DashScope 协议；Moderation 定位为多模态底线内容安全审核（与 980 广告法改写正交独立，全通道不可用时 Fail-Close 不静默放行）；扩展第 4 个独立 Redis 资源池 `kb_ingest` 且单租户并发上限按订阅套餐分档（默认 `TRIAL: 1` / `LITE: 2` / `PRO: 5` / `ENTERPRISE: 10`），彻底隔离离线批量入库与实时在线对话（`standard`/`priority`）。
- **管理端零新增顶层 Tab 增量承载**：沿用 979 `/llm-gateway` 3 Tab、720px 自适应试跑抽屉（扩展向量余弦相似度、重排打分、OCR Markdown、安全审核 4 种形态）与共享原位计价抽屉（按能力族智能预选按量/按词元并立即生效）。

## 2026-12-08 审核渠道补充验收

沿用现有模型网关和一对 AK/SK，将阿里云审核服务码登记为渠道内模型 ID，内置文本输入、文本输出、图片输入、图片输出、图文联合以及文本与文件审核。通过 ACS3 签名接入多模态同步审核，图片可使用 HTTPS 链接或受控 Base64 上传，文本与文件审核通过 `fileUrls` 送审。试跑按模态显示表单，缺少文件链接时在本地提示并阻止调用。渠道密钥加密存储，试跑可显示脱敏裁决摘要及厂商请求 ID。

管理端同时补齐按协议联动的计费模式与向量模型上下文长度显示。此次通过全仓类型检查、工程门禁、46 项模型运行时测试和 PostgreSQL / Redis 审核渠道集成测试。使用实际阿里云账号验证了文本输入、文本输出与文本加公开测试 PDF，用户确认本轮验收。图片和图文服务已通过协议及本地集成验证，历史云侧 Base64 试跑曾返回授权校验错误，授权调整后未重复真实图片试跑。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD（有效需求来源）](spec/PRD.md)
- [管理端模型网关 978 增量高保真静态原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（[HTML 审阅版](design/TECH_DESIGN.html)）
- [供评审代码设计 CODE_DESIGN](design/CODE_DESIGN.md)
- [方案评审 DESIGN_REVIEW](review/design_review.md)
- [代码评审 CODE_REVIEW](review/code_review.md)
