# PRD：企业级知识库底座与多租户混合检索（@lingshu/kb）

> 状态：草稿（待人工评审） | 负责人：wangxing | Profile：`standard` | 模板：[PRD.tmpl.md](../../_templates/PRD.tmpl.md) | 有效需求来源：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 2026-12-08 需求评审决策

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 灵枢 AI 已完成 Wave 2 前置底座（981 BullMQ 异步引擎、980 合规闸门、979/978/977 全模态 Model Runtime、993 通用 COS 直传与 985/995 计费积分中心），但缺少业务无关、可复用的多租户知识库底座，导致即将启动的企微私域客服、追爆内容工厂、无官网 GEO、数字人直播弹幕与 AI 外呼无法挂载高可信企业知识。
  2. 传统 RAG 普遍存在“硬切碎片化”问题：价目表/套餐对比表被腰斩、PDF/DOCX 内嵌商品图与文字割裂、检索结果断章取义；同时中小企业大量核心知识以**手机海报、价目表截图、门店菜单照片**等独立图片形态存在，纯文本知识库难以承接。
  3. 外挂独立开源平台（如 RAGFlow/Dify）会旁路灵枢已建立的多租户代码级 + PG FORCE RLS 隔离与 `kb.ingest` 积分计费闭环，且运维复杂度高。
- **目标**：
  1. 建设 100% TypeScript、彻底业务无关的平台级知识库底座 `@lingshu/kb`，通过 `bizScope / visibility / metadata` 统一支撑品牌通用库、门店专属库、FAQ 话术库与平台官方行业只读知识包。
  2. 一步到位交付 **4 层防碎片化机制**（Parent-Child 父子切片+章节面包屑、表格原子化/表头随行注入、图文混排 COS 锚定+上下文感知 VLM 描述、Q&A 原子单元），并采用**统一语义桥接多模态路线**直接支持“文档内嵌图文”与“独立图片入库及带图召回”。
  3. 落地 PG16 `pgvector`（HNSW）+ 应用层中文分词 `tsvector`/GIN 倒排混合召回、RRF 融合、门店轻量加权与 978 `rerank.rerank` 精排，提供双端物理隔离 API、统一 `kb.ingest`/检索计费闭环、Embedding 平滑重建索引（Re-index）与真库跨租户隔离验收。
- **成功指标**：
  - **跨租户隔离**：真库 PG + FORCE RLS 集成测试下，向量检索与全文检索跨租户越权召回率为 **0%**。
  - **防碎片化完整度**：含表格、内嵌图片、独立图片及 Q&A 的测试样本入库后，召回结果 100% 返回完整父块上下文、章节路径与关联图片资产引用（Citation），无断表、无图文失联。
  - **检索性能**：单租户常规规模（≤ 5 万子块）混合召回（向量 + 全文 + RRF，不含外部 Rerank 网络耗时）P95 延迟 ≤ 300ms。
  - **计费与零故障**：入库异常失败 100% 按 `kb.ingest` 规则免单/释放预冻结；Re-index 重建期间旧版本持续提供检索服务，切换零中断。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 租户老板（`tenant_owner`） | 新建品牌通用知识库并上传企业画册 PDF、价目表 Excel、活动海报图片 | 作为租户老板，我希望上传图文文档、表格和活动海报图时系统自动解析且不把价目表和配图切碎，以便 AI 员工回答客户时既准确又能附带原图。 | FR-01, FR-02, FR-03, FR-09 |
| US-02 | 租户老板 / 店长（`store_manager`） | 录入高频客户问答话术或微调单条不准确的知识切片 | 作为老板或店长，我希望直接录入/批量导入结构化 Q&A（可附带配图），并能对单条已入库切片原位修改或停用，以便快速修正 AI 回答口径而无需整篇重传。 | FR-05, FR-06, FR-10 |
| US-03 | 多店店长（`store_manager`） | 维护本门店专属活动/地址/技师介绍 | 作为门店店长，我希望只管理本店专属知识库，同时能查看和复用总部品牌通用库，且客户咨询本店时优先命中本店最新规则，以便兼顾总部统一与门店差异化。 | FR-01, FR-07, FR-10 |
| US-04 | 租户老板 / 店长 | 验证知识库入库效果与召回质量 | 作为知识库管理员，我希望在召回测试沙箱中输入真实客户提问，查看向量/关键词/重排分数、命中的子块、返回的完整父块和配图引用，以便确认上线前检索准确。 | FR-07, FR-08, FR-09 |
| US-05 | 一线专员（`store_operator`）/ 下游 AI 员工（Agent Worker） | 企微客服、内容工厂、GEO 或外呼任务执行时检索企业知识 | 作为下游 AI 员工，我希望通过统一检索端口按租户、门店、业务标签与知识库范围进行混合召回，拿到高相关度父块上下文、出处与图片资产引用，以便生成可信回复与内容。 | FR-07, FR-10, FR-14 |
| US-06 | 平台管理员（`platform_admin`） | 建设官方行业通用知识包（如餐饮/医美通用服务规范） | 作为平台运营，我希望在管理端维护只读的平台行业知识库并开放给租户按需挂载，以便新商家零冷启动也能获得基础行业知识。 | FR-01, FR-11 |
| US-07 | 平台管理员（`platform_admin`） | 排查租户文档解析失败、监控知识库容量或升级平台 Embedding 模型 | 作为平台运维，我希望查看跨租户知识库容量与入库任务异常、按需触发失败重跑，并在切换更高精度 Embedding 模型时后台平滑重建索引不中断线上检索。 | FR-12, FR-13 |
| US-08 | 平台风控与财务治理 | 租户上传违法违禁材料（含违规图片），或租户欠费/被风控冻结 | 作为平台系统，我希望在入库阶段自动拦截违法违禁文档与图片不写入检索索引，并在租户余额不足或只读冻结时统一遵循全局算力门禁阻断一切写入与耗算力检索、仅保留不耗算力的只读查看与导出，杜绝业务漂移后门。 | FR-04, FR-14, CHG-04 |

---

## 3. 总体业务流程

### BF-01：多源知识入库与防碎片化异步处理流程

**参与者与起止**：租户老板/店长（或平台管理员）触发文档/图片/纯文本/Q&A 创建 → 同步校验权限、护栏与状态 → 异步管线完成解析、图文锚定、防碎片化切片、内容安全审核、向量化/分词索引与积分聚合结算 → 文档变为 `READY`（或终态失败/安全驳回）。

```mermaid
flowchart LR
    A["用户提交知识源<br/>(文件/独立图片/纯文本/Q&A)"] --> B["API 同步校验<br/>权限 / 护栏 / 冻结态 / 993 COS 确认"]
    B --> C["写入知识文档记录<br/>状态 QUEUED 并投递 981 BullMQ"]
    C --> D["Job Worker 消费<br/>获取 kb_ingest 并发租约 & 预冻结积分"]
    D --> E{"来源类型"}
    E -->|PDF/DOCX/表格/图片| F["978 ocr.parse 分批版面解析<br/>内嵌图经 CHG-03/解包转存 COS + VLM 描述"]
    E -->|纯文本/MD| G["结构化 AST 解析"]
    E -->|结构化 Q&A| H["原子单元构建<br/>(问+相似问+答+配图)"]
    F --> I["防碎片化切片<br/>Parent-Child / 表格原子化 / 表头注入"]
    G --> I
    I --> J["978 moderation.check<br/>文本 + 图片多模态内容安全审核"]
    H --> J
    J -->|命中 block 或 review| K["整篇标记 REJECTED_UNSAFE<br/>不写检索索引并按实结算防白嫖"]
    J -->|全部 pass| L["978 embedding.embedBatch<br/>+ 应用层中文分词 tsvector"]
    L --> M["事务原子落库切片与新版本生效<br/>settleAggregatedCommit 聚合结算"]
    M --> N["文档状态 READY<br/>开放混合检索"]
```

**流程说明**：
- 异步处理全程受 978 `kb_ingest` 套餐分档并发池与 `renewHold` 心跳续约保护（关联 FR-03、FR-09）。
- 任一系统级解析/模型异常（非安全驳回）在重试耗尽后标记为 `FAILED`，记录结构化错误原因，按 `kb.ingest` `freeOnFailure=true` 释放预冻结积分，支持商家/平台手动重跑（关联 FR-09、FR-12）。

### BF-02：多层级混合检索、带图溯源与精排流程

**参与者与起止**：下游 Agent（或商家端召回测试沙箱）发起检索请求 → 作用域与租户强隔离过滤 → 向量 + 关键词双路并行召回 → RRF 融合 + 门店轻量加权 → 978 Rerank 精排 → 组装父块上下文、章节面包屑与图片资产引用返回并计量计费。

```mermaid
flowchart LR
    A["检索请求<br/>(query, tenantId, storeId, kbIds, filters)"] --> B["全局冻结/余额门禁 + 可见知识库校验<br/>(门店专属 + 品牌通用 + 已挂载平台库)"]
    B --> C["Query 预处理<br/>978 Query Embedding + 中文分词 tsquery"]
    C --> D1["向量路: pgvector HNSW<br/>(过滤 active_index_version + is_enabled + 有效期)"]
    C --> D2["全文路: PG tsvector GIN<br/>(中文分词 + 英文/数字型号保留 + 有效期)"]
    D1 --> E["RRF 融合排序<br/>+ STORE_SCOPED 轻量加权<br/>+ Q&A 高置信信号标记"]
    D2 --> E
    E --> F["978 rerank.rerank 精排<br/>(取 Top-K 与相关性阈值过滤)"]
    F --> G["按 child -> parent 聚合去重与预算截断<br/>拼装章节面包屑 + Citation + 图片资产引用"]
    G --> H["记录检索计量计费与观测日志<br/>返回标准化检索结果"]
```

**流程说明**：
- 若多个子块命中同一父块，结果层自动去重合并并保留最高得分，避免重复上下文浪费 LLM Token（关联 FR-07）。
- 商家端召回测试沙箱（FR-08）与 Agent 检索共用同一底层引擎，额外回传各路原始得分（向量分、关键词分、RRF 分、Rerank 分）与命中子块高亮位置，且同样按普通检索积分计费。

### BF-03：Embedding 模型/维度升级平滑重建索引（Re-index）流程

**参与者与起止**：平台管理员（或租户在平台允许下）对指定知识库触发 Re-index → 分配新 `indexVersion` → 后台异步重算所有有效切片向量 → 全部完成后原子切换 `activeIndexVersion` → 异步清理旧版本向量数据。

```mermaid
flowchart LR
    A["触发知识库 Re-index<br/>(目标 embeddingModelKey / 维度)"] --> B["创建目标 indexVersion=N+1<br/>原 activeIndexVersion=N 保持对外服务"]
    B --> C["981 BullMQ 分批重算有效切片向量<br/>(受 kb_ingest 并发池控制)"]
    C --> D{"全部切片重建成功?"}
    D -->|是| E["事务原子切换 activeIndexVersion=N+1<br/>更新知识库绑定模型与维度"]
    E --> F["延迟异步清理旧版 N 向量数据"]
    D -->|否| G["标记 Re-index 任务 FAILED<br/>保留旧版 N 继续服务并支持重试"]
```

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 拥有 `kb.manage`（或 `admin.kb.manage`）的用户创建、编辑、查询、删除知识库，或租户挂载/取消挂载平台行业库 | 知识库名称、描述、`scope`（`TENANT_GLOBAL` / `STORE_SCOPED` / `PLATFORM_SHARED`）、可选 `storeId`、`bizScope`（如 `brand_general` / `faq` / `product_catalog` / `industry_pack`）、自定义 `metadata` 标签、默认检索/切片策略预设 | 校验作用域与角色权限（见 BR-04）；单店租户新建知识库默认 `TENANT_GLOBAL`；创建时绑定当前系统默认 Embedding 模型与维度并初始化 `activeIndexVersion=1`；支持按 `bizScope`、`scope`、`storeId` 列表检索及获取已入库原文件临时下载链接；租户可列出已发布的 `PLATFORM_SHARED` 知识包并执行挂载/取消挂载；删除知识库采用软删除并异步清理关联向量与未引用解析副产物 | 返回标准知识库实体与统计摘要（文档数、切片数、占用存储字节、索引版本、状态） | BR-01, BR-04, BR-11 |
| FR-02 | 用户向目标知识库提交文档、独立图片或纯文本知识 | 1) 文件/图片：经 993 COS 直传确认后的 `storageFileId`、原始文件名、可选 `bizTags`/`metadata`、`sourceChannel`（默认 `manual_upload`）、`effectiveFrom`/`expiresAt`、`duplicatePolicy`（`REJECT` / `OVERWRITE`）；2) 纯文本：标题、正文（Markdown/纯文本）、可选 `metadata`、`sourceChannel` 与有效期 | 校验租户余额/非冻结态、工程护栏（BR-02、BR-12）与同知识库内容指纹判重（FR-15）；支持文件格式 `PDF / DOCX / MD / TXT / CSV / XLSX` 与独立图片格式 `JPG / PNG / WebP`；通过 `DocumentSourceAdapter` 抽象封装来源读取（本次实现 `FILE`、`IMAGE`、`PLAIN_TEXT`、`QA_SET`，预留二期 `AUDIO_VIDEO`、`WEB_URL`）；记录来源渠道 `sourceChannel`（`manual_upload` / `a2ui_chat_ingest` / `hitl_writeback` / `zero_hit_convert`）衔接 Wave 3；创建文档记录置为 `QUEUED` 并投递 981 BullMQ 入库任务（携带幂等键） | 返回 `documentId`、初始状态 `QUEUED` 及关联异步任务标识；命中重复且策略为 `REJECT` 时返回既有 `documentId` 提示去重；拒绝超限或不支持格式并返回明确错误码 | FR-03, FR-09, FR-15, BR-02, BR-12, BR-13 |
| FR-03 | 981 `job-worker` 消费知识库入库任务 | `documentId`、`tenantId`、`kbId`、来源类型与 COS 文件引用 | 执行 **4 层防碎片化解析与切片（含零漂移降本路由）**：<br/>1) **版面与多模态解析**：<br/>   - **PDF 按页智能分流（保守回退 OCR）**：先本地探测逐页文本层、图像与版面坐标特征；仅当页面具备完整文本层、无内嵌大图且无表格/多栏特征时本地免费直提文本（0 OCR 成本）；凡扫描页、乱码/低文本页、含图页或疑似表格/多栏页，合并连续页码按 `maxPagesPerCall` 分批调用 978 `ocr.parse`（智谱/阿里云透传 `pageRange`，`ocr_paddle` 拆分子 PDF Buffer 分批调用），最终按原页序拼接；<br/>   - **DOCX/MD/TXT/CSV/XLSX**：使用结构化解析器（0 OCR 成本）；<br/>   - **内嵌图去噪、去重与锚定**：DOCX 解包与 PDF（经 CHG-03 `OcrPageBlock.extractedImages`）提取的内嵌图，先过滤极小装饰图（`< 5KB` 或 `< 64×64px` 或极端细长分隔条）并按同文档 SHA-256 去重（重复出现 ≥ 3 页的页眉/页脚 Logo 自动跳过锚定），有效图片经 993 `FileService.ingestServerStream` 转存 COS（`kb/extracted_asset`，`SERVER_ONLY`）后结合前后上下文调用 979 VLM（经 CHG-05 `AGGREGATED_SUB_CALL`）生成中文语义描述锚定回原文；<br/>   - **独立图片（`IMAGE`）**：默认单次调用 979 VLM（双任务 Prompt 同时完整抄录图内文字/价格/表格 + 输出中文画面语义描述，免双调省成本）并绑定原图 COS 引用；仅显式指定密集扫描件高精度模式（`HIGH_DENSITY_OCR`）时追加调用 `ocr.parse`；<br/>2) **父子切片**：按标题与自然段落切分 Parent Chunk（默认约 1,000~2,000 字）与 Child Chunk（默认约 200~400 字），每块记录完整章节面包屑路径（`sectionPath`）与页码；<br/>3) **表格防碎**：中小型表格（≤ 2,000 字）作为不可拆分的原子父块保留并按行生成多条带表头子块；超大表格/CSV/XLSX 按行分组时强制在每片头部自动注入表头行；<br/>4) **向量与中文分词索引**：调用 978 `embedding.embedBatch` 写入 `pgvector`，同步经 `TokenizerPort`（`@node-rs/jieba` `cutForSearch` 多粒度中文分词 + 英文/数字型号保留）生成 PG `tsvector` | 生成关联父块、子块与图片资产映射记录；全程维护 `parsingProgress` 阶段状态并在完成后置文档为 `READY` | FR-02, FR-04, FR-09, CHG-03, CHG-05, BR-05 |
| FR-04 | 切片完成、写入检索索引之前 | 本次文档的全部父块文本（或 Q&A 原子单元文本），以及**所有关联图片**（独立图片、文档提取内嵌图、Q&A `attachmentFileIds` 配图） | 仅调用 978 `moderation.check` 执行通用多模态内容安全审核（文本 + 图片 `type: 'image'` 传 `cosFileId`，拦涉政/涉黄/暴恐/违法违禁/违规二维码），不调用 980 广告法词库（见 BR-06）；按父块文本与图片批量检测；若任一文本块或图片命中 `block`（高危阻断）或 `review`（默认 Fail-Close 视为阻断并标明触发疑似复核），立即中止入库流程，整篇文档/Q&A 标记为 `REJECTED_UNSAFE`，记录脱敏命中的分类与摘要原因，**不写入有效检索向量与倒排索引** | 文本与图片均 `pass` 则继续向量化；任一项未通过则置为 `REJECTED_UNSAFE` 且对检索完全不可见 | FR-03, FR-05, BR-06 |
| FR-05 | 拥有管理权限的用户维护或导出结构化 Q&A 知识 | 单条 Q&A（标准问 `question`、相似问列表 `similarQuestions`、标准答 `answer`、可选配图 `attachmentFileIds`、标签/元数据、`sourceChannel`、可选有效期 `effectiveFrom`/`expiresAt`、启停状态），或批量导入数组（单次 ≤ 500 条）；或 Q&A 导出请求（`JSON` / `CSV`） | 每条 Q&A 作为不可切分的**原子单元**入库：校验护栏与内容指纹 → 走 FR-04 安全审核 → 对标准问及相似问分别生成向量与中文分词 `tsvector`，并关联同一标准答案与配图引用；支持分页列表、按关键词/标签筛选、单条修改、启停切换、软删除以及不耗算力的 **JSON/CSV 列表导出** | Q&A 原子单元生效后参与混合检索（自动遵循有效期过滤），命中时完整返回标准答与配图附件，绝不拆分问答；导出返回标准化 JSON/CSV 数据 | FR-04, FR-07, FR-09, FR-14, FR-15, BR-02, BR-13 |
| FR-06 | 用户对已有文档上传新版本覆盖，或对单条已入库切片/Q&A 进行原位修改、启停或元数据编辑 | 1) 文档覆盖：`documentId` + 新文件/文本；2) 切片微调：`chunkId` + 新正文/启停状态/标签 | **文档覆盖更新**：递增文档 `version`，异步解析构建新版本切片；**构建期间旧版本切片继续对外提供检索**，新版本 `READY` 后事务原子切换生效并软归档旧版切片。<br/>**切片/Q&A 原位微调**：修改正文时仅针对该单条切片重跑 978 安全审核、单条 Embedding 与 `tsvector` 更新；仅修改启停状态（`isEnabled`）或 `metadata` 标签时不触发模型重算，立即生效 | 文档更新实现零停机切换；单条微调秒级/异步生效且不触发整篇文档重解析 | FR-03, FR-04, FR-09, BR-07 |
| FR-07 | 下游 Agent（通过 `@lingshu/kb` `KbSearchPort`）或业务 API 发起多租户混合检索 | `tenantId`（必填）、`query`、可选 `storeId`、`kbIds`、`bizScopes`、`includePlatformShared`、`metadataFilter`、`topK`（默认 5，上限 20）、`maxContextChars`（可选上下文字符预算）、`scoreThreshold`、`enableRerank`（默认开启）、`callerSource` | 1) 强校验 `tenantId` 与可见知识库集合（自动包含本租户有权限的库 + 已挂载平台库，单店租户检索时自动对齐默认主门店）；<br/>2) 并行执行 `pgvector` HNSW 向量召回与 PG `tsvector` GIN 全文召回，**强制过滤 `activeIndexVersion`、`isEnabled=true` 且在有效期内（未到期且已生效，见 FR-15）**；<br/>3) 执行 RRF 融合排序，对 `STORE_SCOPED` 且匹配当前 `storeId` 的结果施加轻量优先级加权（BR-03），并对结构化 Q&A 高置信命中提供 `highConfidenceQaMatch` 信号（供下游 W2-5 Agent 判断 L0 自主回复）；<br/>4) `enableRerank=true` 时调用 978 `rerank.rerank` 精排并按 `scoreThreshold` 过滤；<br/>5) 子块向上归并至父块去重（按 `maxContextChars` 截断总上下文预算），拼装 `sectionPath` 章节路径、`scope` 作用域标签、原文出处（`documentId` / `title` / `pageNo`）与关联图片资产引用（`attachments`，含受控资产签名访问接口：租户私有图走本租户上下文签发，已挂载 `PLATFORM_SHARED` 平台库图经挂载关系校验后以 `PLATFORM_TENANT_ID` 上下文签发短期链接，绝不放宽 `storage_files` RLS）；<br/>6) 异步写入轻量检索观测日志与命中计数（FR-16） | 返回标准化有序命中列表（含完整父块内容、`highConfidenceQaMatch` 信号、出处 Citation、图片资产引用及 `scope` 标注），并经全局统一算力门禁完成检索积分计量与观测落盘 | FR-08, FR-09, FR-11, FR-15, FR-16, CHG-04, BR-01, BR-03, BR-05, BR-13, BR-14 |
| FR-08 | 商家端具备 `kb.manage` 权限的用户调用召回测试沙箱 API | 同 FR-07 检索参数，额外支持指定调试选项（如返回候选数、是否开关 Rerank） | 复用 FR-07 同一检索管线，在标准返回字段基础上附带调试透视明细：向量原始分、关键词原始分、RRF 融合分、门店加权标记、Rerank 精排分、命中的原始子块片段及对应父块与图片资产引用；**严格按普通检索规则计费扣积分，不设免费次数** | 返回含全链路打分透视与图文溯源的检索测试结果，并产生标准检索计费流水 | FR-07, FR-09, BR-08 |
| FR-09 | 发生文档/图片/纯文本/Q&A 入库、切片正文重算、Re-index 或在线检索/召回测试 | `TenantContext`（含 `planCode` 与企业版并发覆写）、任务规模（页数/字数/Token） | 1) **入库与微调计费**：统一复用 978 `kb.ingest` 与 `settleAggregatedCommit` + `renewHold`；文件与独立图片按解析页数（单张独立图片计 1 页）预冻结并聚合 OCR / VLM（经 CHG-05 `AGGREGATED_SUB_CALL`）/ Moderation / Embedding 子调用一次性结算（杜绝重复扣费）；纯文本、单条 Q&A 与单条切片正文修改按该条字数每 2,000 字折 1 页向上取整（最低 1 页），**批量 Q&A 导入按整批总字数每 2,000 字折 1 页向上取整**，统一走 `kb.ingest` 聚合结算；系统异常失败全额免单释放预冻结，**`REJECTED_UNSAFE` 内容违规驳回因已真实消耗解析与审核算力，按实结算（防恶意刷违规文件白嫖算力）**；<br/>2) **Re-index 计费归属**：平台管理员触发的平台级 Embedding 模型升级重建免扣租户积分（归属平台成本）；仅租户自主发起的重建扣减租户积分；<br/>3) **并发隔离**：所有异步入库与 Re-index 任务严格受 978 `kb_ingest` 套餐并发池约束（`TRIAL=1 / LITE=2 / PRO=5 / ENTERPRISE=10` 及企业版覆写）；<br/>4) **检索计费**：在线检索与商家召回测试沙箱按 978 各自底层模型 Meter（`embedding.embed` + `enableRerank=true` 时的 `rerank.rerank`）独立计量扣分，遵循全局统一算力门禁（CHG-04）；若 Rerank 阶段余额不足，统一按算力门禁抛出 `BILLING_INSUFFICIENT_CREDITS`（不静默降级留后门） | 每一笔算力消耗均生成幂等、可追溯的 995 积分变动流水，零穿仓、零重复扣费 | FR-03, FR-06, FR-07, FR-08, FR-13, CHG-04, CHG-05, BR-08 |
| FR-10 | 商家端任意角色调用知识库读写或检索 API | `TenantContext`（`tenantId` / `storeId` / `role`）与目标知识库/文档 ID | 严格执行分级权限与门店边界：<br/>- `tenant_owner`：可读写本租户 `TENANT_GLOBAL` 与全部 `STORE_SCOPED` 知识库，且**独占平台行业库（`PLATFORM_SHARED`）的挂载/取消挂载权限**；<br/>- `store_manager`：仅可读写**自己管辖门店**的 `STORE_SCOPED` 知识库，对 `TENANT_GLOBAL` 品牌通用库与已挂载 `PLATFORM_SHARED` 平台库**仅只读**（写或挂载变更请求返回 403）；<br/>- `store_operator`：无 `kb.manage` 权限，仅可只读查看可见知识库/文档列表及通过检索接口召回，不可创建/编辑/删除知识库、微调切片或调用召回测试沙箱（管理/调试请求返回 403） | 越权访问一律返回标准 403 `AppError`；单店租户新建知识库默认 `TENANT_GLOBAL`，检索时自动对齐默认主门店 | FR-01, FR-07, BR-04 |
| FR-11 | 平台管理员（具备 `admin.kb.manage`）维护平台官方行业知识库 | 平台知识库元数据（行业标签、名称、版本说明、可见范围）及文档/Q&A 内容 | 经物理隔离的管理端 API `/api/v1/admin/kb/*` 创建、编辑、导入、发布（`PUBLISHED`）或下线（`ARCHIVED`）`PLATFORM_SHARED` 只读知识包；归属统一 `PLATFORM_TENANT_ID`，触发与租户一致的防碎片化入库管线（不扣商家积分）；下线后新租户不可再挂载，已挂载租户停止召回 | 平台官方行业库可供租户安全挂载与只读检索，租户侧绝对不可修改或删除 | FR-01, FR-03, BR-01, BR-04 |
| FR-12 | 平台管理员（具备 `admin.kb.read` / `admin.kb.manage`）查看跨租户知识库运行态或重试异常任务 | 筛选条件（`tenantId`、文档状态如 `FAILED` / `REJECTED_UNSAFE`、时间范围）或重跑指定 `documentId` | 使用 `PlatformTx` 跨租户只读查询各租户知识库数量、文档数、总切片数、存储占用、检索零命中率/P95 延迟聚合指标（基于 FR-16 `kb_search_logs`）与入库异常明细；对 `FAILED` 文档支持人工触发异步重跑（`admin.kb.manage`），并写入 `audit_logs` 审计日志（禁止泄露文档正文全文或敏感原文） | 返回跨租户观测统计与脱敏异常清单；重跑任务进入 BullMQ 队列并留存审计记录 | FR-03, FR-16, BR-04, BR-10 |
| FR-13 | 平台管理员（或受控运维入口）对指定知识库触发 Embedding 模型/维度升级重建 | `kbId`、目标 `embeddingModelKey`（经 978 模型网关校验存在且启用）与目标维度 | 校验当前无进行中的 Re-index 任务 → 分配 `targetIndexVersion = activeIndexVersion + 1` → 通过 981 BullMQ 分批拉取该知识库全部 `READY` 且 `isEnabled=true` 的子块重算新维度向量（走 `kb_ingest` 并发池）→ **全量完成后事务原子切换 `activeIndexVersion`** → 异步清理旧版本向量；若重建失败，保留原 `activeIndexVersion` 继续对外服务并标记任务失败可重试 | 知识库向量索引完成平滑升级，切换前后线上检索零中断、无混合维度污染 | FR-07, FR-09, BR-09 |
| FR-14 | 任意写操作、入库或检索遇到配额护栏或租户异常状态 | 当前租户套餐/冻结状态/积分状态与请求负载 | 1) **遵守“文档不限条数”**：不按套餐限制文档总数或切片总数，文件字节通过 993 `storage_files` 统一归入租户免费素材空间（`2/20/100/500GB`）统计口径（超额按天扣费任务 `storage.overage` 本身不属 976 范围）；<br/>2) **平台防滥用工程护栏**：单文件 ≤ 50MB、独立图片 ≤ 20MB、单文档 ≤ 200 页、单次 Q&A 批量导入 ≤ 500 条、单租户知识库容器软上限 50 个（企业版可通过权益覆写调整）；<br/>3) **全局一致的异常态门禁（零漂移后门，关联 CHG-04）**：与 `@lingshu/billing` `canExecuteActiveAiTasks` 权威准入集合保持一致——当非平台租户处于平台风控冻结（`isFrozen=true`）、不可执行 AI 任务状态（`INACTIVE` / `FROZEN_READONLY` / `ARCHIVED`）或积分余额不足时，**统一拦截全部写操作（新建/重传/微调/Re-index）及全部消耗模型算力的在线检索与召回测试沙箱**（企微客服通道可透传 995 既有 `-50` 点应急透支缓冲，但不为知识库单独开放漂移后门）；**不消耗模型算力的只读查看与导出功能（知识库/文档/切片/Q&A 列表与详情查看、原文件临时下载链接获取及 Q&A JSON/CSV 导出）保持 100% 开放** | 防止恶意超大文件拖垮解析池，并全平台统一执行算力与冻结门禁，不留业务漂移后门 | FR-01, FR-02, FR-05, FR-07, CHG-04, BR-02, BR-12 |
| FR-15 | 用户提交文档/图片/纯文本/Q&A 入库，或检索阶段过滤知识有效性 | 源文件/文本内容计算的 SHA-256 `contentHash`、可选 `duplicatePolicy`、可选 `effectiveFrom` / `expiresAt` | 1) **内容指纹去重**：入库前按原始文件或归一化文本计算 `contentHash`，在同 `tenantId + kbId` 下检查是否存在**未删除且处于有效/处理中状态（`QUEUED / PARSING / MODERATION / EMBEDDING / READY`）**的同指纹文档；默认（`REJECT`）拒绝重复入库并返回既有 `documentId`，若显式指定 `OVERWRITE` 则触发 FR-06 版本覆盖更新；历史 `FAILED` 态文档不阻断重新上传，避免解析失败后锁死重传；<br/>2) **知识有效期治理**：文档与 Q&A 支持可选 `effectiveFrom`（生效时间）与 `expiresAt`（过期时间），支持随时更新有效期；检索 SQL 强制过滤尚未生效（`effectiveFrom > NOW()`）或已过期（`expiresAt <= NOW()`）的知识，到期即自动退出召回 | 杜绝重复文档浪费算力且不误拦失败重传，从底座根除过期活动/过时价目表被 AI 误召回的风险 | FR-02, FR-05, FR-06, FR-07, BR-13 |
| FR-16 | 发生任意知识库检索（Agent 调用或召回测试沙箱），或每日定时清理触发 | 检索上下文（`tenantId`、`storeId`、`kbIds`、`callerSource`、`query` 摘要、`topScore`、`hitCount`、`isZeroHit`、`hitChunkIds`、`latencyMs`、`traceId`） | 1) **轻量检索观测日志（`kb_search_logs`）**：每次检索结束后异步非阻塞落盘一条观测记录（落盘失败不影响主检索返回），同步累加命中文档/切片的 `hitCount` 与 `lastHitAt`（用于后续热知识与僵尸知识分析）；<br/>2) **观测聚合查询**：提供商家端与管理端基础检索统计接口（零命中率、P95 延迟、高频引用知识 Top、高频零命中查询列表）；<br/>3) **30 天自动清理守护任务**：在 981 `job-worker` 注册每日东八区守护任务，自动清理超过 30 天的 `kb_search_logs` 记录，控制存储膨胀 | 底座即具备排障与检索质量观测能力，并为 Wave 3“高频未命中问题一键转 Q&A”与“热/僵尸知识洞察”铺平数据底座 | FR-07, FR-08, FR-12, BR-14 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 扩展平台管理端 RBAC 原子权限包（`packages/shared/src/permissions.ts`） | 无（系统静态契约升级） | 原行为：`platform_admin` 仅有概览/租户/订单/计价/KYB/审计/任务/合规/模型网关权限 → 本次行为：在 `PERMISSION_CODES` 与 `ROLE_PERMISSIONS.platform_admin` 中新增 `admin.kb.read` 与 `admin.kb.manage`，保持商家侧 `kb.manage` 归属 `tenant_owner` 与 `store_manager` 不变 | 管理端知识库路由具备独立细粒度权限守卫 | FR-10, FR-11, FR-12 |
| CHG-02 | 统一全项目 993 对象存储上传模式规范（`FileScenePolicy.uploadMode`）并注册知识库存储场景 | 文件预签名上传、确认上传或服务端流式转存请求 | 原行为：`FileScenePolicy` 未区分客户端直传与服务端内部写入场景，977 存量 `model_runtime/generated_media`（300MB）、`model_runtime/generated_audio`（100MB）亦未禁止前端直调 `presignUpload` → 本次行为：1) 在 `FileScenePolicy` 中统一扩展 `uploadMode?: 'CLIENT_PRESIGN' | 'SERVER_ONLY'`（默认 `CLIENT_PRESIGN` 向后兼容），`FileService.presignUpload` / `confirmUpload` 遇到 `SERVER_ONLY` 场景一律拒绝（防客户端伪造或刷写服务端成品目录）；2) 将 977 存量 `('model_runtime', 'generated_media')`、`('model_runtime', 'generated_audio')` 与 976 新增 `('kb', 'extracted_asset')` 统一标记为 `SERVER_ONLY`；3) 新增注册 `('kb', 'document')`（`CLIENT_PRESIGN`，PDF/DOCX/MD/TXT/CSV/XLSX，上限 50MB，`kb.manage`）与 `('kb', 'image')`（`CLIENT_PRESIGN`，JPG/PNG/WebP，上限 20MB，`kb.manage`）；4) 平台官方库图片资产读取经知识库专用受控签发接口校验租户已挂载后以 `PLATFORM_TENANT_ID` 签发短期下载链接，不放宽 `storage_files` 跨租户 RLS | 建立全仓统一、安全的客户端直传 vs 服务端独占写入规范，同时打通平台行业库图片受控跨租户读取 | FR-02, FR-03, FR-07, FR-11, BR-02, BR-05 |
| CHG-03 | 扩展 978 `ocr.parse` 版面解析返回契约（`OcrPageBlock.extractedImages`）并补齐智谱/Paddle 驱动能力 | PDF/扫描件版面解析请求 | 原行为：`OcrPageBlock` 仅返回 `{ pageNumber, content, tables? }`，`ocr_zhipu_layout` 未传 `start_page_id`/`end_page_id`/`return_crop_images`，`ocr_paddle` 丢弃了响应中的 `markdown.images` → 本次行为：1) 向后兼容扩展 `OcrPageBlock` 增加可选 `extractedImages?: readonly OcrExtractedImage[]`（含图片 URL/Base64 二进制、可选 `caption`/`bbox`）；2) **本版本同步补齐驱动能力**：`ocr_zhipu_layout` 补齐透传 `start_page_id`/`end_page_id` 与 `return_crop_images: true` 并解析 `layout_details` 内嵌图，`ocr_paddle` 补齐解析 `layoutParsingResults[i].markdown.images` 映射为 `extractedImages`，`ocr_cloud_aliyun` 兼容解析内嵌图；3) 对无原生 `pageRange` 参数的引擎（如 `ocr_paddle`），976 长 PDF 入库管线按页码拆分子 PDF Buffer 分批调用；不支持提取子图的驱动返回空并优雅降级保留版面文本 | 打通智谱 GLM-OCR 与 PaddleOCR PP-StructureV3 的 PDF 分页解析与内嵌图提取闭环，且对存量 978 OCR 调用 100% 向后兼容 | FR-03, BR-05 |
| CHG-04 | 强化全平台算力消耗与冻结态统一门禁（`MeteringService` + `TenantAccessGuardPort` + `auth-guard` 漏口修复） | 任意消耗积分/模型算力的 HTTP 请求或异步 Worker 执行 | 原行为：`FROZEN_READONLY` / `isFrozen` 仅在 HTTP `auth-guard` 显式传 `isWriteAction: true` 时拦截，`MeteringService.estimateAndHold` / `meterAndConsume` 仅校验余额未统一拦截不可执行租户态，且 980 合规路由 `POST /compliance/check` 与 `/compliance/rewrite` 漏加 `isWriteAction: true` → 本次行为：1) 为 `MeteringService` 显式注入只读 `TenantAccessGuardPort`（由租户域实现实时状态查询，严格遵循六边形端口边界，严禁跨域直查表），在 **`estimateAndHold` 与 `meterAndConsume`** 入口统一校验非平台租户未风控冻结（`!isFrozen`）且订阅状态满足 `@lingshu/billing` `canExecuteActiveAiTasks`（即 `TRIAL / ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD` 放行，`INACTIVE / FROZEN_READONLY / ARCHIVED` 拦截）；**绝不拦截已在途的 `settleCommit` / `releaseHold`**（避免产生僵尸 Hold）；2) 为 980 `POST /compliance/check`、`/compliance/rewrite` 及 976 全部耗算力检索/沙箱路由补齐 HTTP 前置 `isWriteAction: true` 拦截；不消耗算力的只读查看/原文件下载/Q&A 导出保持开放 | 建立全局唯一算力消耗与冻结硬卡点，兼顾异步 Worker 状态实时性与域隔离，零僵尸 Hold、零业务漂移后门 | FR-07, FR-08, FR-09, FR-14, BR-12 |
| CHG-05 | 向后兼容扩展 979 标准 `chat.invoke`（含 VLM 多模态调用）支持 `SubCallBillingContext` 聚合子调用计费 | 复合业务（如 `kb.ingest` 调用 979 VLM 生成图片语义描述）发起 LLM/VLM 调用 | 原行为：仅 978/977 `modality-pipeline`（OCR/Embedding/Rerank/Moderation/Media/Speech）支持 `billingContext?: SubCallBillingContext`（`AGGREGATED_SUB_CALL`），979 `ChatCommonRequest`（`chat.invoke`）不支持该字段，导致 VLM 描述会在 `kb.ingest` 之外单独再扣一次 LLM 积分且失败无法随父任务免单 → 本次行为：向后兼容扩展 979 `ChatCommonRequest` 与 `runtime-pipeline` 支持可选 `billingContext?: SubCallBillingContext`；传入 `mode: 'AGGREGATE_TO_PARENT'` 时按 `AGGREGATED_SUB_CALL` 记录进价成本与 `parentBizKey`/`parentHoldId` 归因、不单独扣减租户积分，由父业务 `settleAggregatedCommit` 一次性结算 | 消除 `kb.ingest` 中 VLM 调用重复扣费与失败无法免单缺陷，并为后续所有复合业务打包计费提供统一 LLM 子调用聚合能力 | FR-03, FR-09, BR-08 |

---

## 5. UI 视觉与交互

> **纯后端底座先行（省略前端页面与静态原型）**：本 Feature（976）专注交付 `@lingshu/kb` 底座、PG 迁移与 FORCE RLS、981 异步入库管线及双端后端 API，**不引入 `apps/web-*`、`apps/desktop-agent` 或 `packages/ui` 代码改动**。对应商家端与管理端前端工作台、对话流 A2UI 入库卡片等 UI 能力已作为显式待补债务登记至 Wave 3（见第 7 节「不包含」与 [context/_INDEX.md](../context/_INDEX.md)）。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **三层作用域与多租户强制隔离**：所有租户知识库表强制包含 `tenant_id` 与 `FORCE RLS`；平台官方库统一归属 `PLATFORM_TENANT_ID` 且仅 `visibility='PLATFORM_SHARED'` 且 `status='PUBLISHED'` 时允许被已挂载租户只读召回；严禁任何租户写操作越权触碰其他租户或平台库数据。 | FR-01, FR-07, FR-11 |
| BR-02 | **“文档不限条数”承诺与工程护栏**：遵循 [subscription-billing-design.md](../../../docs/subscription-billing-design.md) 商业模式 v2 承诺，不对四档套餐设置文档数/切片数硬卡点；统一执行平台防滥用护栏：单文档文件 ≤ 50MB、单独立图片 ≤ 20MB、单文档解析页数 ≤ 200 页、单次 Q&A 批量导入 ≤ 500 条、单租户知识库容器数默认上限 50（支持企业版权益覆写）。 | FR-02, FR-05, FR-14 |
| BR-03 | **多库合并召回与门店优先规则**：同一检索请求同时覆盖门店专属库、品牌通用库与已挂载平台库时，经 RRF 融合后对匹配当前 `storeId` 的 `STORE_SCOPED` 候选施加轻量加权（默认加权因子可配置，如 `1.15`），再进入 Rerank 精排；返回结果的 Citation 必须显式透出 `scope`，供 Agent 遵循“门店事实优先于品牌通用”。单店租户下自动对齐默认主门店。 | FR-07, FR-10 |
| BR-04 | **角色分级权限矩阵**：`tenant_owner`（`kb.manage`）可读写本租户全部作用域并独占平台行业库挂载/取消挂载权限；`store_manager`（`kb.manage`）仅可读写其管辖 `storeId` 对应的 `STORE_SCOPED` 库，对 `TENANT_GLOBAL` 与 `PLATFORM_SHARED` 只读（不可挂载/卸载平台库）；`store_operator` 仅可只读查看可见库/文档列表与发起检索，不可管理或调用召回测试沙箱；`platform_admin` 凭 `admin.kb.read` / `admin.kb.manage` 管控平台库与跨租户观测，严禁越权代改租户私有知识内容。 | FR-01, FR-10, FR-11, FR-12 |
| BR-05 | **防碎片化切片、零漂移降本路由与多模态桥接约束**：中小型表格（≤ 2,000 字）禁止拆分且按行生成多条带表头子块；超大表格分片必须携带完整表头行；PDF 遵循“保守回退 OCR”按页智能分流（仅确定为纯文本单栏无图页走本地直提，凡扫描/低文本/乱码/含图/疑似表格或多栏页统一走 978 `ocr.parse` 按 `maxPagesPerCall` 分批解析）；文档内嵌图片先过滤极小装饰图（`< 5KB` 或 `< 64×64px`）并按同文档 SHA-256 去重（重复页眉/页脚 Logo 自动跳过），有效图片经 993 `FileService.ingestServerStream`（`SERVER_ONLY`）持久化并绑定 `storage_file_id`，结合上下文调用 979 VLM（走 CHG-05 `AGGREGATED_SUB_CALL`）生成中文语义描述；独立图片默认单次 VLM 兼顾文字抄录与画面描述（仅显式 `HIGH_DENSITY_OCR` 模式追加 `ocr.parse`）；检索结果携带可追溯的图片资产引用（不直接暴露永久公网 URL，租户图走本租户签名、已挂载平台库图经挂载校验后以 `PLATFORM_TENANT_ID` 签发短期私有链接）。 | FR-03, FR-07, CHG-02, CHG-03, CHG-05 |
| BR-06 | **多模态内容安全审核与合规词库解耦**：入库阶段仅调用 978 `moderation.check` 拦涉政/涉黄/暴恐/违法违禁/违规二维码红线，不触发 980 广告法极限词拦截（避免误杀医疗/产品说明书等内部原料）；**审核对象同时覆盖父块/Q&A 文本与全部关联图片（独立图片、文档内嵌图、Q&A 配图）**；任一文本块或图片命中 `block` 或 `review`（默认 Fail-Close）即整篇标记 `REJECTED_UNSAFE` 阻断入库，不写入向量与全文索引。 | FR-04 |
| BR-07 | **文档版本覆盖与切片微调原子性**：文档重传覆盖时，旧版本切片在异步重建期间持续可读，新版本 `READY` 后单事务原子切换生效版本；单条切片正文修改必须重跑安全审核与向量/分词更新，纯启停或标签修改不产生模型费用。 | FR-06 |
| BR-08 | **统一计费与防刷规则**：入库与切片正文重算统一走 978 `kb.ingest` 复合聚合结算（文件/图片按页；纯文本、单条 Q&A 与切片微调按该条字数每 2,000 字折 1 页向上取整最低 1 页；**批量 Q&A 导入按整批总字数每 2,000 字折 1 页向上取整**；VLM 描述经 CHG-05 走 `AGGREGATED_SUB_CALL` 不单独重复扣费；系统异常失败免单，**`REJECTED_UNSAFE` 安全驳回按实结算防白嫖**）；在线检索与**商家端召回测试沙箱**按 978 各自模型 Meter（Query Embedding + Rerank）独立计费扣积分，**不设免费测试次数**，Rerank 阶段余额不足统一按算力门禁拦截；平台官方库入库及**平台管理员发起的全局模型升级 Re-index** 不扣任何租户积分。 | FR-08, FR-09, FR-13, CHG-05 |
| BR-09 | **Embedding 维度一致与平滑 Re-index**：同一知识库同一 `indexVersion` 内所有子块必须严格使用同一 Embedding 模型与向量维度（承接 978 维度红线防跨空间污染）；切换模型/维度必须通过 `indexVersion+1` 后台双版本重建并原子切换，失败自动回退旧版本不中断服务。 | FR-13 |
| BR-10 | **日志脱敏与审计留痕**：所有 API、异步入库与检索日志必须携带 `traceId`、`tenantId`，严禁在日志中打印文档原文全文、切片原文、图片 Base64 或 COS 签名 URL；管理端跨租户重跑与平台库发布/下线操作必须写入 `audit_logs`。 | FR-11, FR-12 |
| BR-11 | **数据建模铁律**：所有新建 PG 表强制逻辑外键（严禁 DDL `FOREIGN KEY` / `REFERENCES`），逻辑外键列必建索引，全部表与业务字段必须带完整中文 `COMMENT`，严禁物理硬删除导致审计与引用悬空（核心实体采用软删除 + 异步清理）。 | FR-01~FR-16 |
| BR-12 | **全局统一的异常态与算力消耗门禁（零业务漂移后门）**：所有消耗积分或模型算力的动作（包括但不限于 LLM 对话、合规改写、知识库入库/微调/Re-index、混合检索与召回测试沙箱）统一经 `MeteringService`（注入 `TenantAccessGuardPort`，在 `estimateAndHold` / `meterAndConsume` 入口校验，绝不阻断已在途 `settleCommit` / `releaseHold`）及 HTTP `isWriteAction: true` 前置守卫校验：非平台租户处于 `isFrozen=true`、不可执行态（`INACTIVE` / `FROZEN_READONLY` / `ARCHIVED`，而 `TRIAL / ACTIVE / PENDING_DOWNGRADE / GRACE_PERIOD` 且未冻结放行）或积分余额不足时一律阻断（返回 `TENANT_FROZEN_READONLY` / `SUBSCRIPTION_NOT_ACTIVE` / `BILLING_INSUFFICIENT_CREDITS`），绝不为单个业务开放漂移后门；**不消耗模型算力的只读查看/原文件下载/Q&A 导出功能保持开放**。 | FR-14, CHG-04 |
| BR-13 | **内容指纹去重与有效期约束**：同一 `tenantId + kbId` 下未删除且处于有效/处理中状态（`QUEUED / PARSING / MODERATION / EMBEDDING / READY`）的文档按 SHA-256 `contentHash` 判重，默认拒绝重复上传并回传既有 `documentId`（显式 `OVERWRITE` 时走版本覆盖），`FAILED` 态文档不阻断重新上传；`expiresAt` 必须晚于 `effectiveFrom`（二者均提供时），检索时以数据库当前时间 `NOW()` 为准自动过滤未生效或已过期条目。 | FR-15 |
| BR-14 | **检索观测日志非阻塞与留存约束**：`kb_search_logs` 写入必须异步/弱依赖执行，严禁因日志写入异常拖慢或阻断主检索链路；`kb_search_logs` 表强制 `tenant_id` 与 `FORCE RLS`，按 30 天滚动窗口由 981 守护任务定时清理；跨租户管理端观测仅返回聚合指标与脱敏统计，不暴露租户敏感原文。 | FR-16, BR-10 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **混合召回延迟**：单租户 ≤ 5 万子块规模下，向量（pgvector HNSW）+ 全文（tsvector GIN）+ RRF 融合检索 P95 ≤ 300ms（不含外部 Rerank/Embedding 网络往返耗时）。 | 本地/预发真实 PG16+ 环境压测或基准测试验证 |
| NFR-02 | **多租户零泄漏**：在 PG 非超管应用角色（`lingshu_app`）+ `FORCE RLS` + 代码级 `tenantId` 必填四重防线下，跨租户查询、向量召回、全文召回、图片资产读取及删除 100% 物理隔离。 | 真机 PG + Redis 跨租户正反例集成测试 |
| NFR-03 | **异步入库幂等与断点恢复**：所有 BullMQ 入库与 Re-index 任务强制携带 `idempotency_key`；Worker 异常重启或超时触发 981 重试/DLQ 与 978 `renewHold` 续期机制，不产生重复切片、不产生永久卡死冻结积分。 | 集成测试验证重复投递与异常失败回滚 |
| NFR-04 | **云托管数据库零插件依赖**：中文分词严格在应用层 `TokenizerPort`（使用 `@node-rs/jieba` 预编译包完成 `cutForSearch`/`cut` 分词）完成并写入 PG 原生 `tsvector`，不依赖 `pg_jieba`/`zhparser` 等非标 PG 扩展，100% 兼容阿里云/腾讯云托管 PG RDS。 | 静态依赖审查 + 真机 PG 集成验证 |
| NFR-05 | **服务无状态与真机测试零残留**：`@lingshu/kb`、`apps/api` 与 `apps/job-worker` 进程内存严禁保存会话或缓存状态；所有真机集成测试执行完毕后必须彻底清理 PG/Redis/COS 测试数据，零残留。 | 代码评审 + 真机集成测试后置断言 |
| NFR-06 | **模型调用零直连逃逸**：所有 OCR、VLM、Embedding、Rerank、Moderation 调用必须 100% 经由 `@lingshu/model-runtime`，满足全仓 L3 防直连门禁。 | `pnpm check:constraints` 静态门禁全通过 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 新建业务无关核心包 `packages/kb`（领域模型、防碎片化解析与 Parent-Child/表格/图文锚定切片引擎、`TokenizerPort` 中文分词、混合检索与 RRF/门店加权/精排编排、`DocumentSourceAdapter` 抽象、`KbSearchPort` 公开端口）。
  - PG16 迁移脚本与 Drizzle Schema（知识库、租户平台库挂载、文档与版本含 `contentHash`/有效期、父块、子块与 `pgvector`/`tsvector` 索引、图片资产关联、Re-index 任务、`kb_search_logs` 轻量检索日志，全量零物理外键 + 中文 `COMMENT` + `FORCE RLS`）。
  - `apps/job-worker` 新增知识库异步入库、Re-index 队列消费者及 `kb_search_logs` 30 天滚动清理守护任务（对接 981 BullMQ、993 COS、978 OCR/VLM/Moderation/Embedding/`kb.ingest` 聚合结算）。
  - `apps/api` 交付物理隔离的商家端（`/api/v1/merchant/kb/*`）与管理端（`/api/v1/admin/kb/*`）完整 REST API（含召回测试沙箱、检索观测统计、原文件下载与 Q&A 导出、平台库图片受控签发、平台行业库管理、跨租户观测与失败重跑、Re-index 触发），同步完成 CHG-01 权限扩展、CHG-02 全仓 `FileScenePolicy.uploadMode`（`SERVER_ONLY`）统一规范与场景注册、CHG-03 978 `OcrPageBlock.extractedImages` 及智谱/Paddle 驱动补齐、CHG-04 `MeteringService` 全局算力/冻结统一门禁加固（经 `TenantAccessGuardPort` 并含 980 合规路由补齐）与 CHG-05 979 `chat.invoke` `SubCallBillingContext` 聚合子调用支持。
  - 允许在 `TECH_DESIGN` 阶段评估引入最小必要的纯 TS/JS 文档解析依赖（用于 DOCX/XLSX 结构化解析与 PDF 页数护栏前置探测，具体选型经方案评审确认）。
  - 真机 PG + Redis 跨租户隔离、防碎片化图文/表格、内容指纹去重与有效期过滤、多模态内容安全阻断、计费结算、全局冻结/余额门禁、检索日志与 Re-index 全链路集成验收。
- **不包含（显式边界与后续阶段归属，已同步登记至 [phase1-sdd-roadmap.md](../../../docs/planning/phase1-sdd-roadmap.md) 与 [context/_INDEX.md](../context/_INDEX.md)）**：
  - **归属 Wave 3 · `007-web-merchant-workspace`（商家端工作台与前端闭环）**：
    1. 商家端知识库工作台（零参数预设上传文档/图片/表格/纯文本、异步解析实时进度、有效期设置、结构化 Q&A 话术管理、切片原位微调与启停、召回测试沙箱含多路打分与原文/原图溯源、单店自动折叠门店层/多店切换）；
    2. 对话流 A2UI 知识入库卡片（拖拽文件/海报/口述卖点 → 展示解析摘要与推荐 Q&A 一键确认入库）；
    3. **业务级知识治理闭环**：消费 976 `kb_search_logs` 的商家端轻量效果洞察（收录总量、近 7 天高频引用知识 Top、高频零命中待补问题**一键转标准 Q&A**）、HITL 对话审批改稿**一键写回知识库**、以及临期/长期 0 命中僵尸知识清理提醒。
  - **归属 Wave 3 · `008-admin-llm-runtime-and-session-replay`（管理端运营控制台）**：
    1. 管理端平台行业知识包运营台；
    2. 跨租户知识库容量、零命中率/延迟观测与入库异常重跑界面。
  - **归属 Wave 4 · `009-business-batch-jobs-and-briefing`（批处理与自进化飞轮）**：
    1. `Session → Skill / 知识库` 高频纠偏与高转化话术自动候选提炼闭环。
  - **归属 Phase 2 / 规模化运营期（远期规划，本次仅预留扩展点）**：
    1. 音视频文件直接入库（复用 977 `speech.transcribe` 按 `timeRangeMs` 时间轴切片）；
    2. 网页 URL 自动抓取入库（复用 `DocumentSourceAdapter`）；
    3. 自动化离线 RAG 黄金评测集（Golden Dataset：Recall@K / MRR / NDCG 回归评测，待积累真实客户 QA 样本后建设）；
    4. 跨文档自动语义冲突检测、原生跨模态“以图搜图”（独立视觉向量空间）及大客户多级文档审批流（按实际企业大客需求评估开启）。
- **依赖**：
  - `993` 通用 COS 直传底座（`storage_files`、`FileScenePolicyRegistry`）— 已完成；
  - `981` BullMQ 异步任务引擎（`apps/job-worker`、`JobQueuePort`）— 已完成；
  - `978` & `979` 全模态 Model Runtime（`ocr.parse`、VLM 对话/视觉、`embedding.embedBatch`、`rerank.rerank`、`moderation.check`、`kb.ingest` 聚合结算与 `kb_ingest` 并发池）— 已完成；
  - `985` / `995` 计量计价与独立积分中心 — 已完成；
  - `996` / `997` 多租户 RLS、门店与 RBAC 鉴权底座 — 已完成。

---

## 8. 研发资源

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `KbScope` | `TENANT_GLOBAL` / `STORE_SCOPED` / `PLATFORM_SHARED` | 品牌通用库 / 门店专属库 / 平台官方只读库 | 商家端默认 `TENANT_GLOBAL`；`STORE_SCOPED` 必填 `storeId`；`PLATFORM_SHARED` 仅管理端可建且归属 `PLATFORM_TENANT_ID` |
| `KbStatus` | `ACTIVE` / `PUBLISHED` / `ARCHIVED` | 启用中 / 已发布（仅平台库）/ 已归档下线 | 租户库默认 `ACTIVE`；平台库新建为 `ACTIVE`（草稿态不可被租户挂载），发布后为 `PUBLISHED` |
| `KbSourceType` | `FILE` / `IMAGE` / `PLAIN_TEXT` / `QA_SET` | 文件文档 / 独立图片 / 纯文本 / 结构化 Q&A | 必填；二期预留 `AUDIO_VIDEO`、`WEB_URL` |
| `KbDocumentStatus` | `QUEUED` / `PARSING` / `MODERATION` / `EMBEDDING` / `READY` / `REJECTED_UNSAFE` / `FAILED` | 排队中 / 解析切片中 / 安全审核中 / 向量化中 / 已就绪 / 安全审核驳回 / 解析失败 | 新建默认 `QUEUED`；仅 `READY` 状态参与混合检索；`FAILED` 支持重跑 |
| `KbChunkType` | `TEXT` / `TABLE` / `IMAGE_DESC` / `QA` | 正文段落 / 原子表格 / 图片语义描述 / 结构化 Q&A | 必填；`TABLE` 与 `QA` 遵循防碎片化原子规则 |
| `KbAssetMediaType` | `IMAGE` | 图片资产（COS 私有引用） | 关联 `storage_file_id`、可选 `pageNo`、`caption`；预留 `AUDIO` / `VIDEO` 与 `timeRangeMs` |
| `KbReindexStatus` | `QUEUED` / `RUNNING` / `COMPLETED` / `FAILED` | 排队中 / 重建中 / 已切换完成 / 失败回滚 | 同一知识库同时仅允许 1 个未终态 Re-index 任务 |
| `FileScene`（993 新增/统一） | `kb/document` / `kb/image` / `kb/extracted_asset`（同步规范 977 `model_runtime/generated_*`） | 知识库文档 / 知识库独立图片 / 文档提取内嵌图 | `FileScenePolicy` 新增 `uploadMode: 'CLIENT_PRESIGN' \| 'SERVER_ONLY'`；`kb/document`（50MB）与 `kb/image`（20MB）为 `CLIENT_PRESIGN`；`kb/extracted_asset` 与 977 `model_runtime/generated_*` 统一标为 `SERVER_ONLY`（禁止前端直调 `presignUpload`/`confirmUpload`） |
| `PermissionCode`（新增） | `admin.kb.read` / `admin.kb.manage` | 平台知识库观测只读 / 平台知识库与运维管理 | 仅分配给 `platform_admin` |
| `KbSearchCallerSource` | `agent_chat` / `wecom_cs` / `content_factory` / `sandbox` / `api` | 总管家对话 / 企微客服 / 内容工厂 / 召回测试沙箱 / 开放接口 | 必填，用于检索日志归因与效果统计 |
| `KbSourceChannel` | `manual_upload` / `a2ui_chat_ingest` / `hitl_writeback` / `zero_hit_convert` | 手动上传录入 / 对话流 A2UI 入库 / HITL 改稿写回 / 零命中转 Q&A | 默认 `manual_upload`，衔接 Wave 3 来源归因 |
| `KbDuplicatePolicy` | `REJECT` / `OVERWRITE` | 拒绝重复（返回已有 ID） / 覆盖更新版本 | 默认 `REJECT` |
| `ErrorCode`（`KB_*` 新增） | `KB_NOT_FOUND` / `KB_DOCUMENT_NOT_FOUND` / `KB_CHUNK_NOT_FOUND` / `KB_QUOTA_EXCEEDED` / `KB_GUARDRAIL_EXCEEDED` / `KB_DUPLICATE_DOCUMENT` / `KB_REINDEX_IN_PROGRESS` / `KB_DOCUMENT_UNSAFE` / `KB_PLATFORM_MOUNT_REQUIRED` | 知识库分域错误码（注册至 `packages/shared/src/errors.ts`） | 遵循总技术架构分域错误码规范，对外返回可读中文提示与可恢复 `action` |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：多源文档入库、Parent-Child 父子切片与防碎片化表格/图文锚定

**关联**：FR-02, FR-03, CHG-02, CHG-03, CHG-05, BR-05

- **Given**：租户已完成 993 COS 直传，分别上传一份含多级标题、中小型价目表与内嵌商品图的 PDF（含超过单次 `maxPagesPerCall` 需分批解析场景）/DOCX、一份超长多行 CSV/XLSX 表格，以及一张独立活动海报图片（PNG）。
- **When**：依次创建知识文档并由 `job-worker` 异步处理完成（文档状态变为 `READY`）；另尝试从前端直接调用 `presignUpload` 指向 `kb/extracted_asset` 与 `model_runtime/generated_media`。
- **Then**：
  1. 长 PDF 按 `maxPagesPerCall` 自动分批调用 978 `ocr.parse`（智谱 `ocr_zhipu_layout` 正确透传 `start_page_id`/`end_page_id` 与 `return_crop_images: true`；`ocr_paddle` 等无原生分页参数引擎按页拆分子 PDF Buffer 分批调用，不重复解析全量页），生成父块与子块映射并携带 `sectionPath` 章节面包屑路径；
  2. 中小型表格作为单个原子父块完整保留未拆分；超大表格的每个分片头部均自动包含完整表头行；
  3. 文档内嵌图片（PDF 经 CHG-03 智谱 `layout_details` / Paddle `markdown.images` 映射至 `OcrPageBlock.extractedImages`、DOCX 解包）通过 `FileService.ingestServerStream` 转存至 993 COS（`kb/extracted_asset`），且前端直调 `SERVER_ONLY` 场景（`kb/extracted_asset`、`model_runtime/generated_media`）的 `presignUpload` 均被统一拒绝；VLM 描述经 CHG-05 `AGGREGATED_SUB_CALL` 生成中文语义描述写入对应父/子块；不支持子图提取的 OCR 引擎优雅降级保留版面文本不报错；独立海报图片已通过 OCR + VLM 生成结构化描述并绑定原图 `storage_file_id`；
  4. 检索命中上述内容时，返回完整父块文本与关联图片资产引用（Citation `attachments`）。
- **验证方式**：自动化单测（切分器/表格表头注入/图文锚定/智谱与 Paddle 驱动解析/PDF 分批拆页）+ 真机 PG + Redis + Mock/真实 978/979 Runtime 端到端集成测试。

### AC-02：结构化 Q&A 原子单元入库与批量导入护栏

**关联**：FR-05, FR-14, BR-02

- **Given**：具备 `kb.manage` 权限的商家向知识库提交单条带配图的 Q&A（含 2 条相似问）以及批量 Q&A 导入请求。
- **When**：单条创建、合法批量导入（≤ 500 条）与超限批量导入（501 条）分别执行。
- **Then**：
  1. 单条与合法批量导入成功，每条 Q&A 作为不可拆分原子单元入库，使用相似问检索时命中并完整返回标准答案与配图引用；
  2. 单次超过 500 条的批量导入在 API 层被直接拦截并返回明确护栏错误码。
- **验证方式**：真机集成测试。

### AC-03：多模态入库内容安全审核（978 Moderation 文本+图片）阻断与合规词库解耦

**关联**：FR-04, BR-06

- **Given**：978 `moderation.check` 对含违法违禁文本、涉黄/暴恐独立海报图片或 Q&A 违规配图返回 `block`（或 `review`），对含普通广告法极限词（如“全网第一效果”）的内部产品说明返回 `pass`。
- **When**：分别上传违法违禁文本文档、违规海报图片（无违规文字）、带违规配图的 Q&A 以及含营销专业术语的内部说明书文档。
- **Then**：
  1. 违法违禁文档、违规海报图片与违规配图 Q&A 均整篇/整条置为 `REJECTED_UNSAFE`，记录脱敏命中原因，数据库中不写入任何可检索的向量或全文切片，检索返回 0 命中；
  2. 含普通营销专业术语的内部说明书正常通过安全审核并变为 `READY`（不被 980 广告法词库在入库期误杀）。
- **验证方式**：真机集成测试。

### AC-04：混合检索（pgvector + 中文分词 tsvector + RRF + Rerank）与门店优先加权

**关联**：FR-07, BR-03, NFR-01, NFR-04

- **Given**：多店租户同时拥有品牌通用库（`TENANT_GLOBAL`，记载“通用营业时间 09:00-21:00”）与门店 A 专属库（`STORE_SCOPED`，记载“门店 A 周末营业时间 10:00-22:00”），并挂载了一份平台行业只读库（`PLATFORM_SHARED`）。
- **When**：分别以中文语义问句与精确型号/专有名词（如“型号 X200Pro 营业时间”）发起带 `storeId=门店A` 的混合检索。
- **Then**：
  1. 向量路与基于 `@node-rs/jieba`（`cutForSearch`）的中文分词全文路均能有效召回（精确型号、中文复合词子词与中文语义均不漏召回）；
  2. RRF 融合对门店 A 专属库施加轻量加权后经 Rerank 精排，门店 A 专属结果排序优于品牌通用库，且 Citation 准确标注 `scope` 字段；
  3. 同一父块下的多个命中子块在返回结果中自动去重合并，传入 `maxContextChars` 时总返回上下文长度严格不超预算；命中高置信结构化 Q&A 时正确透出 `highConfidenceQaMatch` 信号。
- **验证方式**：真机 PG16（pgvector + GIN tsvector）集成测试。

### AC-05：商家端召回测试沙箱全链路透视与统一计费

**关联**：FR-08, FR-09, BR-08

- **Given**：租户拥有可用积分余额与已就绪知识库。
- **When**：`tenant_owner` 调用商家端召回测试沙箱 API 发起一次测试检索。
- **Then**：
  1. 响应除标准父块与图片引用外，完整返回向量原始分、关键词原始分、RRF 分、门店加权标记、Rerank 分及命中子块信息；
  2. 995 积分账本产生对应的普通检索扣费流水（无免费次数豁免）。
- **验证方式**：真机 PG + Redis 集成测试校验响应结构与 995 账本扣减。

### AC-06：文档版本覆盖更新零停机与切片原位微调

**关联**：FR-06, BR-07

- **Given**：某文档处于 `READY`（`version=1`），含多条父/子切片。
- **When**：1) 对单条切片执行停用（`isEnabled=false`）或修改标签；2) 对另一条切片修改正文；3) 上传新文件覆盖整篇文档（`version=2`）。
- **Then**：
  1. 停用切片立即在检索中不可见且不触发模型调用与扣费；
  2. 修改正文仅重跑该单条切片的安全审核与向量/分词更新并产生轻量计量，修改后的内容可被准确召回；
  3. 文档覆盖异步构建期间，旧版 `version=1` 仍可正常召回；新版 `version=2` `READY` 后原子切换，检索仅返回新版内容。
- **验证方式**：真机集成测试。

### AC-07：全链路计费聚合结算（`kb.ingest` 含 VLM）、失败免单与 `kb_ingest` 并发隔离

**关联**：FR-09, CHG-05, BR-08, NFR-03

- **Given**：租户配置 `kb.ingest` 计量规则（3 点/页，失败免单）与可用积分。
- **When**：1) 正常完成一份 3 页含内嵌图 PDF（触发 OCR + 979 VLM + Moderation + Embedding）、一段 2,500 字纯文本与一批 10 条共 3,200 字的批量 Q&A 入库；2) 模拟 OCR/VLM/Embedding 底层系统异常导致入库失败；3) 上传违规文档触发 `REJECTED_UNSAFE`；4) 重复投递同一 `idempotency_key` 的入库任务。
- **Then**：
  1. 3 页含图 PDF（按 3 页预冻结，VLM 经 CHG-05 走 `AGGREGATED_SUB_CALL` 不单独二次扣费）、2,500 字纯文本（折算 2 页预冻结）与 3,200 字批量 Q&A（按批次总字数折算 2 页预冻结）均在终态严格按全部子调用实算积分与采购成本之和通过 `settleAggregatedCommit` 单笔多退少补结算并生成幂等流水；
  2. 系统异常失败文档置为 `FAILED`，预冻结积分 100% 释放退回（净扣 0 点，含已调用的 VLM 子调用不产生额外扣费）；`REJECTED_UNSAFE` 违规文档因已消耗解析/审核算力按实结算（不免单）；
  3. 重复投递不产生重复切片、不二次扣费；并发执行严格遵循 978 `kb_ingest` 套餐分档并发上限。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-08：角色权限矩阵与单/多门店隔离

**关联**：FR-10, FR-11, BR-04

- **Given**：多店租户下存在 `tenant_owner`、管辖门店 A 的 `store_manager` 与 `store_operator`，另存在平台管理员 `platform_admin`。
- **When**：分别尝试：1) `store_manager` 写门店 A 库、写门店 B 库、写品牌通用库、挂载/卸载平台行业库；2) `store_operator` 查看可见知识库/文档列表、调用检索 API、调用创建知识库/召回测试 API；3) `platform_admin` 管理平台行业库及观测租户指标。
- **Then**：
  1. `store_manager` 仅写门店 A 库成功，写门店 B 库、写品牌通用库与挂载/卸载平台库均返回 403；
  2. `store_operator` 只读查看列表与检索成功，任何管理或测试沙箱写/调试请求返回 403；
  3. `platform_admin` 凭 `admin.kb.read` / `admin.kb.manage` 正常发布平台库、观测跨租户统计与重跑失败任务（并落 `audit_logs`），且无法调用商家端写接口篡改租户内容。
- **验证方式**：API 鉴权与权限集成测试。

### AC-09：Embedding 模型/维度升级平滑重建索引（Re-index）

**关联**：FR-13, BR-09

- **Given**：知识库当前绑定模型 A（`activeIndexVersion=1`）且存在已就绪切片。
- **When**：触发 Re-index 切换至模型 B（如维度不同），在后台重建进行中并发发起检索；重建完成后再次检索；另构造一次重建中途失败用例。
- **Then**：
  1. 重建进行中，线上检索持续命中 `activeIndexVersion=1` 零报错；
  2. 重建完成后 `activeIndexVersion` 原子切换为 `2`，检索使用模型 B 向量空间正常召回，无维度不匹配错误；平台管理员触发的平台级模型升级 Re-index 不扣减租户积分；
  3. 重建中途失败时任务标记 `FAILED`，`activeIndexVersion` 保持 `1` 不受影响。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-10：全局统一异常态/算力门禁与工程护栏校验

**关联**：FR-01, FR-05, FR-14, CHG-04, BR-02, BR-12

- **Given**：租户已存在 `READY` 状态知识库（含原文件与 Q&A）；随后分别构造租户处于 `PENDING_DOWNGRADE`（正常履约期）、`INACTIVE`、`FROZEN_READONLY`、平台风控冻结（`isFrozen=true`）与积分清零（余额不足）五种场景，以及一条已在途的 `HELD` 预冻结单；另测试超 50MB 文件 / 超 50 个知识库软上限。
- **When**：分别发起新建文档入库、混合检索/召回测试沙箱、980 合规检查/改写、在途 `settleCommit`/`releaseHold` 以及知识库/文档/切片列表详情查看、原文件临时下载与 Q&A JSON/CSV 导出请求。
- **Then**：
  1. `PENDING_DOWNGRADE`（且未风控冻结）正常放行写操作与检索；`INACTIVE`、`FROZEN_READONLY`、`isFrozen=true` 或余额不足时，新建文档/正文微调/Re-index 及所有消耗模型算力的混合检索/召回测试沙箱（及 980 合规检查/改写）均被 `MeteringService`（经 `TenantAccessGuardPort`）与 HTTP 前置守卫拦截并返回 `SUBSCRIPTION_NOT_ACTIVE` / `TENANT_FROZEN_READONLY` / `BILLING_INSUFFICIENT_CREDITS`（不留业务漂移后门）；
  2. 已在途的 `settleCommit` / `releaseHold` 在租户变为冻结态时仍可正常完成结算/释放，不产生僵尸 Hold；
  3. **不消耗模型算力的知识库/文档/切片列表、详情查看、原文件临时下载链接获取与 Q&A JSON/CSV 导出请求在 `FROZEN_READONLY` 与余额不足时保持 100% 正常可用**；
  4. 超出工程护栏（文件 > 50MB、独立图片 > 20MB、页数 > 200 页、知识库数超上限且无企业版覆写）被准确拦截。
- **验证方式**：真机集成测试（含 HTTP 路由与 `MeteringService` 底层双层拦截验证）。

### AC-11：跨租户真库四重隔离与平台库图片受控签发验证（PG + FORCE RLS + 向量/全文双路）

**关联**：FR-07, FR-11, BR-01, BR-05, NFR-02, NFR-05

- **Given**：在真实本地 PG16（使用非超管应用账号 `lingshu_app`）与 Redis 中，租户 A 与租户 B 分别写入含相同高区分度关键词与向量的私有文档和图片资产；平台官方库（`PLATFORM_SHARED`，含内嵌图/Q&A 配图）已发布，租户 A 挂载了该平台官方库，租户 B 未挂载。
- **When**：分别以租户 A、租户 B 身份执行混合检索、文档详情查询、切片修改、私有图片资产读取、平台库图片受控签名读取及删除操作。
- **Then**：
  1. 租户 B 在向量召回与全文召回中均 0 命中租户 A 私有数据，且无法召回未挂载的平台库；
  2. 租户 B 携带租户 A 的 `kbId`/`documentId`/`chunkId`/`storageFileId` 发起任何读写均被拒（404/403）；
  3. **平台库图片受控签发**：已挂载平台库的租户 A 通过知识库受控资产签名接口可正常获取该平台库图片的短期下载链接；未挂载平台库的租户 B 尝试读取该平台库图片资产被拒（403/404），且 `storage_files` 表仍严格保持 `FORCE RLS` 不放宽；
  4. 测试结束后 `afterAll` 彻底清理全部测试租户、文档、切片、Redis Key 与日志，真库零测试残留。
- **验证方式**：真机 PG + Redis 跨租户隔离专项集成测试。

### AC-12：静态约束、无直连逃逸与类型构建门禁

**关联**：BR-11, NFR-04, NFR-06

- **Given**：代码与数据库迁移脚本全部完成。
- **When**：执行全仓类型检查、单测、`pnpm check:constraints` 与迁移脚本审查。
- **Then**：
  1. 零物理外键（无 `FOREIGN KEY` / `REFERENCES`），全表与业务字段具中文 `COMMENT` 与 `FORCE RLS`；
  2. 零直接调用外部模型 SDK（全部经 `@lingshu/model-runtime`）；
  3. 全仓类型检查、构建、单测与所有约束门禁 100% 通过。
- **验证方式**：自动化 CI / 本地命令行检查。

### AC-13：内容指纹去重（`contentHash`）与知识有效期自动过滤

**关联**：FR-15, BR-13

- **Given**：租户知识库已存在一份 `READY` 状态活动文档 A（含 `contentHash`），另准备一份已过期的活动文档 B（`expiresAt < NOW()`）和一份未到期的 Q&A C（`effectiveFrom > NOW()`）。
- **When**：1) 使用默认策略重复上传相同文件 A；2) 显式指定 `duplicatePolicy=OVERWRITE` 重新上传 A；3) 发起混合检索查询 B 与 C 的核心关键词。
- **Then**：
  1. 默认重复上传被拦截并返回既有 `documentId`，不重复扣减 `kb.ingest` 积分；
  2. 指定 `OVERWRITE` 时正确触发版本覆盖流程；
  3. 已过期文档 B 与未生效 Q&A C 在向量召回与全文召回中均 0 命中；将 B 的 `expiresAt` 延后至未来后立即恢复可召回。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-14：轻量检索观测日志（`kb_search_logs`）、命中计数与 30 天清理任务

**关联**：FR-16, BR-14

- **Given**：租户执行 2 次检索（1 次命中文档切片，1 次无相关结果触发 `isZeroHit=true`），数据库中预置一条 31 天前的历史检索日志与一条当天日志。
- **When**：检索完成并查询观测统计接口，随后触发 981 知识库检索日志清理守护任务。
- **Then**：
  1. `kb_search_logs` 准确记录 2 条日志（含 `callerSource`、`latencyMs`、`isZeroHit`、`hitChunkIds`、`traceId`），对应文档/切片 `hitCount` 递增；
  2. 观测统计接口准确返回零命中率（50%）与高频命中文档；
  3. 30 天清理守护任务精准删除 31 天前记录并保留当天记录，且受 `FORCE RLS` 隔离（跨租户查询 0 泄漏）。
- **验证方式**：真机 PG + Redis 集成测试。

---

## 待确认事项

无（所有核心产品与规则边界已于 2026-12-08 需求讨论中全部确认）。

---

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-08 | 初版定稿：确立三层作用域与门店轻量加权、商业模式 v2“文档不限条数”+工程护栏、4 层防碎片化机制与统一语义桥接多模态（文档内嵌图文+独立图片入库）、978 Moderation 入库审核边界、全链路计费（含沙箱按普通检索计费）、Embedding 平滑 Re-index 及纯后端底座先行范围 | 全文（FR-01~FR-14, CHG-01~CHG-02, BR-01~BR-12, NFR-01~NFR-06, AC-01~AC-12） |
| 2026-12-08 | 增量补充底座级治理与观测能力：新增内容指纹去重（`contentHash`）、知识有效期（`effectiveFrom`/`expiresAt`）自动过滤及轻量检索观测日志（`kb_search_logs` + 命中计数 + 981 30 天清理任务）；明确将剩余业务治理/观测与远期评测能力按 Wave 3 / Wave 4 / Phase 2+ 归属落盘 | FR-02/05/07/12/15/16, BR-13/14, 第 7 节, 第 8 节, AC-13/14 |
| 2026-12-08 | PRD 架构审查闭环修订：1) 确立全局统一算力与冻结门禁（CHG-04，在 `MeteringService` 下沉 `isFrozen`/`FROZEN_READONLY` 硬卡点并补齐 980 合规路由，零业务漂移后门；仅保留不耗算力的列表/详情/导出只读查看）；2) 978 `moderation.check` 补全图片多模态审核（独立图/内嵌图/Q&A 配图）与 `review` Fail-Close 策略；3) 新增 CHG-03 向后兼容扩展 978 `OcrPageBlock.extractedImages` 及长 PDF 分批解析；4) 明确 `REJECTED_UNSAFE` 按实结算、平台 Re-index 免扣租户积分、平台库挂载仅限 `tenant_owner` 与 `KbSearchPort` L0 信号/上下文预算 | US-08, FR-03/04/07/09/10/14, CHG-02/03/04, BR-04/05/06/08/12, 第 7 节, AC-03/10 |
| 2026-12-08 | 代码级契约深度复审修订：1) 新增 CHG-05 扩展 979 `chat.invoke` 支持 `SubCallBillingContext`（`AGGREGATED_SUB_CALL`），彻底解决 VLM 图文描述重复扣费与失败无法免单问题；2) CHG-02 统一全仓 `FileScenePolicy.uploadMode`（`CLIENT_PRESIGN` / `SERVER_ONLY`）规范，将 976 `kb/extracted_asset` 与 977 `model_runtime/generated_*` 统一收口为 `SERVER_ONLY`，并补齐平台官方库图片资产受控跨租户签名读取；3) CHG-03 补齐智谱 `ocr_zhipu_layout`（`start_page_id`/`end_page_id`/`return_crop_images`）与 `ocr_paddle`（`markdown.images`）原生内嵌图与分页能力；4) CHG-04 明确 `MeteringService` 经 `TenantAccessGuardPort` 守住域边界、放行含 `PENDING_DOWNGRADE` 且不阻断在途 `settleCommit`/`releaseHold`；5) 明确批量 Q&A 按批次总字数折页、检索 Rerank 余额不足行为、只读导出收口（原文件下载 + Q&A JSON/CSV 导出）、`KbSourceChannel` 与 `KB_*` 错误码登记 | FR-01/02/03/05/07/09/10/14, CHG-02~05, BR-05/08/11/12, 第 7/8 节, AC-01/07/10/11 |
