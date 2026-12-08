-- 976: 企业级知识库底座与多租户混合检索（@lingshu/kb）迁移
-- 严格遵守：零物理外键、全表与字段中文 COMMENT、全逻辑外键建索引、全表 FORCE RLS、lingshu_app 授权

-- 1. 知识库主表（knowledge_bases）
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id                    TEXT PRIMARY KEY,
  tenant_id             TEXT NOT NULL,
  store_id              TEXT,
  name                  TEXT NOT NULL,
  description           TEXT,
  scope                 TEXT NOT NULL DEFAULT 'TENANT_GLOBAL',
  biz_scope             TEXT,
  status                TEXT NOT NULL DEFAULT 'ACTIVE',
  metadata_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding_model_key   TEXT NOT NULL DEFAULT 'embedding.default',
  embedding_dimensions  INTEGER NOT NULL DEFAULT 1024,
  active_index_version  INTEGER NOT NULL DEFAULT 1,
  chunking_config_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  retrieval_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  doc_count             INTEGER NOT NULL DEFAULT 0,
  chunk_count           INTEGER NOT NULL DEFAULT 0,
  storage_bytes         BIGINT NOT NULL DEFAULT 0,
  created_by            TEXT NOT NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at            TIMESTAMPTZ
);

COMMENT ON TABLE knowledge_bases IS '知识库主表（支持 TENANT_GLOBAL/STORE_SCOPED/PLATFORM_SHARED 三层作用域，启用 FORCE RLS）';
COMMENT ON COLUMN knowledge_bases.id IS '知识库主键 Branded ID（kb_前缀）';
COMMENT ON COLUMN knowledge_bases.tenant_id IS '归属租户 ID（逻辑外键，平台官方库归属 tn_platform）';
COMMENT ON COLUMN knowledge_bases.store_id IS '门店 ID（逻辑外键，STORE_SCOPED 必填，其余可空）';
COMMENT ON COLUMN knowledge_bases.name IS '知识库名称';
COMMENT ON COLUMN knowledge_bases.description IS '知识库描述说明（可空）';
COMMENT ON COLUMN knowledge_bases.scope IS '作用域枚举（TENANT_GLOBAL/STORE_SCOPED/PLATFORM_SHARED）';
COMMENT ON COLUMN knowledge_bases.biz_scope IS '业务域标签（可选，供上层客服/内容/GEO 过滤）';
COMMENT ON COLUMN knowledge_bases.status IS '知识库状态（ACTIVE/PUBLISHED/ARCHIVED）';
COMMENT ON COLUMN knowledge_bases.metadata_json IS '扩展元数据 JSONB';
COMMENT ON COLUMN knowledge_bases.embedding_model_key IS '当前生效的向量化模型键';
COMMENT ON COLUMN knowledge_bases.embedding_dimensions IS '当前生效的向量维度（如 1024/1536）';
COMMENT ON COLUMN knowledge_bases.active_index_version IS '当前线上生效的向量索引版本号（用于 Re-index 原子翻切）';
COMMENT ON COLUMN knowledge_bases.chunking_config_json IS '切片策略配置 JSONB';
COMMENT ON COLUMN knowledge_bases.retrieval_config_json IS '检索策略配置 JSONB（含门店加权因子等）';
COMMENT ON COLUMN knowledge_bases.doc_count IS '活跃文档数量统计';
COMMENT ON COLUMN knowledge_bases.chunk_count IS '活跃父切片数量统计';
COMMENT ON COLUMN knowledge_bases.storage_bytes IS '关联文件存储字节统计';
COMMENT ON COLUMN knowledge_bases.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN knowledge_bases.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN knowledge_bases.updated_at IS '最后更新时间（UTC）';
COMMENT ON COLUMN knowledge_bases.deleted_at IS '软删除时间（UTC，空表示未删除）';

CREATE INDEX IF NOT EXISTS idx_kb_tenant_scope_status
  ON knowledge_bases (tenant_id, scope, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_tenant_store
  ON knowledge_bases (tenant_id, store_id) WHERE store_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_tenant_biz_scope
  ON knowledge_bases (tenant_id, biz_scope) WHERE deleted_at IS NULL;

-- 2. 租户挂载平台官方库关系表（kb_tenant_mounts）
CREATE TABLE IF NOT EXISTS kb_tenant_mounts (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL,
  kb_id       TEXT NOT NULL,
  mounted_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ
);

COMMENT ON TABLE kb_tenant_mounts IS '租户挂载平台官方行业知识库关系表（仅 tenant_owner 可写，启用 FORCE RLS）';
COMMENT ON COLUMN kb_tenant_mounts.id IS '挂载关系主键 Branded ID（kbm_前缀）';
COMMENT ON COLUMN kb_tenant_mounts.tenant_id IS '挂载方租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_tenant_mounts.kb_id IS '被挂载的平台官方知识库 ID（逻辑外键，指向 knowledge_bases.id）';
COMMENT ON COLUMN kb_tenant_mounts.mounted_by IS '执行挂载的操作人用户 ID（逻辑外键）';
COMMENT ON COLUMN kb_tenant_mounts.created_at IS '挂载时间（UTC）';
COMMENT ON COLUMN kb_tenant_mounts.deleted_at IS '取消挂载软删除时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_tenant_mounts_active
  ON kb_tenant_mounts (tenant_id, kb_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_tenant_mounts_kb_id
  ON kb_tenant_mounts (kb_id) WHERE deleted_at IS NULL;

-- 3. 知识文档主表（kb_documents）
CREATE TABLE IF NOT EXISTS kb_documents (
  id                     TEXT PRIMARY KEY,
  tenant_id              TEXT NOT NULL,
  kb_id                  TEXT NOT NULL,
  title                  TEXT NOT NULL,
  source_type            TEXT NOT NULL,
  source_channel         TEXT NOT NULL DEFAULT 'manual_upload',
  storage_file_id        TEXT,
  original_file_name     TEXT,
  mime_type              TEXT,
  file_size_bytes        BIGINT NOT NULL DEFAULT 0,
  page_count             INTEGER NOT NULL DEFAULT 0,
  char_count             INTEGER NOT NULL DEFAULT 0,
  content_hash           TEXT,
  active_version         INTEGER NOT NULL DEFAULT 0,
  latest_version         INTEGER NOT NULL DEFAULT 1,
  status                 TEXT NOT NULL DEFAULT 'QUEUED',
  parsing_progress_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_code             TEXT,
  error_message          TEXT,
  moderation_reason_json JSONB,
  metadata_json          JSONB NOT NULL DEFAULT '{}'::jsonb,
  effective_from         TIMESTAMPTZ,
  expires_at             TIMESTAMPTZ,
  hit_count              BIGINT NOT NULL DEFAULT 0,
  last_hit_at            TIMESTAMPTZ,
  active_hold_id         TEXT,
  created_by             TEXT NOT NULL,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at             TIMESTAMPTZ
);

COMMENT ON TABLE kb_documents IS '知识库文档主表（支持多源入库、版本覆盖零停机与有效期治理，启用 FORCE RLS）';
COMMENT ON COLUMN kb_documents.id IS '知识文档主键 Branded ID（kbd_前缀）';
COMMENT ON COLUMN kb_documents.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_documents.kb_id IS '所属知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_documents.title IS '文档标题';
COMMENT ON COLUMN kb_documents.source_type IS '来源类型（FILE/IMAGE/PLAIN_TEXT/QA_SET）';
COMMENT ON COLUMN kb_documents.source_channel IS '入库渠道（manual_upload/a2ui_chat_ingest/hitl_writeback/zero_hit_convert）';
COMMENT ON COLUMN kb_documents.storage_file_id IS '关联 993 对象存储文件 ID（逻辑外键，纯文本与 Q&A 可空）';
COMMENT ON COLUMN kb_documents.original_file_name IS '原始文件名（可空）';
COMMENT ON COLUMN kb_documents.mime_type IS '原始文件 MIME 类型（可空）';
COMMENT ON COLUMN kb_documents.file_size_bytes IS '原始文件字节数';
COMMENT ON COLUMN kb_documents.page_count IS '文档页数或估算页数';
COMMENT ON COLUMN kb_documents.char_count IS '文档正文总字符数';
COMMENT ON COLUMN kb_documents.content_hash IS '内容 SHA-256 指纹（用于同库防重复入库）';
COMMENT ON COLUMN kb_documents.active_version IS '当前线上检索生效版本号（0 表示尚未首次就绪）';
COMMENT ON COLUMN kb_documents.latest_version IS '最新提交构建版本号（覆盖上传时递增）';
COMMENT ON COLUMN kb_documents.status IS '处理状态（QUEUED/PARSING/MODERATION/EMBEDDING/READY/REJECTED_UNSAFE/FAILED）';
COMMENT ON COLUMN kb_documents.parsing_progress_json IS '分阶段解析进度摘要 JSONB';
COMMENT ON COLUMN kb_documents.error_code IS '失败归一化错误码（可空）';
COMMENT ON COLUMN kb_documents.error_message IS '失败脱敏中文摘要（可空）';
COMMENT ON COLUMN kb_documents.moderation_reason_json IS '安全审核驳回脱敏原因 JSONB（可空）';
COMMENT ON COLUMN kb_documents.metadata_json IS '文档扩展元数据 JSONB';
COMMENT ON COLUMN kb_documents.effective_from IS '知识生效时间（UTC，空表示立即生效）';
COMMENT ON COLUMN kb_documents.expires_at IS '知识失效时间（UTC，空表示永久有效）';
COMMENT ON COLUMN kb_documents.hit_count IS '累计检索命中次数';
COMMENT ON COLUMN kb_documents.last_hit_at IS '最近一次检索命中时间（UTC）';
COMMENT ON COLUMN kb_documents.active_hold_id IS '当前在途 kb.ingest 预冻结单 ID（逻辑外键，可空）';
COMMENT ON COLUMN kb_documents.created_by IS '创建人用户 ID（逻辑外键）';
COMMENT ON COLUMN kb_documents.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN kb_documents.updated_at IS '最后更新时间（UTC）';
COMMENT ON COLUMN kb_documents.deleted_at IS '软删除时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_kb_docs_tenant_kb_status
  ON kb_documents (tenant_id, kb_id, status) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_docs_tenant_kb_hash
  ON kb_documents (tenant_id, kb_id, content_hash) WHERE deleted_at IS NULL AND content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_kb_docs_tenant_status_updated
  ON kb_documents (tenant_id, status, updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_docs_storage_file
  ON kb_documents (tenant_id, storage_file_id) WHERE storage_file_id IS NOT NULL;

-- 4. 知识父切片表（kb_parent_chunks）
CREATE TABLE IF NOT EXISTS kb_parent_chunks (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  kb_id                TEXT NOT NULL,
  document_id          TEXT NOT NULL,
  doc_version          INTEGER NOT NULL DEFAULT 1,
  chunk_index          INTEGER NOT NULL,
  chunk_type           TEXT NOT NULL,
  section_path         TEXT[] NOT NULL DEFAULT '{}',
  page_start           INTEGER,
  page_end             INTEGER,
  content              TEXT NOT NULL,
  qa_question          TEXT,
  qa_similar_questions TEXT[] NOT NULL DEFAULT '{}',
  qa_answer            TEXT,
  metadata_json        JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  effective_from       TIMESTAMPTZ,
  expires_at           TIMESTAMPTZ,
  hit_count            BIGINT NOT NULL DEFAULT 0,
  last_hit_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at           TIMESTAMPTZ
);

COMMENT ON TABLE kb_parent_chunks IS '知识库父切片表（承接完整语境、原子表格与结构化 Q&A，检索命中子块后向上归并返回）';
COMMENT ON COLUMN kb_parent_chunks.id IS '父切片主键 Branded ID（kbp_前缀）';
COMMENT ON COLUMN kb_parent_chunks.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_parent_chunks.kb_id IS '所属知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_parent_chunks.document_id IS '所属文档 ID（逻辑外键）';
COMMENT ON COLUMN kb_parent_chunks.doc_version IS '所属文档版本号';
COMMENT ON COLUMN kb_parent_chunks.chunk_index IS '文档内父切片顺序号';
COMMENT ON COLUMN kb_parent_chunks.chunk_type IS '切片类型（TEXT/TABLE/IMAGE_DESC/QA）';
COMMENT ON COLUMN kb_parent_chunks.section_path IS '章节标题面包屑路径数组';
COMMENT ON COLUMN kb_parent_chunks.page_start IS '起始页码（可空）';
COMMENT ON COLUMN kb_parent_chunks.page_end IS '结束页码（可空）';
COMMENT ON COLUMN kb_parent_chunks.content IS '父切片完整正文内容';
COMMENT ON COLUMN kb_parent_chunks.qa_question IS '结构化 Q&A 标准问（非 QA 类型可空）';
COMMENT ON COLUMN kb_parent_chunks.qa_similar_questions IS '结构化 Q&A 相似问列表';
COMMENT ON COLUMN kb_parent_chunks.qa_answer IS '结构化 Q&A 标准答（非 QA 类型可空）';
COMMENT ON COLUMN kb_parent_chunks.metadata_json IS '切片级扩展元数据 JSONB';
COMMENT ON COLUMN kb_parent_chunks.is_enabled IS '是否启用参与检索';
COMMENT ON COLUMN kb_parent_chunks.effective_from IS '切片级生效时间（UTC，空表示跟随文档）';
COMMENT ON COLUMN kb_parent_chunks.expires_at IS '切片级失效时间（UTC，空表示跟随文档）';
COMMENT ON COLUMN kb_parent_chunks.hit_count IS '累计检索命中次数';
COMMENT ON COLUMN kb_parent_chunks.last_hit_at IS '最近命中时间（UTC）';
COMMENT ON COLUMN kb_parent_chunks.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN kb_parent_chunks.updated_at IS '最后更新时间（UTC）';
COMMENT ON COLUMN kb_parent_chunks.deleted_at IS '软删除时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_kb_parent_chunks_doc_ver
  ON kb_parent_chunks (tenant_id, document_id, doc_version, chunk_index) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_parent_chunks_kb_enabled
  ON kb_parent_chunks (tenant_id, kb_id, is_enabled) WHERE deleted_at IS NULL;

-- 5. 知识子切片表（kb_child_chunks）
CREATE TABLE IF NOT EXISTS kb_child_chunks (
  id              TEXT PRIMARY KEY,
  tenant_id       TEXT NOT NULL,
  kb_id           TEXT NOT NULL,
  document_id     TEXT NOT NULL,
  parent_chunk_id TEXT NOT NULL,
  doc_version     INTEGER NOT NULL DEFAULT 1,
  chunk_index     INTEGER NOT NULL,
  chunk_type      TEXT NOT NULL,
  section_path    TEXT[] NOT NULL DEFAULT '{}',
  page_no         INTEGER,
  content         TEXT NOT NULL,
  search_tokens   TSVECTOR NOT NULL,
  is_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  effective_from  TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ,
  hit_count       BIGINT NOT NULL DEFAULT 0,
  last_hit_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at      TIMESTAMPTZ
);

COMMENT ON TABLE kb_child_chunks IS '知识库子切片表（高精度向量与全文检索粒度，命中后归并至父块）';
COMMENT ON COLUMN kb_child_chunks.id IS '子切片主键 Branded ID（kbc_前缀）';
COMMENT ON COLUMN kb_child_chunks.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_child_chunks.kb_id IS '所属知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_child_chunks.document_id IS '所属文档 ID（逻辑外键）';
COMMENT ON COLUMN kb_child_chunks.parent_chunk_id IS '所属父切片 ID（逻辑外键）';
COMMENT ON COLUMN kb_child_chunks.doc_version IS '所属文档版本号';
COMMENT ON COLUMN kb_child_chunks.chunk_index IS '父块内子切片顺序号';
COMMENT ON COLUMN kb_child_chunks.chunk_type IS '切片类型（TEXT/TABLE/IMAGE_DESC/QA）';
COMMENT ON COLUMN kb_child_chunks.section_path IS '章节面包屑路径数组';
COMMENT ON COLUMN kb_child_chunks.page_no IS '所在页码（可空）';
COMMENT ON COLUMN kb_child_chunks.content IS '子切片正文（含前置面包屑/表头）';
COMMENT ON COLUMN kb_child_chunks.search_tokens IS '应用层 @node-rs/jieba 分词生成的 PG tsvector 全文检索向量';
COMMENT ON COLUMN kb_child_chunks.is_enabled IS '是否启用参与检索';
COMMENT ON COLUMN kb_child_chunks.effective_from IS '子切片生效时间（UTC）';
COMMENT ON COLUMN kb_child_chunks.expires_at IS '子切片失效时间（UTC）';
COMMENT ON COLUMN kb_child_chunks.hit_count IS '累计命中次数';
COMMENT ON COLUMN kb_child_chunks.last_hit_at IS '最近命中时间（UTC）';
COMMENT ON COLUMN kb_child_chunks.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN kb_child_chunks.updated_at IS '最后更新时间（UTC）';
COMMENT ON COLUMN kb_child_chunks.deleted_at IS '软删除时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_kb_child_chunks_fts
  ON kb_child_chunks USING GIN (search_tokens);
CREATE INDEX IF NOT EXISTS idx_kb_child_chunks_active_lookup
  ON kb_child_chunks (tenant_id, kb_id, is_enabled, effective_from, expires_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_child_chunks_doc_ver
  ON kb_child_chunks (tenant_id, document_id, doc_version);
CREATE INDEX IF NOT EXISTS idx_kb_child_chunks_parent
  ON kb_child_chunks (tenant_id, parent_chunk_id);

-- 6. 多版本子块向量表（kb_chunk_vectors）
CREATE TABLE IF NOT EXISTS kb_chunk_vectors (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  kb_id                TEXT NOT NULL,
  document_id          TEXT NOT NULL,
  child_chunk_id       TEXT NOT NULL,
  doc_version          INTEGER NOT NULL DEFAULT 1,
  index_version        INTEGER NOT NULL DEFAULT 1,
  embedding_model_key  TEXT NOT NULL,
  embedding_dimensions INTEGER NOT NULL,
  embedding            VECTOR NOT NULL,
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE kb_chunk_vectors IS '知识库子块多版本向量表（支持任意维度模型升级 Re-index 双版本平滑重建与原子切换）';
COMMENT ON COLUMN kb_chunk_vectors.id IS '向量记录主键 Branded ID（kbv_前缀）';
COMMENT ON COLUMN kb_chunk_vectors.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_vectors.kb_id IS '所属知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_vectors.document_id IS '所属文档 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_vectors.child_chunk_id IS '关联子切片 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_vectors.doc_version IS '所属文档版本号';
COMMENT ON COLUMN kb_chunk_vectors.index_version IS '向量索引版本号（对齐 knowledge_bases.active_index_version）';
COMMENT ON COLUMN kb_chunk_vectors.embedding_model_key IS '生成该向量的 Embedding 模型键';
COMMENT ON COLUMN kb_chunk_vectors.embedding_dimensions IS '向量维度（1024/1536 等）';
COMMENT ON COLUMN kb_chunk_vectors.embedding IS 'pgvector 无固定维度向量列';
COMMENT ON COLUMN kb_chunk_vectors.is_active IS '是否处于活跃可检索态（与子块启用/软删状态同步）';
COMMENT ON COLUMN kb_chunk_vectors.created_at IS '创建时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_chunk_vectors_child_idxver
  ON kb_chunk_vectors (tenant_id, child_chunk_id, index_version);
CREATE INDEX IF NOT EXISTS idx_kb_chunk_vectors_kb_ver
  ON kb_chunk_vectors (tenant_id, kb_id, index_version) WHERE is_active = TRUE;
CREATE INDEX IF NOT EXISTS idx_kb_chunk_vectors_doc_ver
  ON kb_chunk_vectors (tenant_id, document_id, doc_version);

-- 主流维度局部表达式 HNSW 索引（兼顾多维度演进与高召回性能）
CREATE INDEX IF NOT EXISTS idx_kb_chunk_vectors_hnsw_1024
  ON kb_chunk_vectors USING hnsw ((embedding::vector(1024)) vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE is_active = TRUE AND embedding_dimensions = 1024;

CREATE INDEX IF NOT EXISTS idx_kb_chunk_vectors_hnsw_1536
  ON kb_chunk_vectors USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
  WITH (m = 16, ef_construction = 64)
  WHERE is_active = TRUE AND embedding_dimensions = 1536;

-- 7. 切片关联多模态资产表（kb_chunk_assets）
CREATE TABLE IF NOT EXISTS kb_chunk_assets (
  id                 TEXT PRIMARY KEY,
  tenant_id          TEXT NOT NULL,
  kb_id              TEXT NOT NULL,
  document_id        TEXT NOT NULL,
  parent_chunk_id    TEXT NOT NULL,
  doc_version        INTEGER NOT NULL DEFAULT 1,
  media_type         TEXT NOT NULL DEFAULT 'IMAGE',
  storage_file_id    TEXT NOT NULL,
  page_no            INTEGER,
  caption            TEXT,
  vlm_description    TEXT,
  time_range_ms_json JSONB,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at         TIMESTAMPTZ
);

COMMENT ON TABLE kb_chunk_assets IS '知识切片关联多模态媒体资产表（一期支持 IMAGE，预留 AUDIO/VIDEO）';
COMMENT ON COLUMN kb_chunk_assets.id IS '资产主键 Branded ID（kba_前缀）';
COMMENT ON COLUMN kb_chunk_assets.tenant_id IS '归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_assets.kb_id IS '所属知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_assets.document_id IS '所属文档 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_assets.parent_chunk_id IS '所属父切片 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_assets.doc_version IS '所属文档版本号';
COMMENT ON COLUMN kb_chunk_assets.media_type IS '媒体类型（IMAGE，预留 AUDIO/VIDEO）';
COMMENT ON COLUMN kb_chunk_assets.storage_file_id IS '关联 993 对象存储文件 ID（逻辑外键）';
COMMENT ON COLUMN kb_chunk_assets.page_no IS '所在页码（可空）';
COMMENT ON COLUMN kb_chunk_assets.caption IS '图注或原图标题（可空）';
COMMENT ON COLUMN kb_chunk_assets.vlm_description IS 'VLM 生成的中文画面语义描述（可空）';
COMMENT ON COLUMN kb_chunk_assets.time_range_ms_json IS '二期音视频时间区间 JSONB（可空）';
COMMENT ON COLUMN kb_chunk_assets.sort_order IS '父切片内媒体排序号';
COMMENT ON COLUMN kb_chunk_assets.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN kb_chunk_assets.deleted_at IS '软删除时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_kb_chunk_assets_parent
  ON kb_chunk_assets (tenant_id, parent_chunk_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_kb_chunk_assets_doc_ver
  ON kb_chunk_assets (tenant_id, document_id, doc_version);
CREATE INDEX IF NOT EXISTS idx_kb_chunk_assets_file
  ON kb_chunk_assets (tenant_id, storage_file_id);

-- 8. 知识库向量重建任务表（kb_reindex_jobs）
CREATE TABLE IF NOT EXISTS kb_reindex_jobs (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL,
  kb_id                TEXT NOT NULL,
  from_index_version   INTEGER NOT NULL,
  target_index_version INTEGER NOT NULL,
  from_model_key       TEXT NOT NULL,
  target_model_key     TEXT NOT NULL,
  target_dimensions    INTEGER NOT NULL,
  billing_owner        TEXT NOT NULL DEFAULT 'PLATFORM',
  status               TEXT NOT NULL DEFAULT 'QUEUED',
  total_chunks         INTEGER NOT NULL DEFAULT 0,
  processed_chunks     INTEGER NOT NULL DEFAULT 0,
  error_message        TEXT,
  triggered_by         TEXT NOT NULL,
  started_at           TIMESTAMPTZ,
  completed_at         TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE kb_reindex_jobs IS '知识库 Embedding 模型/维度升级 Re-index 任务表（同库并发互斥）';
COMMENT ON COLUMN kb_reindex_jobs.id IS '重建任务主键 Branded ID（kbr_前缀）';
COMMENT ON COLUMN kb_reindex_jobs.tenant_id IS '目标知识库归属租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_reindex_jobs.kb_id IS '目标知识库 ID（逻辑外键）';
COMMENT ON COLUMN kb_reindex_jobs.from_index_version IS '重建前生效索引版本号';
COMMENT ON COLUMN kb_reindex_jobs.target_index_version IS '目标新索引版本号';
COMMENT ON COLUMN kb_reindex_jobs.from_model_key IS '原 Embedding 模型键';
COMMENT ON COLUMN kb_reindex_jobs.target_model_key IS '目标 Embedding 模型键';
COMMENT ON COLUMN kb_reindex_jobs.target_dimensions IS '目标向量维度';
COMMENT ON COLUMN kb_reindex_jobs.billing_owner IS '计费归属（PLATFORM 平台升级免扣租户积分 / TENANT）';
COMMENT ON COLUMN kb_reindex_jobs.status IS '任务状态（QUEUED/RUNNING/COMPLETED/FAILED）';
COMMENT ON COLUMN kb_reindex_jobs.total_chunks IS '需重建子切片总数';
COMMENT ON COLUMN kb_reindex_jobs.processed_chunks IS '已处理子切片数量';
COMMENT ON COLUMN kb_reindex_jobs.error_message IS '失败脱敏原因（可空）';
COMMENT ON COLUMN kb_reindex_jobs.triggered_by IS '触发人用户 ID（逻辑外键）';
COMMENT ON COLUMN kb_reindex_jobs.started_at IS '开始执行时间（UTC）';
COMMENT ON COLUMN kb_reindex_jobs.completed_at IS '完成或失败时间（UTC）';
COMMENT ON COLUMN kb_reindex_jobs.created_at IS '创建时间（UTC）';
COMMENT ON COLUMN kb_reindex_jobs.updated_at IS '最后更新时间（UTC）';

CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_reindex_jobs_active
  ON kb_reindex_jobs (tenant_id, kb_id) WHERE status IN ('QUEUED', 'RUNNING');
CREATE INDEX IF NOT EXISTS idx_kb_reindex_jobs_kb_created
  ON kb_reindex_jobs (tenant_id, kb_id, created_at DESC);

-- 9. 知识库轻量检索观测日志表（kb_search_logs）
CREATE TABLE IF NOT EXISTS kb_search_logs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL,
  store_id      TEXT,
  caller_source TEXT NOT NULL,
  kb_ids        TEXT[] NOT NULL DEFAULT '{}',
  query_summary TEXT NOT NULL,
  top_score_bps INTEGER NOT NULL DEFAULT 0,
  hit_count     INTEGER NOT NULL DEFAULT 0,
  is_zero_hit   BOOLEAN NOT NULL DEFAULT FALSE,
  hit_doc_ids   TEXT[] NOT NULL DEFAULT '{}',
  hit_chunk_ids TEXT[] NOT NULL DEFAULT '{}',
  latency_ms    INTEGER NOT NULL DEFAULT 0,
  trace_id      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE kb_search_logs IS '知识库轻量检索观测日志表（保留 30 天滚动清理，支撑零命中分析与延迟观测）';
COMMENT ON COLUMN kb_search_logs.id IS '检索日志主键 Branded ID（kbl_前缀）';
COMMENT ON COLUMN kb_search_logs.tenant_id IS '发起检索的租户 ID（逻辑外键）';
COMMENT ON COLUMN kb_search_logs.store_id IS '发起检索的门店 ID（逻辑外键，可空）';
COMMENT ON COLUMN kb_search_logs.caller_source IS '调用来源（agent_chat/wecom_cs/content_factory/sandbox/api）';
COMMENT ON COLUMN kb_search_logs.kb_ids IS '本次检索覆盖的知识库 ID 列表';
COMMENT ON COLUMN kb_search_logs.query_summary IS '脱敏截断后的查询摘要（不超过 200 字）';
COMMENT ON COLUMN kb_search_logs.top_score_bps IS 'Top-1 命中得分万分比（0~10000）';
COMMENT ON COLUMN kb_search_logs.hit_count IS '返回命中条数';
COMMENT ON COLUMN kb_search_logs.is_zero_hit IS '是否为零命中查询';
COMMENT ON COLUMN kb_search_logs.hit_doc_ids IS '命中的文档 ID 列表';
COMMENT ON COLUMN kb_search_logs.hit_chunk_ids IS '命中的父切片 ID 列表';
COMMENT ON COLUMN kb_search_logs.latency_ms IS '端到端检索耗时（毫秒）';
COMMENT ON COLUMN kb_search_logs.trace_id IS '全链路追踪 ID';
COMMENT ON COLUMN kb_search_logs.created_at IS '记录时间（UTC）';

CREATE INDEX IF NOT EXISTS idx_kb_search_logs_tenant_created
  ON kb_search_logs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_search_logs_zero_hit
  ON kb_search_logs (tenant_id, is_zero_hit, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_kb_search_logs_created_purge
  ON kb_search_logs (created_at);

-- 10. 全量 9 张表统一启用 FORCE RLS 与 lingshu_app 授权
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'knowledge_bases',
    'kb_tenant_mounts',
    'kb_documents',
    'kb_parent_chunks',
    'kb_child_chunks',
    'kb_chunk_vectors',
    'kb_chunk_assets',
    'kb_reindex_jobs',
    'kb_search_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I', tbl);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation_policy ON %I
        USING (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
        WITH CHECK (
          current_setting('app.is_platform_admin', true) = 'true'
          OR tenant_id = current_setting('app.current_tenant_id', true)
        )
    $p$, tbl);

    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lingshu_app') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO lingshu_app', tbl);
    END IF;
  END LOOP;
END $$;
