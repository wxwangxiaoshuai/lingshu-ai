import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type { StorageAccessLevel, StorageFileStatus, StorageProviderCode } from '@lingshu/shared';

/**
 * 通用对象存储文件元数据表（业务无关，多租户物理隔离）
 * 硬约束：严禁物理外键；启用 FORCE ROW LEVEL SECURITY
 */
export const storageFiles = pgTable(
  'storage_files',
  {
    /** 文件主键 Branded ID（file_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 业务域标识（如 kyb / kb / assets） */
    bizDomain: text('biz_domain').notNull(),
    /** 业务场景标识（如 business_license / supplement_doc） */
    bizScene: text('biz_scene').notNull(),
    /** 存储厂商编码 */
    providerCode: text('provider_code').$type<StorageProviderCode>().notNull().default('TENCENT_COS'),
    /** 存储桶名称 */
    bucketName: text('bucket_name').notNull(),
    /** 租户隔离对象键 */
    objectKey: text('object_key').notNull(),
    /** 原始文件名 */
    originalFileName: text('original_file_name').notNull(),
    /** 声明 MIME 类型 */
    declaredMimeType: text('declared_mime_type').notNull(),
    /** 声明字节数 */
    declaredSizeBytes: bigint('declared_size_bytes', { mode: 'number' }).notNull(),
    /** headObject 核验真实 MIME */
    actualMimeType: text('actual_mime_type'),
    /** headObject 核验真实字节数 */
    actualSizeBytes: bigint('actual_size_bytes', { mode: 'number' }),
    /** 云端 ETag */
    etag: text('etag'),
    /** 访问级别：PRIVATE / PUBLIC_READ */
    accessLevel: text('access_level').$type<StorageAccessLevel>().notNull().default('PRIVATE'),
    /** 生命周期状态：PENDING / CONFIRMED / EXPIRED / DELETED */
    status: text('status').$type<StorageFileStatus>().notNull().default('PENDING'),
    /** 租户内预签名幂等键 */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 发起上传用户 ID */
    originStoreId:text('origin_store_id'),
    sourceReleasedAt:timestamp('source_released_at',{withTimezone:true}),
    uploadedBy: text('uploaded_by').notNull(),
    /** 预签名过期时间（UTC） */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** 确认完成时间（UTC） */
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    /** 逻辑删除时间（UTC） */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /** 云端物理清理时间（UTC） */
    purgedAt: timestamp('purged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_storage_files_origin_store').on(t.tenantId,t.originStoreId),
    uniqueIndex('uq_storage_files_tenant_idem').on(t.tenantId, t.idempotencyKey),
    uniqueIndex('uq_storage_files_object').on(t.providerCode, t.bucketName, t.objectKey),
    index('idx_storage_files_tenant_status_expires').on(t.tenantId, t.status, t.expiresAt),
    index('idx_storage_files_sweep_pending').on(t.status, t.expiresAt).where(sql`${t.status} = 'PENDING'`),
    index('idx_storage_files_sweep_deleted')
      .on(t.status, t.purgedAt)
      .where(sql`${t.status} = 'DELETED' AND ${t.purgedAt} IS NULL`),
  ],
);

/** 解析来源枚举 */
export type FileParseSource = 'local_extract' | 'bridge_asr' | 'bridge_ocr' | 'bridge_vision';

/**
 * 文件多模态解析结果持久化缓存表（供 BRIDGE 桥接与本地超长文档提取跨会话复用，防重复扣费）
 * 硬约束：严禁物理外键；启用 FORCE ROW LEVEL SECURITY；正文直存 PG TOAST（安全截断上限 2MB）
 */
export const storageFileParseCaches = pgTable(
  'storage_file_parse_caches',
  {
    /** 主键：带前缀 fpc_ 的 ULID */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，FORCE RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 关联文件 ID（storage_files.id，逻辑外键） */
    fileId: text('file_id').notNull(),
    /** 解析模态：image | audio | document | video */
    modality: text('modality').notNull(),
    /** 桥接策略版本指纹（本地提取固定为 local_v1，策略变更自动不命中） */
    bridgeStrategyVersion: text('bridge_strategy_version').notNull(),
    /** 解析来源：local_extract | bridge_asr | bridge_ocr | bridge_vision */
    parseSource: text('parse_source').$type<FileParseSource>().notNull(),
    /** 解析正文（直存 PG TOAST，安全截断上限 2MB） */
    parsedText: text('parsed_text').notNull(),
    /** 解析正文原文总字符数（超 2MB 截断时保留原值） */
    charCount: integer('char_count').notNull(),
    /** 音频实际时长（毫秒，可空） */
    durationMs: integer('duration_ms'),
    /** 文档总页数（可空） */
    pageCount: integer('page_count'),
    /** 前段摘要（<=600 字，供超长文档指针注入） */
    summaryPreview: text('summary_preview').notNull(),
    /** 创建时间（UTC） */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** 更新时间（UTC） */
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_file_parse_cache_tenant_file_ver').on(t.tenantId, t.fileId, t.bridgeStrategyVersion),
    index('idx_file_parse_cache_tenant_file').on(t.tenantId, t.fileId),
  ],
);
