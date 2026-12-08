# 企业级知识库底座与多租户混合检索（`@lingshu/kb`）技术方案

> Feature：`976-knowledge-base-foundation` | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-08 定稿） | Profile：`standard` | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@15e31f2` | 状态：评审修订完成

[返回需求简报](../BRIEF.md) | [查看供评审代码附录（CODE_DESIGN.md）](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案唯一有效需求来源为 [spec/PRD.md](../spec/PRD.md)，完整覆盖：
- **功能需求**：`FR-01` ~ `FR-16`（三层作用域知识库管理、多源入库、4 层防碎片化解析切片与多模态图文桥接、多模态内容安全审核、结构化 Q&A、零停机覆盖与单条微调、混合检索与门店优先加权、召回测试沙箱、全链路计费与并发隔离、分级权限矩阵、平台行业库管理、跨租户运维观测与重跑、Embedding 平滑 Re-index、工程护栏与异常态门禁、内容指纹去重与有效期治理、轻量检索观测与 30 天清理）。
- **底座变更需求**：`CHG-01`（`admin.kb.read/manage` 权限）、`CHG-02`（`FileScenePolicy.uploadMode` 全仓 `SERVER_ONLY` 规范与场景注册）、`CHG-03`（978 `OcrPageBlock.extractedImages` 与智谱/Paddle 驱动补齐）、`CHG-04`（`MeteringService` 经 `TenantAccessGuardPort` 全局算力/冻结硬卡点 + 980 合规路由补齐）、`CHG-05`（979 `chat.invoke` `SubCallBillingContext` 聚合子调用支持）。
- **业务与非功能约束**：`BR-01` ~ `BR-14`、`NFR-01` ~ `NFR-06`。
- **验收标准**：`AC-01` ~ `AC-14`（所有真机验证基于真实本地 PG16 + Redis + 非超管 `lingshu_app` 角色执行，测试结束零残留）。
- **不做范围**：不修改 `apps/web-*`、`apps/desktop-agent` 与 `packages/ui`（前端工作台、A2UI 入库卡片、零命中一键转 Q&A 与管理端观测台已登记至 Wave 3）；不做音视频转写入库、网页 URL 抓取、离线 Golden Eval 评测集与以图搜图（仅保留 `DocumentSourceAdapter` 与 `KbAssetMediaType` 扩展位）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **彻底业务无关、单向依赖**：新建 `packages/kb`（`@lingshu/kb`）作为平台级内核包，仅依赖 `@lingshu/shared`、`@lingshu/db`、`@lingshu/model-runtime` 与窄 Port 接口（`FileService`/`FileQueryPort`、`MeteringService`、`JobQueuePort`），严禁反向依赖上层业务域（企微客服/内容工厂/GEO），通过 `scope / bizScope / metadata / sourceChannel` 支撑全部上层场景。
2. **复用现有底座、零造轮子**：
   - 对象存储复用 993 `FileService`（`presignUpload` / `confirmUpload` / `ingestServerStream` / `getDownloadUrl`）与 `FileScenePolicyRegistry`；
   - 异步调度复用 981 `BullMQ`（`async_workload` 与 `system_maintenance` 队列、`JobQueuePort`、`MAINTENANCE_JOB_DEFINITIONS`）；
   - 模型执行与并发计费复用 978/979 `@lingshu/model-runtime`（`ocr.parse`、`chat.invoke` VLM、`moderation.check`、`embedding.embedBatch`、`rerank.rerank`、`kb.ingest` 聚合结算与 `kb_ingest` 套餐并发池）；
   - 多租户隔离严格沿用 `packages/db` 四重防线（`TenantTx`/`PlatformTx`、`createTenantScope`、`tenant-guard.ts` 运行时 SQL 熔断、PG `FORCE RLS` + L3 静态门禁 `pnpm check:constraints`）。
3. **无状态、云托管 RDS 零插件依赖**：全链路无进程内状态；中文分词通过 `TokenizerPort` 在应用层以成熟开源 `@node-rs/jieba`（Rust N-API 预编译包，零 `node-gyp` 编译；索引端 `cutForSearch` 多粒度切分 + 查询端 `cut` + 英文/数字型号保留）生成 PG 原生 `tsvector`，零非标 PG 扩展依赖。
4. **最小必要外部依赖（已获确认）**：仅在 `packages/kb` 局部引入 5 个成熟依赖——`@node-rs/jieba`（中文搜索引擎级分词与自定义词典扩展）及 4 个纯 JS/TS 零原生二进制文档解析库（`pdf-lib`、`pdfjs-dist`、`mammoth`、`exceljs`），支撑零漂移的 PDF 按页智能分流与结构化解析。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph API["apps/api (Fastify v5 · 物理双域入口)"]
        MRoute["/api/v1/merchant/kb/*<br/>(MerchantAuthGuard + RBAC + isWriteAction)"]
        ARoute["/api/v1/admin/kb/*<br/>(AdminAuthGuard + admin.kb.read/manage)"]
    end

    subgraph Worker["apps/job-worker (981 BullMQ)"]
        IngestH["kb.ingest-document<br/>(async_workload)"]
        ReindexH["kb.reindex<br/>(async_workload)"]
        SweepH["kb.search-log-purge<br/>(system_maintenance · 每日 03:30)"]
    end

    subgraph KB["packages/kb (@lingshu/kb · 业务无关内核)"]
        KBMgmt["KbManagementService<br/>(知识库/挂载/权限/护栏/去重)"]
        KBIngest["KbIngestPipeline<br/>(DocumentSourceAdapter + 4层防碎片化切片<br/>+ 图文锚定 + 多模态审核 + kb.ingest结算)"]
        KBSearch["KbSearchService (KbSearchPort)<br/>(双路混合召回 + RRF + 门店加权<br/>+ Rerank + 父块归并 + 观测日志)"]
        KBReindex["KbReindexService<br/>(双版本向量重建 + 原子切换)"]
        KBToken["TokenizerPort<br/>(@node-rs/jieba cutForSearch)"]
    end

    subgraph Infra["既有底座 (本次含 CHG-01 ~ CHG-05 增强)"]
        MR["packages/model-runtime<br/>(CHG-03 OCR子图/分页 · CHG-05 VLM聚合计费)"]
        Core["packages/core-domains<br/>(CHG-02 FileScenePolicy.uploadMode<br/>CHG-04 MeteringService 全局冻结门禁)"]
        DB["packages/db (PG16)<br/>(pgvector HNSW + tsvector GIN + FORCE RLS)"]
        Redis["packages/redis<br/>(BullMQ + 分布式锁 + kb_ingest并发池)"]
    end

    MRoute --> KBMgmt & KBSearch
    ARoute --> KBMgmt & KBReindex
    KBMgmt -->|"投递幂等任务"| Redis
    KBReindex -->|"投递重建任务"| Redis
    IngestH --> KBIngest
    ReindexH --> KBReindex
    SweepH --> DB
    KBIngest --> MR & Core & DB & KBToken
    KBSearch --> MR & Core & DB & KBToken
    KBReindex --> MR & DB
    KBMgmt --> Core & DB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：向量表独立拆分（`kb_chunk_vectors`）+ 维度局部表达式 HNSW 索引** | 将向量列从 `kb_child_chunks` 拆出为 `kb_chunk_vectors(child_chunk_id, index_version, embedding_dimensions, embedding vector)`，按主流维度（`1024` / `1536`）建 partial expression HNSW 索引。Re-index 仅重建向量行，不复制父/子块文本、`tsvector` GIN 与 `hit_count`，稳定 `child_chunk_id` 引用且支持任意维度升级平滑切换。 | 代价：向量召回需 1 次按主键 `JOIN kb_child_chunks`。备选：向量直接放 `kb_child_chunks` 并在 Re-index 时整表复制子块——会翻倍膨胀文本与 GIN 索引并破坏 `hit_chunk_ids` / 资产引用，故弃用。 | 已收敛（待评审确认） | [2.1.1](#211-数据结构设计)、[CODE_DESIGN §1](./CODE_DESIGN.md#1-数据库-schema-与-pg-迁移关键设计) |
| **D2：平台共享库（`PLATFORM_SHARED`）双事务并行检索，零放宽 `FORCE RLS`** | 租户检索/读平台库资产时，先在 `withTenantTransaction(db, tenantId)` 校验 `kb_tenant_mounts` 活跃挂载关系，再对已挂载的平台库并行发起 `withTenantTransaction(db, PLATFORM_TENANT_ID)` 只读查询，最终在应用层 RRF 融合。与 `tenant-guard.ts` 严格租户表模型 100% 兼容，`storage_files` 与 KB 全表 `FORCE RLS` 零放宽。 | 代价：挂载了平台库的检索会多开 1 次只读事务（与租户事务 `Promise.all` 并行，延迟几乎无增量）。备选：把 KB 表改为 `mixedTenantTables` 并在 RLS 策略内写跨表 `EXISTS (SELECT 1 FROM kb_tenant_mounts ...)`——会劣化 PG 索引计划且突破 `tenant-guard.ts` 强租户模型，故弃用。 | 已收敛（待评审确认） | [2.3.3](#233-混合检索与观测日志kbsearchservice)、[CODE_DESIGN §3](./CODE_DESIGN.md#3-混合检索与-rrf--门店加权--预算截断) |
| **D3：外部依赖最小选型（`@node-rs/jieba` + `pdf-lib` + `pdfjs-dist` + `mammoth` + `exceljs`）** | 仅在 `packages/kb` 引入 5 个成熟开源库：`@node-rs/jieba`（Rust N-API 预编译包，零 `node-gyp`；索引端 `cutForSearch` 多粒度切分、查询端 `cut`、原生支持行业自定义词典）、`pdf-lib`（PDF 页数探测 + 为 `ocr_paddle` 拆分子 PDF Buffer）、`pdfjs-dist`（Mozilla 官方纯 JS legacy Node 构建，用于 PDF 按页探测文本层/图像算子/坐标分布，实现纯文本页免费直提与扫描/表格/图文页保守回退 OCR）、`mammoth`（DOCX 标题/段落/表格 HTML 提取 + `convertImage` 内嵌图解包）、`exceljs`（XLSX 多工作表读取；CSV 用 40 行纯 TS RFC-4180 解析器）。 | 代价：新增 5 个 npm 依赖（均限定在 `packages/kb`；`@node-rs/jieba` 词典只读常驻约 25-35MB；`pdfjs-dist` 需显式调用 `doc.destroy()` 释放每篇 PDF 解析内存）。备选：所有 PDF 无脑全量调商业 OCR（纯文字 PDF 浪费 100% OCR 成本且耗时高）、`Intl.Segmenter`（无 `cutForSearch` 与行业词典）、`nodejieba`（`node-gyp` 脆弱）、`xlsx`（社区版停更且有 CVE），故弃用。 | **已确认**（2026-12-08 评审与降本优化拍板） | [2.3.1](#231-多源入库与防碎片化引擎kbingestpipeline)、[2.3.2](#232-中文分词与全文索引tokenizerport) |
| **D4：`MeteringService` 全局冻结/算力门禁通过 `TenantAccessGuardPort` 解耦（CHG-04）** | 在 `catalog-pricing` 定义只读 `TenantAccessGuardPort`，在 `estimateAndHold` 与 `meterAndConsume` 入口实时核验 `!isFrozen && canExecuteActiveAiTasks(status)`，不拦截 `settleCommit`/`settleAggregatedCommit`/`releaseHold`/`renewHold`。既封堵 HTTP 与异步 Worker 全部漏口，又保持域间零直查表、零僵尸 Hold。 | 代价：每次 `estimateAndHold`/`meterAndConsume` 增加 1 次按主键 `tenants` 查询（主键点查 < 1ms，可后续视 QPS 决定是否引入短 TTL Redis 缓存）。备选：信任 JWT/Session 快照——无法覆盖异步 Worker 及风控冻结后的瞬时失效，故弃用。 | 已收敛（待评审确认） | [2.3.5](#235-底座变更增强chg-01--chg-05)、[CODE_DESIGN §5](./CODE_DESIGN.md#5-chg-04-meteringservice-全局算力冻结门禁) |
| **D5：VLM 图文描述统一走 979 `chat.invoke` 聚合子调用（CHG-05）** | 向后兼容扩展 `ChatCommonRequest` 支持 `billingContext?: SubCallBillingContext`，在 `executeSyncWithGovernance` 中复用与 `modality-pipeline.ts` 完全一致的 `AGGREGATED_SUB_CALL` 分支（跳过独立 Hold/Commit，计算成本并由父 `kb.ingest` 一次性 `settleAggregatedCommit`）。 | 代价：`runtime-pipeline.ts` 需新增聚合分支单测与集成测试。备选：为 VLM 单独新建 `vlm` 模态通道——破坏 979 `chat` 统一多模态原语，故弃用。 | 已收敛（待评审确认） | [2.3.5](#235-底座变更增强chg-01--chg-05)、[CODE_DESIGN §6](./CODE_DESIGN.md#6-chg-05-chat-聚合子调用与-chg-03-ocr-驱动增强) |
| **D6：Re-index 期间并发写入完整性保障** | Re-index 期间允许租户继续读旧版 `activeIndexVersion=N`；为避免长时间 Re-index 锁死日常上传，文档入库/切片微调照常写入 `activeIndexVersion=N`，同时 Re-index Worker 在切换前循环补扫（catch-up pass）所有缺失 `targetIndexVersion` 的活跃子块，直到差集为空后在事务内 `FOR UPDATE` 锁住 `knowledge_bases` 校验无遗漏并原子翻切 `active_index_version = N+1`。 | 代价：Re-index 收尾多 1 次轻量子块差集扫描；若单次增量期间恰好有新入库，最多重试 2 轮差集补扫（超出后仍可安全继续下一轮）。备选：Re-index 期间全库写锁——大库重建期间阻塞商家上传体验差，故弃用。 | 已收敛（待评审确认） | [2.3.4](#234-平滑-re-index-重建服务kbreindexservice) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 PG16 迁移脚本 `packages/db/migrations/0016_knowledge_base_foundation.sql` 与对应 Drizzle Schema `packages/db/src/schema/kb.ts`（**零物理外键、全表与字段中文 `COMMENT`、全表 `ENABLE/FORCE ROW LEVEL SECURITY`、全逻辑外键显式建索引**）。共新增 **9 张表**：

```mermaid
erDiagram
    knowledge_bases ||--o{ kb_tenant_mounts : "平台库挂载 (逻辑FK kb_id)"
    knowledge_bases ||--o{ kb_documents : "包含文档 (逻辑FK kb_id)"
    knowledge_bases ||--o{ kb_reindex_jobs : "重建任务 (逻辑FK kb_id)"
    kb_documents ||--o{ kb_parent_chunks : "父块 (逻辑FK document_id)"
    kb_parent_chunks ||--o{ kb_child_chunks : "子块 (逻辑FK parent_chunk_id)"
    kb_child_chunks ||--o{ kb_chunk_vectors : "多版本向量 (逻辑FK child_chunk_id)"
    kb_parent_chunks ||--o{ kb_chunk_assets : "关联图片资产 (逻辑FK parent_chunk_id)"
    knowledge_bases ||--o{ kb_search_logs : "检索观测日志 (tenant_id)"
```

| 表名 | 归属与主键前缀 | 核心字段与索引设计 | 约束与隔离说明 |
|---|---|---|---|
| `knowledge_bases` | `kb_`（`KbId`） | `id`, `tenant_id`, `store_id`（`STORE_SCOPED` 必填）, `name`, `description`, `scope`（`TENANT_GLOBAL`/`STORE_SCOPED`/`PLATFORM_SHARED`）, `biz_scope`, `status`（`ACTIVE`/`PUBLISHED`/`ARCHIVED`）, `metadata_json`（JSONB）, `embedding_model_key`, `embedding_dimensions`, `active_index_version`（default 1）, `chunking_config_json`, `retrieval_config_json`, `doc_count`, `chunk_count`, `storage_bytes`, `created_by`, `created_at`, `updated_at`, `deleted_at` | 索引：`(tenant_id, scope, status) WHERE deleted_at IS NULL`、`(tenant_id, store_id) WHERE store_id IS NOT NULL AND deleted_at IS NULL`、`(tenant_id, biz_scope)`。`FORCE RLS` 强租户表（平台库 `tenant_id = 'tn_platform'`）。 |
| `kb_tenant_mounts` | `kbm_`（`KbMountId`） | `id`, `tenant_id`（挂载方租户）, `kb_id`（目标平台库 ID）, `mounted_by`, `created_at`, `deleted_at` | 部分唯一索引：`UNIQUE(tenant_id, kb_id) WHERE deleted_at IS NULL`。索引：`(kb_id) WHERE deleted_at IS NULL`。`FORCE RLS` 强租户表。 |
| `kb_documents` | `kbd_`（`KbDocumentId`） | `id`, `tenant_id`, `kb_id`, `title`, `source_type`（`FILE`/`IMAGE`/`PLAIN_TEXT`/`QA_SET`）, `source_channel`（`manual_upload`/`a2ui_chat_ingest`/`hitl_writeback`/`zero_hit_convert`）, `storage_file_id`（逻辑 FK `storage_files.id`）, `original_file_name`, `mime_type`, `file_size_bytes`, `page_count`, `char_count`, `content_hash`（SHA-256）, `active_version`（default 0，首次 `READY` 后置 1）, `latest_version`（default 1）, `status`（`QUEUED`/`PARSING`/`MODERATION`/`EMBEDDING`/`READY`/`REJECTED_UNSAFE`/`FAILED`）, `parsing_progress_json`, `error_code`, `error_message`（脱敏摘要）, `moderation_reason_json`, `metadata_json`, `effective_from`（TIMESTAMPTZ NULL）, `expires_at`（TIMESTAMPTZ NULL）, `hit_count`（BIGINT default 0）, `last_hit_at`, `active_hold_id`, `created_by`, `created_at`, `updated_at`, `deleted_at` | 索引：`(tenant_id, kb_id, status) WHERE deleted_at IS NULL`、`(tenant_id, kb_id, content_hash) WHERE deleted_at IS NULL`（支持 FR-15 指纹去重）、`(tenant_id, status, updated_at)`（支持 FR-12 异常筛选）。**支持 `active_version` 与 `latest_version` 分离实现 FR-06 覆盖零停机**。 |
| `kb_parent_chunks` | `kbp_`（`KbParentChunkId`） | `id`, `tenant_id`, `kb_id`, `document_id`, `doc_version`（INT）, `chunk_index`（INT）, `chunk_type`（`TEXT`/`TABLE`/`IMAGE_DESC`/`QA`）, `section_path`（`TEXT[]`）, `page_start`, `page_end`, `content`（父块完整文本）, `qa_question`, `qa_similar_questions`（`TEXT[]`）, `qa_answer`, `metadata_json`, `is_enabled`（BOOLEAN default true）, `effective_from`, `expires_at`, `hit_count`（BIGINT default 0）, `last_hit_at`, `created_at`, `updated_at`, `deleted_at` | 索引：`(tenant_id, document_id, doc_version, chunk_index) WHERE deleted_at IS NULL`、`(tenant_id, kb_id, is_enabled) WHERE deleted_at IS NULL`。 |
| `kb_child_chunks` | `kbc_`（`KbChildChunkId`） | `id`, `tenant_id`, `kb_id`, `document_id`, `parent_chunk_id`, `doc_version`（INT）, `chunk_index`（INT）, `chunk_type`, `section_path`（`TEXT[]`）, `page_no`, `content`（子块文本）, `search_tokens`（`tsvector`，应用层分词写入）, `is_enabled`（BOOLEAN default true）, `effective_from`, `expires_at`, `hit_count`（BIGINT default 0）, `last_hit_at`, `created_at`, `updated_at`, `deleted_at` | 索引：GIN `idx_kb_child_chunks_fts ON kb_child_chunks USING gin (search_tokens)`、`(tenant_id, kb_id, is_enabled, effective_from, expires_at) WHERE deleted_at IS NULL`、`(tenant_id, document_id, doc_version)`、`(tenant_id, parent_chunk_id)`。 |
| `kb_chunk_vectors` | `kbv_`（`KbChunkVectorId`） | `id`, `tenant_id`, `kb_id`, `document_id`, `child_chunk_id`, `doc_version`（INT）, `index_version`（INT）, `embedding_model_key`, `embedding_dimensions`（INT）, `embedding`（PG `vector` 无固定维度列）, `is_active`（BOOLEAN default true，与子块 `is_enabled && deleted_at IS NULL` 同步维护）, `created_at` | 部分唯一索引：`UNIQUE(tenant_id, child_chunk_id, index_version)`。Partial expression HNSW 索引（`1024` 与 `1536` 维，`m=16, ef_construction=64`, `WHERE is_active = true AND embedding_dimensions = 1024/1536`）。索引：`(tenant_id, kb_id, index_version)`。 |
| `kb_chunk_assets` | `kba_`（`KbChunkAssetId`） | `id`, `tenant_id`, `kb_id`, `document_id`, `parent_chunk_id`, `doc_version`（INT）, `media_type`（`IMAGE`，预留 `AUDIO`/`VIDEO`）, `storage_file_id`（逻辑 FK `storage_files.id`）, `page_no`, `caption`, `vlm_description`, `time_range_ms_json`（二期音视频预留可空）, `sort_order`, `created_at`, `deleted_at` | 索引：`(tenant_id, parent_chunk_id) WHERE deleted_at IS NULL`、`(tenant_id, document_id, doc_version)`、`(tenant_id, storage_file_id)`。 |
| `kb_reindex_jobs` | `kbr_`（`KbReindexJobId`） | `id`, `tenant_id`, `kb_id`, `from_index_version`, `target_index_version`, `from_model_key`, `target_model_key`, `target_dimensions`, `billing_owner`（`PLATFORM`/`TENANT`）, `status`（`QUEUED`/`RUNNING`/`COMPLETED`/`FAILED`）, `total_chunks`, `processed_chunks`, `error_message`, `triggered_by`, `started_at`, `completed_at`, `created_at`, `updated_at` | 部分唯一索引：`UNIQUE(tenant_id, kb_id) WHERE status IN ('QUEUED', 'RUNNING')`（保证同库同时仅 1 个活跃 Re-index 任务）。 |
| `kb_search_logs` | `kbl_`（`KbSearchLogId`） | `id`, `tenant_id`, `store_id`, `caller_source`（`agent_chat`/`wecom_cs`/`content_factory`/`sandbox`/`api`）, `kb_ids`（`TEXT[]`）, `query_summary`（脱敏截断 ≤ 200 字）, `top_score_bps`（INT，0~10000）, `hit_count`（INT）, `is_zero_hit`（BOOLEAN）, `hit_doc_ids`（`TEXT[]`）, `hit_chunk_ids`（`TEXT[]`）, `latency_ms`（INT）, `trace_id`, `created_at` | 索引：`(tenant_id, created_at DESC)`、`(tenant_id, is_zero_hit, created_at DESC)`、`(created_at)`（支持 981 30 天滚动清理）。`FORCE RLS` 强租户表。 |

> **关键不变量**：`kb_documents` 仅在版本 `V` 全部切片完成审核与向量化后，于单事务内将 `active_version = V, status = 'READY'`，同时软删 `doc_version < V` 的旧父/子块与旧资产、删除旧向量行；覆盖构建期间 `active_version` 仍指向旧版，线上检索始终按 `c.doc_version = d.active_version AND d.active_version > 0` 过滤，确保零停机且旧版不被污染。

#### 2.1.2 数据流设计

**1. 异步入库与计费状态机（`kb.ingest-document`）**

```mermaid
stateDiagram-v2
    [*] --> QUEUED : API 创建/覆盖文档 (投递 BullMQ)
    QUEUED --> PARSING : Worker 取任务 + 申请 kb_ingest 并发租约 + Hold 预冻结
    PARSING --> MODERATION : 解析/图文锚定/防碎片化切片完成
    MODERATION --> REJECTED_UNSAFE : 任一文本/图片命中 block 或 review (Fail-Close)
    MODERATION --> EMBEDDING : 全部文本与图片 pass
    EMBEDDING --> READY : 向量+tsvector落库 + 原子切换 active_version + settleAggregatedCommit
    PARSING --> FAILED : 系统异常重试耗尽 (releaseHold 全额免单)
    MODERATION --> FAILED : 审核接口系统异常重试耗尽 (releaseHold 全额免单)
    EMBEDDING --> FAILED : 向量/DB异常重试耗尽 (releaseHold 全额免单)
    REJECTED_UNSAFE --> [*] : 按实结算 (settleAggregatedCommit 防白嫖)
    FAILED --> QUEUED : 商家/平台手动重跑
```

- **计费精确口径**：
  - **预冻结基线与聚合结算唯一口径（已固化至 `05-saas-security-billing.md`，禁止偏移）**：
    - `kb.ingest`（3 点/页）**仅作为 `estimateAndHold` 保守预冻结基线**（入参 `estimatedUsage: { mode: 'FLAT_UNIT', quantity: estimatedPages }`）：`FILE`（PDF 用 `pdf-lib` 实测页数，DOCX/MD/TXT/CSV/XLSX 按 `ceil(charCount / 2000)` 最低 1 页）、`IMAGE`（固定 1 页）、`PLAIN_TEXT` / 单条 `QA_SET` / 切片正文微调（`ceil(charCount / 2000)` 最低 1 页）、批量 `QA_SET`（按批次总字数 `ceil(totalChars / 2000)` 最低 1 页）。
    - Hold 启动后每 60 秒触发 `meteringService.renewHold(ctx, { holdId, extendSeconds: 120 })` 续期心跳，直至终态结算或释放。
    - 所有下游 978/979 调用（`ocr.parse`、VLM `chat.invoke`、`moderation.check`、`embedding.embedBatch`）均透传 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey: 'kb.ingest', parentHoldId: holdId }`，收集各子调用 `invocationId`、`modelKey`、`capabilityFamily`、`points` 与 `costCnyMicros` 至 `breakdown`。
    - 正常 `READY` 或内容违规 `REJECTED_UNSAFE`：终态严格按全部子调用实算积分之和 `actualPoints = sum(breakdown.points)` 与真实采购成本之和 `costCnyMicros = sum(breakdown.costCnyMicros)` 调用 `meteringService.settleAggregatedCommit` 单笔多退少补（与 978 强校验契约 0 误差对齐；若全部子调用实算均为 0 且无采购成本则由 `settleAggregatedCommit` 自动转 `RELEASED_ZERO_USAGE`）；系统级异常 `FAILED`：调用 `meteringService.releaseHold(ctx, { holdId, failureReason: 'KB_INGEST_SYSTEM_FAILURE' })` 全额退还（`kb.ingest` 已配置 `freeOnFailure: true`）。
  - **并发隔离**：入库与 Re-index Worker 在执行前，于 `packages/shared` `RedisKeys` 注册租户任务并发槽（`ls:{tenantId}:kb:ingest_conc`，由 `packages/redis` 租约 TTL + `finally` 释放防止 Worker 崩溃遗留死槽，上限经 `resolveEffectiveRateLimits` 解析 `TRIAL=1 / LITE=2 / PRO=5 / ENTERPRISE=10` 及企业版 `entitlements.kbIngestConcurrency` 覆写），超限时延迟重入 BullMQ（`DelayedError`）不浪费重试次数；同时单文档内部 VLM 并发度受 `Math.min(3, effectiveKbIngestConcurrency)` 约束，避免 `TRIAL=1` 自撞 `MODEL_RATE_LIMITED`。

**2. 混合检索数据流（`KbSearchService.search`）**

1. **权限与可见库解析**：依据 `ctx`（`tenantId`/`storeId`/`role`）与参数 `kbIds`/`bizScopes`/`includePlatformShared`，解析出两类只读集合：`tenantKbs`（本租户 `ACTIVE` 库，单店自动对齐默认主门店）与 `platformKbs`（租户在 `kb_tenant_mounts` 已挂载且 `status='PUBLISHED'` 的平台库）。
2. **Query 预处理**：
   - 并行对 `tenantKbs` 与 `platformKbs` 涉及的 `(embeddingModelKey, embeddingDimensions)` 去重分组（常规仅 1 组），调用 `modelRuntime.embedding.embedBatch`（单条 Query，正常独立计量计费；若租户冻结/余额不足，由 CHG-04 `MeteringService` 直接抛出标准错误码）；
   - 调用 `TokenizerPort.toTsQuery(query)` 生成 PG `tsquery`（保留中文分词词元 + 英文/数字型号如 `X200Pro`）。
3. **双路并行召回**：
   - `Promise.all` 并行执行：租户库向量召回、租户库全文召回、（若有挂载）平台库向量召回、平台库全文召回；
   - SQL 均强制过滤：`kb_child_chunks.is_enabled = true`、`deleted_at IS NULL`、`doc_version = kb_documents.active_version`、`(effective_from IS NULL OR effective_from <= NOW())`、`(expires_at IS NULL OR expires_at > NOW())`、`kb_chunk_vectors.index_version = kb.active_index_version`。
4. **RRF 融合 + 门店加权**：
   - 合并向量与全文排名：$\text{score}_{\text{rrf}}(c) = \frac{1}{k + \text{rank}_{\text{vec}}(c)} + \frac{1}{k + \text{rank}_{\text{fts}}(c)}$（$k=60$）；
   - 若命中所属知识库为 `STORE_SCOPED` 且匹配请求 `storeId`，乘以门店轻量加权因子（默认 `1.15`，可由知识库配置覆盖）。
5. **Rerank 精排与父块归并**：
   - `enableRerank=true` 且候选非空时，取 Top `Math.min(candidates.length, Math.max(topK * 4, 20))` 调用 `modelRuntime.rerank.rerank`（正常独立计量计费；余额不足直接抛出 `BILLING_INSUFFICIENT_CREDITS`）；
   - 按 `scoreThreshold` 过滤后，将命中子块按 `parent_chunk_id` 去重归并（保留最高分子块信息），批量加载父块正文与 `kb_chunk_assets` 关联图片引用；
   - 按 `maxContextChars` 顺序累计截断（保证至少返回 Top-1 完整父块或截断至预算内），计算 `highConfidenceQaMatch`（Top-1 为 `QA` 类型且精排/融合分达高置信阈值如 `≥ 0.85`）；
   - 异步非阻塞写入 `kb_search_logs` 并批量递增命中文档/父/子块 `hit_count` 与 `last_hit_at`（失败仅记 `warn` 日志不阻塞主返回）。

#### 2.1.3 接口设计

遵循物理三域隔离规范，所有契约 Zod Schema 与 DTO 统一定义在 `packages/shared/src/kb.ts`。

**1. 商家端 API（`/api/v1/merchant/kb/*`）**

| 方法与路径 | 权限与门禁（`requireMerchantAuth`） | 用途与关键约束 |
|---|---|---|
| `GET /kb` | 仅登录（只读，`isWriteAction: false`） | 列出本租户可见知识库（含统计摘要）及已挂载平台库；冻结/欠费态可用 |
| `POST /kb` | `kb.manage` + `isWriteAction: true` | 创建知识库；校验 50 个软上限（支持企业版覆写）及门店写权限（`store_manager` 仅可建本店 `STORE_SCOPED`） |
| `GET /kb/:kbId` | 仅登录（只读） | 知识库详情；冻结/欠费态可用 |
| `PATCH /kb/:kbId` | `kb.manage` + `isWriteAction: true` | 编辑名称/描述/元数据/策略预设 |
| `DELETE /kb/:kbId` | `kb.manage` + `isWriteAction: true` | 软删除知识库并投递异步清理任务 |
| `GET /kb/platform-catalog` | 仅登录（只读） | 列出可挂载的 `PUBLISHED` 平台官方行业库及当前租户挂载状态 |
| `POST /kb/platform-catalog/:kbId/mount` | `kb.manage` + `isWriteAction: true` + **仅 `tenant_owner`** | 挂载平台官方库（`store_manager` 返回 403） |
| `DELETE /kb/platform-catalog/:kbId/mount` | `kb.manage` + `isWriteAction: true` + **仅 `tenant_owner`** | 取消挂载平台官方库（`store_manager` 返回 403） |
| `GET /kb/:kbId/documents` | 仅登录（只读） | 分页查询文档/Q&A 列表（含 `status`、`parsingProgress`、`hitCount`、有效期）；冻结/欠费态可用 |
| `POST /kb/:kbId/documents` | `kb.manage` + `isWriteAction: true` | 提交文件/独立图片/纯文本入库（带 `idempotencyKey`、`duplicatePolicy`、`sourceChannel`、`effectiveFrom`/`expiresAt`） |
| `POST /kb/:kbId/documents/:docId/override` | `kb.manage` + `isWriteAction: true` | 文档版本覆盖上传（零停机） |
| `PATCH /kb/:kbId/documents/:docId` | `kb.manage` + `isWriteAction: true` | 更新文档标题/元数据/有效期（不重算向量） |
| `POST /kb/:kbId/documents/:docId/retry` | `kb.manage` + `isWriteAction: true` | 重跑 `FAILED` 文档 |
| `GET /kb/:kbId/documents/:docId/download-url` | 仅登录（只读） | 获取已入库原文件临时下载链接（冻结/欠费态可用） |
| `DELETE /kb/:kbId/documents/:docId` | `kb.manage` + `isWriteAction: true` | 软删除文档与关联切片/向量 |
| `GET /kb/:kbId/qa` | 仅登录（只读） | 分页筛选结构化 Q&A 列表（冻结/欠费态可用） |
| `POST /kb/:kbId/qa` | `kb.manage` + `isWriteAction: true` | 创建单条或批量（≤ 500 条）结构化 Q&A（走异步/同步小批安全审核+向量化） |
| `GET /kb/:kbId/qa/export` | 仅登录（只读） | 导出 Q&A 为 `JSON` 或 `CSV`（不耗算力，冻结/欠费态可用） |
| `GET /kb/:kbId/documents/:docId/chunks` | 仅登录（只读） | 分页查看父/子切片与关联图片资产引用（冻结/欠费态可用） |
| `PATCH /kb/:kbId/chunks/:chunkId` | `kb.manage` + `isWriteAction: true` | 切片/Q&A 原位微调（改正文重跑审核+向量；仅改 `isEnabled`/标签/有效期免算力立即生效） |
| `GET /kb/assets/:assetId/download-url` | 仅登录（只读） | 受控图片资产签名链接签发（租户图验归属；平台库图验 `kb_tenant_mounts` 后以 `PLATFORM_TENANT_ID` 签发，冻结/欠费态可用） |
| `POST /kb/search` | 仅登录 + **`isWriteAction: true`** | 混合检索接口（消耗模型算力，受 CHG-04 全局冻结/余额门禁管控） |
| `POST /kb/sandbox/search` | `kb.manage` + **`isWriteAction: true`** | 商家端召回测试沙箱（`store_operator` 403；返回多路打分明细；按普通检索计费无免费额度） |
| `GET /kb/analytics/overview` | `kb.manage`（只读） | 商家端检索观测统计（近 7/30 天检索量、零命中率、P95 延迟、高频命中文档 Top、高频零命中查询 Top） |

**2. 管理端 API（`/api/v1/admin/kb/*`）**

| 方法与路径 | 权限（`requireAdminAuth`） | 用途与关键约束 |
|---|---|---|
| `GET /kb/platform` | `admin.kb.read` | 列出所有平台官方行业库（含草稿 `ACTIVE` / `PUBLISHED` / `ARCHIVED`） |
| `POST /kb/platform` | `admin.kb.manage` | 创建平台官方行业库（强制归属 `PLATFORM_TENANT_ID`、`scope='PLATFORM_SHARED'`） |
| `PATCH /kb/platform/:kbId` | `admin.kb.manage` | 编辑平台库信息或状态发布（`PUBLISHED`）/下线（`ARCHIVED`），写 `audit_logs` |
| `POST /kb/platform/:kbId/documents` & `/qa` | `admin.kb.manage` | 向平台库导入文档/图片/纯文本/Q&A（免扣租户积分） |
| `GET /kb/tenants/overview` | `admin.kb.read` | 跨租户知识库运行态观测（`PlatformTx` 聚合各租户库数/文档数/切片数/存储/零命中率/P95 延迟） |
| `GET /kb/tenants/documents` | `admin.kb.read` | 跨租户入库异常清单筛选（按 `tenantId`/`status=FAILED,REJECTED_UNSAFE`/时间范围，严禁返回原文） |
| `POST /kb/tenants/:tenantId/documents/:docId/retry` | `admin.kb.manage` | 人工触发租户 `FAILED` 文档异步重跑，强制写入 `audit_logs` |
| `POST /kb/:kbId/reindex` | `admin.kb.manage` | 触发指定知识库（平台库或租户库）Embedding 模型/维度升级 Re-index（平台级升级 `billingOwner='PLATFORM'` 免扣租户积分），写 `audit_logs` |
| `GET /kb/:kbId/reindex-jobs` | `admin.kb.read` | 查询知识库 Re-index 任务历史与实时进度 |

**3. 进程内公开检索端口（`@lingshu/kb` `KbSearchPort`）**

供 Wave 2-5+ 下游 Agent / Worker 直接调用（与 `/api/v1/merchant/kb/search` 共用同一实现），核心方法签名详见 [CODE_DESIGN §3](./CODE_DESIGN.md#3-混合检索与-rrf--门店加权--预算截断)。

### 2.2 配置变更

无新增外部密钥或独立配置中心；复用现有 `DATABASE_URL`、`REDIS_URL`、993 COS 配置与 978/979 既有系统模型路由策略键（`SYSTEM_ROUTING_PROFILE_KEYS`：`kb.embedding`、`kb.rerank`、`doc.ocr`、`safety.moderation`，VLM 图文描述默认复用 `chat.general` 并要求视觉能力，支持运营台按需指向专用视觉模型）。仅新增 1 条 BullMQ 维护定时任务常量（见 2.3.4）与合理常量默认值（`DEFAULT_KB_LIMIT_PER_TENANT = 50`、`DEFAULT_STORE_BOOST = 1.15`、`RRF_K = 60`、`SEARCH_LOG_RETENTION_DAYS = 30`）。

### 2.3 分模块详细设计

#### 2.3.1 多源入库与防碎片化引擎（`KbIngestPipeline`）

- **位置**：`packages/kb/src/ingest/`（`source-adapter.ts`、`document-parser.ts`、`chunker.ts`、`image-bridge.ts`、`ingest.pipeline.ts`）。
- **来源抽象（`DocumentSourceAdapter`）**：按 `KbSourceType` 注册 `FILE`、`IMAGE`、`PLAIN_TEXT`、`QA_SET` 四种适配器（二期 `AUDIO_VIDEO` / `WEB_URL` 零侵入扩展）。
- **4 层防碎片化处理**：
  1. **版面与多模态解析（零漂移降本路由）**：
     - **PDF（按页智能分流，遵循“宁保守走 OCR、绝不误判漏图漏表”原则）**：
       1) 先经 `pdf-lib` 校验真实页数（`> 200` 抛 `KB_GUARDRAIL_EXCEEDED`），再用 `pdfjs-dist`（`legacy/build/pdf.mjs`，关闭 worker，`finally` 必调 `doc.destroy()`）逐页轻量探测 `getTextContent()` 与 `getOperatorList()`：
          - **仅当同时满足全部 3 个严苛条件**才归类为 `LOCAL_TEXT`（本地免费直提，**0 OCR 成本**）：① 非空白字符 `≥ 50` 且乱码替换符（`\uFFFD`）占比 `< 2%`；② 页面操作列表无图像绘制算子（`paintImageXObject` / `paintInlineImageXObject`）；③ 文本坐标分布为单栏顺序流（无多栏 X 轴分段且无密集表格行列对齐特征）。
          - **其余任意情况**（扫描页、低文本/乱码页、含任意图像页、疑似表格/多栏页，或本地探测异常）一律保守归类为 `OCR_LAYOUT`；
       2) 将 `OCR_LAYOUT` 页合并为连续区间，按当前路由引擎 `maxPagesPerCall` 分批调用 978 `ocr.parse`（`ocr_zhipu_layout` / `ocr_cloud_aliyun` 传 `cosFileId` + `pageRange`；`ocr_paddle` 用 `pdf-lib` 按页码抽离子 PDF Buffer 传 `source.buffer`），最终按原始 `1..N` 页序拼回完整页面流；
       3) 从 `OcrPageBlock.extractedImages` 提取内嵌图（无则优雅降级保留文本），先经**内嵌图去噪与去重网关**过滤后再转存 COS（`kb/extracted_asset`，`SERVER_ONLY`）并调 979 VLM（`chat.general`，`AGGREGATE_TO_PARENT`）锚定回原文。
     - **内嵌图去噪与同文档去重（DOCX / PDF 共用，降本防污染）**：
       - 过滤装饰噪声图：文件字节 `< 5KB`、或解析宽高 `< 64px`、或极端细长分隔条（宽高比 `> 15:1` 或 `< 1:15`）直接跳过，不入 COS、不调 VLM；
       - 同文档 SHA-256 去重：同一文档内相同图片哈希仅首次转存 COS 并调 1 次 VLM（命中缓存复用）；若同一哈希在同 PDF 中横跨 `≥ 3` 个不同页码出现，判定为页眉/页脚重复 Logo 或水印，跳过锚定回正文避免污染切片检索。
     - **DOCX**：`mammoth.convertToHtml`（**0 OCR 成本**）+ `convertImage` 回调提取内嵌图经上述去噪/去重网关后转存 COS 并生成 VLM 描述；轻量 HTML 解析提取标题树、段落与表格。
     - **XLSX / CSV**：`exceljs` 读取各 Sheet（CSV 用纯 TS RFC-4180 解析器，**0 OCR 成本**），保留表头行，交给表格防碎切片器处理。
     - **独立图片（`IMAGE`）**：默认**单次调用 979 VLM**（双任务 Prompt 同时要求逐字忠实抄录图内全部可见文字/价格/表格 + 输出中文画面语义描述，**免双调省 ~40–50% 成本**），绑定原图 `storage_file_id` 至 `kb_chunk_assets`；仅当调用方显式指定 `imageParseMode: 'HIGH_DENSITY_OCR'`（如密集票据/扫描合同照片）时追加调用 `ocr.parse`。
  2. **Parent-Child 父子切片**：按标题层级维护 `sectionPath: string[]`（面包屑）；Parent Chunk 目标 `1000~1800` 字（硬上限 `2200` 字，不拆断自然段），Child Chunk 目标 `250~400` 字（`overlap = 50` 字）并自动前置 `[章节路径]` 提升召回语境。
  3. **表格防碎**：单表总字数 `≤ 2000` 字作为独立原子 Parent Chunk（`chunkType='TABLE'`）绝不拆分，同时对超过 400 字的原子表按行生成**多条**携带完整表头与面包屑的 Child Chunk（每条 ~350 字）全部指向同一原子父块，确保表格后半段商品/价格 100% 可召回且命中后还原整表；超过 `2000` 字的超大表/CSV/XLSX 按行切分多个父块，**每片头部强制注入完整表头行**并同步按行生成多条带表头子块。
  4. **Q&A 原子单元**：每条 Q&A 对应 1 个 `kb_parent_chunks`（`chunkType='QA'`，存完整 `question`/`similarQuestions`/`answer`），并为 `question` 及每条 `similarQuestions` 各生成 1 个 `kb_child_chunks` 参与向量+全文召回，命中时始终返回完整标准答与配图引用。
- **多模态安全审核（FR-04 / BR-06）**：
  - 在切片完成、写向量之前，聚合全部 Parent Chunk 文本 + 全部关联图片 `storageFileId`（独立图、提取内嵌图、Q&A 配图）分批调用 `modelRuntime.moderation.check`（`billingContext: AGGREGATE_TO_PARENT`）；
  - 任一文本或图片返回 `decision === 'block' || decision === 'review'`（Fail-Close）→ 立即中止，更新文档为 `REJECTED_UNSAFE` 并记录脱敏 `moderation_reason_json`，**绝不写入 `kb_child_chunks`/`kb_chunk_vectors`**，最后调用 `settleAggregatedCommit` 按实结算。

#### 2.3.2 中文分词与全文索引（`TokenizerPort`）

- **位置**：`packages/kb/src/tokenizer/jieba.tokenizer.ts`。
- **实现**：基于成熟开源 `@node-rs/jieba`（Rust N-API 预编译包，零 `node-gyp` 编译，只读词典单例初始化）：
  - **索引端（`tokenizeForIndex`）**：调用 `jieba.cutForSearch(text, true)` 执行搜索引擎多粒度分词，保留完整词序与词频（**不做 `Set` 去重**，保留 PG `tsvector` 位置与 TF 权重提升 `ts_rank` 精度），同时额外追加正则 `/[A-Za-z0-9][A-Za-z0-9._-]{1,}/g` 捕获的英文/数字型号（如 `X200Pro`、`VIP-3`），过滤纯标点/空白与高频单字停用词，输出空格分隔词串经 PG `to_tsvector('simple', $tokens)` 写入 `kb_child_chunks.search_tokens`（GIN 索引）；
  - **查询端（`tokenizeForQuery`）**：调用 `jieba.cut(query, true)` + 型号正则提取，剥离 `tsquery` 保留字符后去重并截断上限（**最多 24 个词元**防超长粘贴拖慢 GIN），按 `|` 组合生成安全 `to_tsquery('simple', $orQuery)`；**若查询词元为空（如纯标点/停用词），直接跳过全文路仅执行向量路**，杜绝空 `tsquery` 语法异常，100% 兼容阿里云/腾讯云托管 PG RDS。

#### 2.3.3 混合检索与观测日志（`KbSearchService`）

- **位置**：`packages/kb/src/search/`（`search.service.ts`、`rrf-fusion.ts`、`search-log.writer.ts`）。
- **双事务隔离检索**：
  - 租户私有库在 `withTenantTransaction(db, ctx.tenantId)` 内执行向量 + 全文检索；
  - 已挂载平台库先在租户事务查出 `mountedKbIds`，再并行在 `withTenantTransaction(db, PLATFORM_TENANT_ID)` 内限定 `kb_id = ANY($mountedKbIds) AND status = 'PUBLISHED'` 执行向量 + 全文检索；
  - 向量检索按 `(embeddingModelKey, embeddingDimensions)` 分组：维度为 `1024` 或 `1536` 时使用 `(v.embedding::vector(1024)) <=> $vec::vector(1024)` 精准命中 partial HNSW 索引，单路过采样 `Math.max(topK * 6, 40)` 防过滤后不足。
- **沙箱复用**：`searchSandbox` 直接复用 `search` 引擎并传 `includeDebugScores: true, callerSource: 'sandbox'`，返回每条命中的 `vectorScore`、`ftsScore`、`rrfScore`、`storeBoosted`、`rerankScore`、`matchedChildSnippet`，计费口径与普通检索完全一致。
- **非阻塞观测**：检索返回前通过 `void writeSearchLogSafely(...)`（捕获异常仅打 `warn`）写入 `kb_search_logs` 并批量更新命中文档/父/子块 `hit_count = hit_count + 1, last_hit_at = NOW()`。

#### 2.3.4 异步任务、平滑 Re-index 与守护清理（`apps/job-worker`）

- **新增任务名**（注册至 `packages/shared/src/jobs.ts`）：
  - `ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT = 'kb.ingest-document'`
  - `ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX = 'kb.reindex'`
  - `ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED = 'kb.cleanup-deleted'`（软删知识库/文档后的异步向量与未引用提取图清理）
  - `MAINTENANCE_JOB_DEFINITIONS` 新增 `kb.search-log-purge`（Cron `30 3 * * *`，`tz: 'Asia/Shanghai'`，在 `withPlatformAdminTransaction` 中使用 PG `DELETE FROM kb_search_logs WHERE ctid IN (SELECT ctid FROM kb_search_logs WHERE created_at < $1 LIMIT 5000)` 循环清理超过 30 天的记录防长事务锁表；同步更新 `packages/shared/src/jobs.test.ts` 维护任务长度断言 10 → 11）。
- **Re-index 服务（`KbReindexService`）**：
  - 创建 `kb_reindex_jobs`（受部分唯一索引防并发重入，冲突抛 `KB_REINDEX_IN_PROGRESS`）；
  - 分批（每批 64 条）拉取 `kb_child_chunks` 中尚无 `targetIndexVersion` 向量的活跃子块，经 `kb_ingest` 并发池调用 `embedding.embedBatch`（平台触发传 `PLATFORM_TENANT_ID` 免扣租户积分，租户触发走 `kb.ingest` 计费），写入 `kb_chunk_vectors(index_version = targetIndexVersion)`；
  - 全部处理完后进入原子切换事务：锁定 `knowledge_bases FOR UPDATE` → 二次确认无漏网子块 → 更新 `active_index_version = targetIndexVersion, embedding_model_key, embedding_dimensions` → 标记 `COMPLETED` → 投递异步清理旧 `index_version < targetIndexVersion` 向量；任一步失败则标 `FAILED`，`active_index_version` 保持原值零中断。

#### 2.3.5 底座变更增强（`CHG-01` ~ `CHG-05`）

| 变更编号 | 精确改动文件 | 变更要点 |
|---|---|---|
| **CHG-01** | `packages/shared/src/permissions.ts`、`errors.ts`、`ids.ts`、`tenant.ts`、`kb.ts`、`jobs.ts`、`jobs.test.ts` | 新增 `admin.kb.read`、`admin.kb.manage` 至 `PERMISSION_CODES` 与 `ROLE_PERMISSIONS.platform_admin`；注册 9 个 `KB_*` 错误码 + `FILE_SCENE_SERVER_ONLY`、9 个 KB Branded ID、KB 枚举/DTO Schema、Redis Key Helper（含 `kbIngestConcurrency`）与 BullMQ 任务名（同步更新 `jobs.test.ts` 计数）。 |
| **CHG-02** | `packages/core-domains/src/file/file-scene-policy.registry.ts`、`file.service.ts`、`apps/api/src/app.ts`、`apps/job-worker/src/worker-app.ts` | `FileScenePolicy` 新增 `uploadMode?: 'CLIENT_PRESIGN' \| 'SERVER_ONLY'`；`presignUpload` & `confirmUpload` 拦截 `SERVER_ONLY`（抛 `403 FILE_SCENE_SERVER_ONLY`）；`model_runtime/generated_media`、`model_runtime/generated_audio`、`kb/extracted_asset` 统一标记 `SERVER_ONLY`；注册 `kb/document`（50MB）与 `kb/image`（20MB）。 |
| **CHG-03** | `packages/model-runtime/src/types.ts`、`protocols/ocr-driver.ts` | `OcrPageBlock` 新增可选 `extractedImages?: readonly OcrExtractedImage[]`；`ocr_zhipu_layout` 透传 `start_page_id`/`end_page_id`/`return_crop_images: true` 并解析 `layout_details` 内嵌图；`ocr_paddle` 解析 `layoutParsingResults[i].markdown.images`；`ocr_cloud_aliyun` 兼容解析内嵌图字段。 |
| **CHG-04** | `packages/core-domains/src/catalog-pricing/domain/catalog-pricing.types.ts`、`metering.service.ts`、`apps/api/src/modules/compliance/merchant-compliance.routes.ts`、`apps/api/src/app.ts`、`apps/job-worker/src/worker-app.ts` | `MeteringServiceDeps` 注入只读 `TenantAccessGuardPort`（在 `app.ts` 与 `worker-app.ts` 由租户仓储适配注入）；仅在 `estimateAndHold` 与 `meterAndConsume` 入口校验 `!isFrozen && canExecuteActiveAiTasks(status)`（绝不拦截 `settleCommit`/`settleAggregatedCommit`/`releaseHold`/`renewHold`）；980 `POST /compliance/check` & `/compliance/rewrite` 补齐 `isWriteAction: true`。 |
| **CHG-05** | `packages/model-runtime/src/types.ts`、`capabilities/chat.ts`、`core/runtime-pipeline.ts` | `ChatCommonRequest` 新增可选 `billingContext?: SubCallBillingContext`，`ChatInvokeResult` 新增可选 `billingSummary?: ModalityBillingSummary`；`executeSyncWithGovernance` 新增 `AGGREGATED_SUB_CALL` 分支，跳过独立 Hold/Commit 并返回子调用成本明细。 |

### 2.4 供评审的代码设计（for review check）

因本次涉及跨 5 个包/应用的数据库 Schema、防碎片化切片、双事务混合检索与 4 项关键底座契约增强，完整的可评审代码骨架、类型签名、局部 diff 与审查重点已独立整理至同目录附录：
- **[CODE_DESIGN.md](./CODE_DESIGN.md)**
  - [§1 数据库 Schema 与 PG 迁移关键设计](./CODE_DESIGN.md#1-数据库-schema-与-pg-迁移关键设计)（`kb_child_chunks`、`kb_chunk_vectors` 局部 HNSW 索引与 `FORCE RLS`）
  - [§2 防碎片化切片器与中文分词器骨架](./CODE_DESIGN.md#2-防碎片化切片器与中文分词器骨架)（表格表头注入、`Intl.Segmenter`、`DocumentSourceAdapter`）
  - [§3 混合检索与 RRF / 门店加权 / 预算截断](./CODE_DESIGN.md#3-混合检索与-rrf--门店加权--预算截断)（`KbSearchPort`、双事务并行召回、平台库资产受控签发）
  - [§4 `kb.ingest` 异步入库与聚合计费编排](./CODE_DESIGN.md#4-kbingest-异步入库与聚合计费编排)（Hold 续约、多模态审核 Fail-Close、违规按实结算 vs 异常免单）
  - [§5 CHG-04 `MeteringService` 全局算力冻结门禁](./CODE_DESIGN.md#5-chg-04-meteringservice-全局算力冻结门禁)（`TenantAccessGuardPort` 注入与防僵尸 Hold 边界）
  - [§6 CHG-05 Chat 聚合子调用与 CHG-03 OCR 驱动增强](./CODE_DESIGN.md#6-chg-05-chat-聚合子调用与-chg-03-ocr-驱动增强)（`runtime-pipeline.ts` 与 `ocr-driver.ts` 局部 diff）

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：过滤后 pgvector HNSW 召回结果数不足 `topK`**（多租户共享 HNSW 索引，单个小租户数据占比低时 HNSW 图遍历可能提前终止） | 召回率下降甚至误报零命中 | 1) 向量查询固定过采样 `Math.max(topK * 6, 40)`；2) 在连接/事务内检测 `pgvector >= 0.8` 时开启 `SET LOCAL hnsw.iterative_scan = relaxed_order`；3) 全文路 `tsvector` GIN 并行兜底。 | 真机 PG16 注入多租户干扰数据，验证小租户 Top-K 召回完整性（AC-04/AC-11）。 |
| **R2：长 PDF 拆页或大图 VLM 描述耗时过长导致 Hold 过期或 BullMQ 锁超时** | 计费预冻结被回收或任务被重复消费 | 1) 复用 978 `renewHold` 每 60s 心跳续期；2) BullMQ `async_workload` 任务携带幂等键并配置合理 `lockDuration`；3) VLM 描述按图片受控并发 `Math.min(3, effectiveKbIngestConcurrency)`（避免 `TRIAL=1` 自限流）且单图超时 30s，单图 VLM 失败可重试后降级保留 OCR 文本。 | 真机集成测试验证长 PDF 分批解析与 `renewHold` 续约（AC-01/AC-07）。 |
| **R3：`CHG-04` 全局门禁影响存量单测或合法在途结算** | 存量 `MeteringService` 测试未传 `tenantAccessGuard` 报错，或冻结瞬间在途任务卡死 Hold | 1) `tenantAccessGuard` 在 `MeteringServiceDeps` 中设为**必填**（由 TS 编译期兜底防止新入口漏接；存量纯单元测试统一传轻量 `allowAll` stub）；2) 严格限定仅 `estimateAndHold`/`meterAndConsume` 校验，绝不拦截 `settleCommit`/`settleAggregatedCommit`/`releaseHold`。 | 运行全仓 `packages/core-domains` 与 `apps/api` 存量测试 + AC-10 冻结态在途结算专项测试。 |
| **R4：`kb_search_logs` 写入或热点 `hit_count` 更新阻塞检索延迟** | 影响检索 P95 ≤ 300ms 目标或导致行锁竞争 | 1) 检索日志与 `hit_count` 递增在主检索结果组装完成后异步非阻塞执行（`catch` 仅打 `warn`）；2) 同一检索的 `hit_count` 合并为单条 `UPDATE ... WHERE id = ANY($ids)` 批量更新。 | AC-14 验证日志写入与异常容错。 |
| **R5：平台官方库图片资产签发越权** | 未挂载平台库的租户猜中 `assetId`/`storageFileId` 读取平台图 | 严格禁止直接暴露 `storageFileId` 给跨租户通用下载接口；统一经 `/api/v1/merchant/kb/assets/:assetId/download-url` 先在租户事务查 `kb_tenant_mounts` 确认挂载，再查平台库 `status='PUBLISHED'` 与 `kb_chunk_assets` 匹配后签发 300s 短期链接。 | AC-11 正反例测试（已挂载租户 A 成功、未挂载租户 B 403/404）。 |
| **R6：PDF 本地分流误判含表格/多栏页，或 `pdfjs-dist` 解析大 PDF 内存未释放** | 表格串栏导致召回质量漂移，或 Worker 内存泄漏 | 1) 严格遵循“保守回退 OCR”策略：凡存在图像算子、低文本、乱码、多栏/表格坐标特征或探测异常一律回退 `ocr.parse`，并保留文档级 `forceOcr?: boolean` 逃生参数；2) `pdfjs-dist` 显式禁用字体渲染与 Canvas、每页解析完立即 `page.cleanup()`、`finally` 强制 `doc.destroy()`。 | T4 纯函数单测覆盖纯文本页/扫描页/表格页/含图页分流断言；AC-01 验证混合 PDF 召回无漂移且 OCR 仅消耗目标页。 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **993 对象存储客户端（CHG-02）** | 向后兼容（`uploadMode` 默认 `'CLIENT_PRESIGN'`）；仅将本就不应由前端直传的 `model_runtime/generated_*` 与新场景 `kb/extracted_asset` 设为 `SERVER_ONLY`。 | 若有旧测试直接用 `presignUpload` 测 `generated_media` 会被拒绝（符合安全加固预期，同步修正）。 | `packages/core-domains` 与 `apps/api`、`apps/job-worker` 同仓同步发版。 |
| **978 OCR / 979 Chat 调用方（CHG-03 / CHG-05）** | 100% 向后兼容；`OcrPageBlock.extractedImages`、`ChatCommonRequest.billingContext`、`ChatInvokeResult.billingSummary` 均为可选新增字段。 | 无 breaking change；旧调用方不传 `billingContext` 行为与之前完全一致。 | 无特殊上线顺序，同仓发布。 |
| **980 合规路由与计费调用方（CHG-04）** | 行为收紧（符合 BR-12 消除漂移后门）：`FROZEN_READONLY` / `isFrozen` / `INACTIVE` 租户调用 `/compliance/check`、`/compliance/rewrite` 及所有耗算力接口将被拦截返回 `403`。 | 故意收紧，消除漏口；已在途 Hold 结算完全兼容。 | 先发布 DB 迁移 `0016`，再重启 `apps/job-worker` 与 `apps/api`。 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与权限/错误码/任务名扩展（CHG-01）** | `packages/shared` | 修改 `permissions.ts`、`errors.ts`、`ids.ts`、`tenant.ts`、`jobs.ts`、`jobs.test.ts`、`index.ts`；新增 `kb.ts` | 无 | 新增 `admin.kb.read/manage`、`KB_*` + `FILE_SCENE_SERVER_ONLY` 错误码、9 个 KB Branded ID、枚举/Zod DTO 与 BullMQ 任务名；单测与类型检查通过。 |
| **T2：底座增强 — CHG-02 / CHG-03 / CHG-04 / CHG-05** | `packages/core-domains`、`packages/model-runtime`、`apps/api`、`apps/job-worker` | 修改 `file-scene-policy.registry.ts`、`file.service.ts`、`metering.service.ts`、`catalog-pricing.types.ts`、`model-runtime/src/types.ts`、`protocols/ocr-driver.ts`、`capabilities/chat.ts`、`core/runtime-pipeline.ts`、`merchant-compliance.routes.ts`、`app.ts`、`worker-app.ts` | T1 | 4 项 CHG 全部落地并补齐单测 + 真机集成测试（覆盖 `SERVER_ONLY` 拦截、智谱/Paddle 子图解析、冻结态拦截+在途结算放行、VLM `AGGREGATED_SUB_CALL` 不二次扣费）；存量测试全绿。 |
| **T3：数据库迁移 `0016`、Drizzle Schema 与 KB 仓储** | `packages/db`（D1/D2） | 新增 `migrations/0016_knowledge_base_foundation.sql`、`src/schema/kb.ts`、`src/repositories/kb.repository.ts`、`src/repositories/kb-search.repository.ts`；修改 `src/schema/index.ts`（或 `client.ts`）、`src/repositories/index.ts` | T1 | 9 张表零物理外键、全中文 `COMMENT`、全表 `FORCE RLS`、partial HNSW(1024/1536) 与 GIN 索引；本地 PG16 迁移执行通过、`pnpm check:constraints` 通过。 |
| **T4：`packages/kb` 纯领域与解析切片引擎** | `packages/kb`（D3） | 新增 `packages/kb/package.json`（引入 `@node-rs/jieba`/`pdf-lib`/`pdfjs-dist`/`mammoth`/`exceljs`）、`tsconfig.json`、`src/tokenizer/`、`src/ingest/`（`source-adapter.ts`、`pdf-router.ts`、`document-parser.ts`、`chunker.ts`、`image-bridge.ts`）、`src/search/rrf-fusion.ts` 及纯函数单测 | T1 | 零 I/O 单测覆盖：PDF 按页保守分流（纯文本/扫描/含图/多栏表格）、内嵌图去噪（`<5KB`/`<64px`/极端宽高比）与同文档 SHA-256 去重（重复 Logo 跳过）、Parent-Child 面包屑切片、≤2000 字原子表多子块生成、超大表表头注入、Q&A 原子单元、`@node-rs/jieba`（`cutForSearch`/`cut`+型号保频+空查询防护）、RRF + 门店加权 + `maxContextChars` 截断。 |
| **T5：`packages/kb` 核心编排服务（入库/检索/管理/Re-index）** | `packages/kb`（D2/D6） | 新增 `src/services/kb-management.service.ts`、`kb-ingest.pipeline.ts`、`kb-search.service.ts`、`kb-reindex.service.ts`、`kb-asset.service.ts`、`src/ports/`、`src/index.ts` | T2, T3, T4 | 完成全链路编排（去重、有效期、多模态审核 Fail-Close、`kb.ingest` 聚合结算与失败免单、双事务混合检索、受控平台图签发、双版本 Re-index 与 catch-up 切换、非阻塞观测日志）。 |
| **T6：Worker 消费者与双端 REST API 接入** | `apps/job-worker`、`apps/api` | 新增 `apps/job-worker/src/handlers/kb-ingest.handler.ts`、`kb-reindex.handler.ts`、`kb-search-log-purge.handler.ts`；新增 `apps/api/src/modules/kb/merchant-kb.routes.ts`、`admin-kb.routes.ts`；修改 `worker-app.ts`、`app.ts` | T5 | 物理隔离 `/api/v1/merchant/kb/*` 与 `/api/v1/admin/kb/*` 全量路由上线；3 个异步/维护队列处理器挂载就绪；管理端敏感操作写 `audit_logs`。 |
| **T7：真机 PG16 + Redis 全链路与跨租户隔离验收测试** | `apps/api/test/`、`packages/kb/` | 新增 `kb-ingest-and-rag.pg-redis.integration.test.ts`、`kb-tenant-isolation.pg-redis.integration.test.ts`、`kb-billing-and-guard.pg-redis.integration.test.ts`、`kb-reindex-and-logs.pg-redis.integration.test.ts` | T6 | 真机 PG（`lingshu_app` + `FORCE RLS`）+ Redis 验证 `AC-01` ~ `AC-14` 全部通过；`afterAll` 零测试残留；全仓 `typecheck`、`build`、`test`、`pnpm check:constraints` 全绿。 |
