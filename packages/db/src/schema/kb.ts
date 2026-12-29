import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type {
  KbAssetMediaType,
  KbBizScopeCategory,
  KbChunkType,
  KbDocumentStatus,
  KbMetadata,
  KbMountSource,
  KbReindexBillingOwner,
  KbReindexStatus,
  KbScope,
  KbSearchCallerSource,
  KbSourceChannel,
  KbSourceType,
  KbStatus,
  KbUnmountReason,
  TenantIndustry,
} from '@lingshu/shared';

const tsvectorColumn = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'tsvector';
  },
});

export const pgVectorColumn = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return 'vector';
  },
  toDriver(value: number[]): string {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string): number[] {
    return value
      .replace(/^\[|\]$/g, '')
      .split(',')
      .filter(Boolean)
      .map(Number);
  },
});

/** 1. 知识库主表 */
export const knowledgeBases = pgTable('knowledge_bases', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  name: text('name').notNull(),
  description: text('description'),
  scope: text('scope').$type<KbScope>().notNull().default('TENANT_GLOBAL'),
  icon: text('icon'),
  industry: text('industry').$type<TenantIndustry | null>(),
  bizScope: text('biz_scope').$type<KbBizScopeCategory>().notNull().default('general'),
  status: text('status').$type<KbStatus>().notNull().default('ACTIVE'),
  metadataJson: jsonb('metadata_json').$type<KbMetadata>().notNull().default({}),
  embeddingModelKey: text('embedding_model_key').notNull().default('embedding.default'),
  embeddingDimensions: integer('embedding_dimensions').notNull().default(1024),
  activeIndexVersion: integer('active_index_version').notNull().default(1),
  chunkingConfigJson: jsonb('chunking_config_json').$type<Record<string, unknown>>().notNull().default({}),
  retrievalConfigJson: jsonb('retrieval_config_json').$type<Record<string, unknown>>().notNull().default({}),
  docCount: integer('doc_count').notNull().default(0),
  chunkCount: integer('chunk_count').notNull().default(0),
  storageBytes: bigint('storage_bytes', { mode: 'number' }).notNull().default(0),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 2. 租户挂载平台官方行业知识库关系表 */
export const kbTenantMounts = pgTable('kb_tenant_mounts', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  mountedBy: text('mounted_by').notNull(),
  mountSource: text('mount_source').$type<KbMountSource>().notNull().default('USER_MANUAL'),
  unmountReason: text('unmount_reason').$type<KbUnmountReason | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 3. 知识文档主表 */
export const kbDocuments = pgTable('kb_documents', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  title: text('title').notNull(),
  sourceType: text('source_type').$type<KbSourceType>().notNull(),
  sourceChannel: text('source_channel').$type<KbSourceChannel>().notNull().default('manual_upload'),
  storageFileId: text('storage_file_id'),
  originalFileName: text('original_file_name'),
  mimeType: text('mime_type'),
  fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull().default(0),
  pageCount: integer('page_count').notNull().default(0),
  charCount: integer('char_count').notNull().default(0),
  contentHash: text('content_hash'),
  activeVersion: integer('active_version').notNull().default(0),
  latestVersion: integer('latest_version').notNull().default(1),
  status: text('status').$type<KbDocumentStatus>().notNull().default('QUEUED'),
  parsingProgressJson: jsonb('parsing_progress_json').$type<Record<string, unknown>>().notNull().default({}),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  moderationReasonJson: jsonb('moderation_reason_json').$type<Record<string, unknown> | null>(),
  metadataJson: jsonb('metadata_json').$type<KbMetadata>().notNull().default({}),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  hitCount: bigint('hit_count', { mode: 'number' }).notNull().default(0),
  lastHitAt: timestamp('last_hit_at', { withTimezone: true }),
  activeHoldId: text('active_hold_id'),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 4. 知识父切片表 */
export const kbParentChunks = pgTable('kb_parent_chunks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  documentId: text('document_id').notNull(),
  docVersion: integer('doc_version').notNull().default(1),
  chunkIndex: integer('chunk_index').notNull(),
  chunkType: text('chunk_type').$type<KbChunkType>().notNull(),
  sectionPath: text('section_path').array().notNull().default([]),
  pageStart: integer('page_start'),
  pageEnd: integer('page_end'),
  content: text('content').notNull(),
  qaQuestion: text('qa_question'),
  qaSimilarQuestions: text('qa_similar_questions').array().notNull().default([]),
  qaAnswer: text('qa_answer'),
  metadataJson: jsonb('metadata_json').$type<KbMetadata>().notNull().default({}),
  isEnabled: boolean('is_enabled').notNull().default(true),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  hitCount: bigint('hit_count', { mode: 'number' }).notNull().default(0),
  lastHitAt: timestamp('last_hit_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 5. 知识子切片表 */
export const kbChildChunks = pgTable('kb_child_chunks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  documentId: text('document_id').notNull(),
  parentChunkId: text('parent_chunk_id').notNull(),
  docVersion: integer('doc_version').notNull().default(1),
  chunkIndex: integer('chunk_index').notNull(),
  chunkType: text('chunk_type').$type<KbChunkType>().notNull(),
  sectionPath: text('section_path').array().notNull().default([]),
  pageNo: integer('page_no'),
  content: text('content').notNull(),
  searchTokens: tsvectorColumn('search_tokens').notNull(),
  isEnabled: boolean('is_enabled').notNull().default(true),
  effectiveFrom: timestamp('effective_from', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  hitCount: bigint('hit_count', { mode: 'number' }).notNull().default(0),
  lastHitAt: timestamp('last_hit_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 6. 多版本子块向量表 */
export const kbChunkVectors = pgTable('kb_chunk_vectors', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  documentId: text('document_id').notNull(),
  childChunkId: text('child_chunk_id').notNull(),
  docVersion: integer('doc_version').notNull().default(1),
  indexVersion: integer('index_version').notNull().default(1),
  embeddingModelKey: text('embedding_model_key').notNull(),
  embeddingDimensions: integer('embedding_dimensions').notNull(),
  embedding: pgVectorColumn('embedding').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 7. 切片关联多模态资产表 */
export const kbChunkAssets = pgTable('kb_chunk_assets', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  documentId: text('document_id').notNull(),
  parentChunkId: text('parent_chunk_id').notNull(),
  docVersion: integer('doc_version').notNull().default(1),
  mediaType: text('media_type').$type<KbAssetMediaType>().notNull().default('IMAGE'),
  storageFileId: text('storage_file_id').notNull(),
  pageNo: integer('page_no'),
  caption: text('caption'),
  vlmDescription: text('vlm_description'),
  timeRangeMsJson: jsonb('time_range_ms_json').$type<Record<string, unknown> | null>(),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

/** 8. 知识库向量重建任务表 */
export const kbReindexJobs = pgTable('kb_reindex_jobs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  kbId: text('kb_id').notNull(),
  fromIndexVersion: integer('from_index_version').notNull(),
  targetIndexVersion: integer('target_index_version').notNull(),
  fromModelKey: text('from_model_key').notNull(),
  targetModelKey: text('target_model_key').notNull(),
  targetDimensions: integer('target_dimensions').notNull(),
  billingOwner: text('billing_owner').$type<KbReindexBillingOwner>().notNull().default('PLATFORM'),
  status: text('status').$type<KbReindexStatus>().notNull().default('QUEUED'),
  totalChunks: integer('total_chunks').notNull().default(0),
  processedChunks: integer('processed_chunks').notNull().default(0),
  errorMessage: text('error_message'),
  triggeredBy: text('triggered_by').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 9. 知识库轻量检索观测日志表 */
export const kbSearchLogs = pgTable('kb_search_logs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  callerSource: text('caller_source').$type<KbSearchCallerSource>().notNull(),
  kbIds: text('kb_ids').array().notNull().default([]),
  querySummary: text('query_summary').notNull(),
  topScoreBps: integer('top_score_bps').notNull().default(0),
  hitCount: integer('hit_count').notNull().default(0),
  isZeroHit: boolean('is_zero_hit').notNull().default(false),
  hitDocIds: text('hit_doc_ids').array().notNull().default([]),
  hitChunkIds: text('hit_chunk_ids').array().notNull().default([]),
  latencyMs: integer('latency_ms').notNull().default(0),
  traceId: text('trace_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type KnowledgeBaseRow = typeof knowledgeBases.$inferSelect;
export type KbTenantMountRow = typeof kbTenantMounts.$inferSelect;
export type KbDocumentRow = typeof kbDocuments.$inferSelect;
export type KbParentChunkRow = typeof kbParentChunks.$inferSelect;
export type KbChildChunkRow = typeof kbChildChunks.$inferSelect;
export type KbChunkVectorRow = typeof kbChunkVectors.$inferSelect;
export type KbChunkAssetRow = typeof kbChunkAssets.$inferSelect;
export type KbReindexJobRow = typeof kbReindexJobs.$inferSelect;
export type KbSearchLogRow = typeof kbSearchLogs.$inferSelect;
