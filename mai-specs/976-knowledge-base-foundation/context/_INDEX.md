# 素材索引 — 976

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 对应 Phase 1 规划项 W2-4（由原 brand-kb-pgvector-rag 升级为平台级业务无关基础设施模块 @lingshu/kb），遵循 994/995/993/979 分层解耦范式，通过 bizScope / visibility / metadata 统一支撑品牌通用库、门店专属库、FAQ 话术库及未来平台行业只读知识包、合同模板库等场景。
- 技术路线已拍板为方案 B（内核自建 @lingshu/kb + 重解析器插拔开源）：100% TypeScript 复用现有 PG16(pgvector) + Redis + BullMQ(981) + COS直传(993) + Model Runtime(978/979)，不外挂 RAGFlow/Dify 等重型独立平台，避免多租户 RLS 与 985/995 计费闭环被旁路。
- 中文关键词与混合检索方案已拍板为方案 1：应用层中文分词（TokenizerPort 抽象，首期基于 Node 24 原生 Intl.Segmenter + 英文/数字型号保留，零新增依赖且 100% 兼容云托管 PG RDS）+ PG 原生 tsvector/GIN 倒排索引；与 pgvector(HNSW) 向量召回组合，经 RRF 融合后调用 978 rerank.rerank 精排；检索引擎收口于 Port 后预留未来演进空间。
- 切片与检索能力一步到位支持：Parent-Child 父子切片（小块精准召回 + 父块完整上下文）+ 结构化 Q&A 对 + 向量/关键词混合召回 + RRF 融合 + Rerank 精排 + 原文出处溯源（Citation）与单条切片增量修改。
- 首期知识源覆盖：文件上传（PDF/DOCX/MD/TXT/CSV/XLSX，复用 993 FileScenePolicyRegistry 与 978 ocr.parse 商业云/开源解析器驱动）、纯文本录入、结构化 Q&A 对录入/导入；网页 URL 抓取放二期，本 Feature 做好 DocumentSourceAdapter 来源渠道抽象。
- 计费与并发隔离：100% 复用 978 已交付的 kb.ingest 复合聚合结算（settleAggregatedCommit）、renewHold 心跳续约与 kb_ingest 按套餐分档并发隔离池，以及 moderation.check 内容安全审核。
- 交付策略采用 Wave 2 后端底座先行（@lingshu/kb + PG 迁移与 FORCE RLS + job-worker 异步入库管线 + apps/api 商家端/管理端知识库及召回测试 API + 跨租户真库集成验收），不引入前端代码改动，前端能力作为显式待补债务登记至 Wave 3 / 后续前端 Feature 统一闭环。

## 开放问题

- 【前端待补债务登记 - W2-4】需在 Wave 3（007-web-merchant-workspace / 管理端补债 Feature）中完整补齐以下前端界面（连同 Wave 2 其他前置 Feature 的前端债务统一跟踪）：(1) 商家端知识库工作台（零参数预设策略上传 PDF/Docx/表格/纯文本、异步解析与切片实时进度、结构化 FAQ 话术管理、切片/QA 原位微调与启停、召回测试沙箱含向量/关键词/重排分与原文溯源、单店默认折叠门店层/多店支持品牌库+门店库切换）；(2) 对话流 A2UI 知识入库卡片（拖拽文件/口述卖点 → 展示解析摘要与推荐 FAQ 一键确认入库）；(3) 管理端平台行业知识包管理、租户知识库容量/入库异常观测与重跑控制。
- 【PRD/技术设计待细化】各套餐（TRIAL/LITE/PRO/ENTERPRISE）的知识库容量配额（知识库数量、文档数量、总字符/切片上限、单文件大小上限）与超限降级策略。
- 【PRD/技术设计待细化】多门店场景下的检索继承与优先级规则（门店专属库 vs 品牌通用库 vs 平台官方行业只读库的合并召回、冲突覆写或加权策略）。
- 【PRD/技术设计待细化】入库管线触发 978 moderation.check 的粒度与策略（整篇/分块审核、命中敏感内容时是阻断入库还是标记隔离、合规词库 980 与内容安全审核 978 的边界）。
- 【PRD/技术设计待细化】Embedding 模型切换或维度升级时的知识库索引版本管理与平滑重建（Re-index）机制。
