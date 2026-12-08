# 素材索引 — 976

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 对应 Phase 1 规划项 W2-4（由原 brand-kb-pgvector-rag 升级为平台级业务无关基础设施模块 @lingshu/kb），遵循 994/995/993/979 分层解耦范式，通过 bizScope / visibility / metadata 统一支撑品牌通用库、门店专属库、FAQ 话术库及未来平台行业只读知识包、合同模板库等场景。
- 技术路线已拍板为方案 B（内核自建 @lingshu/kb + 重解析器插拔开源）：100% TypeScript 复用现有 PG16(pgvector) + Redis + BullMQ(981) + COS直传(993) + Model Runtime(978/979)，不外挂 RAGFlow/Dify 等重型独立平台，避免多租户 RLS 与 985/995 计费闭环被旁路。
- 中文关键词与混合检索方案已拍板为方案 1（2026-12-08 评审确认升级分词器）：应用层中文分词（`TokenizerPort` 抽象，直接使用成熟开源 `@node-rs/jieba` Rust N-API 预编译包——索引端 `cutForSearch` 多粒度切分 + 查询端 `cut` + 英文/数字型号保留，零 `node-gyp` 编译、100% 兼容云托管 PG RDS）+ PG 原生 `tsvector`/GIN 倒排索引；与 pgvector(HNSW) 向量召回组合，经 RRF 融合后调用 978 `rerank.rerank` 精排；检索引擎收口于 Port 后预留未来演进空间。
- 切片与检索能力一步到位支持：Parent-Child 父子切片（小块精准召回 + 父块完整上下文）+ 结构化 Q&A 对 + 向量/关键词混合召回 + RRF 融合 + Rerank 精排 + 原文出处溯源（Citation）与单条切片增量修改。
- 首期知识源覆盖：文件上传（PDF/DOCX/MD/TXT/CSV/XLSX，复用 993 FileScenePolicyRegistry 与 978 ocr.parse 商业云/开源解析器驱动）、纯文本录入、结构化 Q&A 对录入/导入；网页 URL 抓取放二期，本 Feature 做好 DocumentSourceAdapter 来源渠道抽象。
- 计费与并发隔离：100% 复用 978 已交付的 `kb.ingest` 复合聚合结算（`settleAggregatedCommit`）、`renewHold` 心跳续约与 `kb_ingest` 按套餐分档并发隔离池，以及 `moderation.check` 内容安全审核。**聚合结算唯一口径（已固化至 `05-saas-security-billing.md`，禁止偏移）**：`kb.ingest`（3 点/页）仅作 `estimateAndHold` 保守预冻结基线，终态严格按全部子调用（OCR/VLM/Moderation/Embedding）实算积分之和 `actualPoints = sum(subCall.points)` 与真实采购成本之和 `costCnyMicros = sum(subCall.costCnyMicros)` 经 `settleAggregatedCommit` 单笔多退少补（`breakdown` 加总 0 误差）。
- 交付策略采用 Wave 2 后端底座先行（@lingshu/kb + PG 迁移与 FORCE RLS + job-worker 异步入库管线 + apps/api 商家端/管理端知识库及召回测试 API + 跨租户真库集成验收），不引入前端代码改动，前端能力作为显式待补债务登记至 Wave 3 / 后续前端 Feature 统一闭环。

## 开放问题

- 【后续阶段归属已落盘 - Wave 3 (`007-web-merchant-workspace` & `008-admin-llm-runtime-and-session-replay`)】(1) 商家端知识库工作台（零参数预设上传 PDF/Docx/表格/独立图片/纯文本、有效期设置、异步解析实时进度、结构化 Q&A 话术管理、切片原位微调与启停、召回测试沙箱含多路打分与原文/原图溯源、单店自动折叠门店层/多店切换）；(2) 对话流 A2UI 知识入库卡片（拖拽文件/海报/口述卖点 → 展示解析摘要与推荐 Q&A 一键确认入库）；(3) 消费 976 `kb_search_logs` 的商家端轻量效果洞察（收录总量、近 7 天高频引用知识 Top、高频零命中待补问题一键转标准 Q&A）、HITL 改稿一键写回知识库及临期/僵尸知识清理提醒；(4) 管理端平台行业知识包运营台、跨租户容量/零命中率/入库异常观测与重跑控制。
- 【后续阶段归属已落盘 - Wave 4 (`009-business-batch-jobs-and-briefing`)】`Session → Skill / 知识库` 高频纠偏与高转化话术自动候选提炼闭环。
- 【后续阶段归属已落盘 - Phase 2+（规模化运营期）】音视频转写入库（复用 977 ASR）、网页 URL 抓取、离线 RAG 黄金评测集（Golden Dataset：Recall@K / MRR / NDCG 回归评测）、跨文档语义冲突检测、原生以图搜图与大客多级审批流。
- （原 PRD/技术设计待细化 4 项及治理/观测底座项均已于 2026-12-08 拍板并写入 `spec/PRD.md`。）
