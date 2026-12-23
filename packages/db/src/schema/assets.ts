import { bigint, boolean, integer, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core';
import type { AssetComplianceStatus, AssetMediaType, AssetScope, AssetShotRole, AssetSource, AssetStatus, AssetUnderstandStatus, BrandAnchorSlot } from '@lingshu/shared';
import { pgVectorColumn } from './kb.js';

/** 商家素材 */
export const mediaAssets = pgTable('media_assets', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  fileId: text('file_id').notNull(),
  source: text('source').$type<AssetSource>().notNull(),
  originKey: text('origin_key'),
  uploadedBy: text('uploaded_by').notNull(),
  scope: text('scope').$type<AssetScope>().notNull(),
  storeId: text('store_id'),
  status: text('status').$type<AssetStatus>().notNull(),
  trashUntil: timestamp('trash_until', { withTimezone: true }),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  fingerprint: text('fingerprint').notNull(),
  mediaType: text('media_type').$type<AssetMediaType>().notNull(),
  mimeType: text('mime_type').notNull(),
  coverFileId: text('cover_file_id'),
  durationMs: integer('duration_ms'),
  width: integer('width'),
  height: integer('height'),
  aspectRatio: text('aspect_ratio'),
  hasAudio: boolean('has_audio').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  tags: text('tags').array().notNull(),
  semanticTags: text('semantic_tags').array().notNull(),
  shotRole: text('shot_role').$type<AssetShotRole>().notNull(),
  aiSummary:text('ai_summary'),
  ocrText:text('ocr_text'),
  transcript: text('transcript'),
  analysis: text('analysis').$type<AssetUnderstandStatus>().notNull(),
  mediaComplete: boolean('media_complete').notNull(),
  visualLight: text('visual_light').$type<AssetComplianceStatus>().notNull(),
  textLight: text('text_light').$type<AssetComplianceStatus>().notNull(),
  light: text('light').$type<AssetComplianceStatus>().notNull(),
  ruleVersion: text('rule_version'),
  embedding: pgVectorColumn('embedding'),
  modelVersion: text('model_version'),
  usageCount: bigint('usage_count', { mode: 'number' }).notNull(),
  leads: bigint('leads', { mode: 'number' }).notNull(),
  impressions: bigint('impressions', { mode: 'number' }).notNull(),
  currentAttempt: text('current_attempt'),
  revision: integer('revision').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 素材理解尝试 */
export const assetAttempts = pgTable('asset_attempts', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  assetId: text('asset_id').notNull(),
  inputRevision: integer('input_revision').notNull(),
  actorId: text('actor_id').notNull(),
  feeVersion: text('fee_version').notNull(),
  holdId: text('hold_id'),
  phase: text('phase').notNull(),
  epoch: integer('epoch').notNull(),
  dispatchGeneration: integer('dispatch_generation').notNull(),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  steps: jsonb('steps').notNull(),
  snapshot: jsonb('snapshot'),
  checksum: text('checksum'),
  breakdown: jsonb('breakdown'),
  consumptionId: text('consumption_id'),
  refundId: text('refund_id'),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 品牌视觉锚点 */
export const assetAnchors = pgTable('asset_anchors', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  assetId: text('asset_id').notNull(),
  scopeKey: text('scope_key').notNull(),
  slot: text('slot').$type<BrandAnchorSlot>().notNull(),
  position: integer('position').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 素材引用 */
export const assetRefs = pgTable('asset_refs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  assetId: text('asset_id').notNull(),
  refType: text('ref_type').notNull(),
  refId: text('ref_id').notNull(),
  displayName: text('display_name').notNull(),
  active: boolean('active').notNull(),
  sequence: bigint('sequence', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 素材账号发布记录 */
export const assetUsage = pgTable('asset_usage', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  assetId: text('asset_id').notNull(),
  platform: text('platform').notNull(),
  accountId: text('account_id').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
  usageCount: bigint('usage_count', { mode: 'number' }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 素材操作事件 */
export const assetEvents = pgTable('asset_events', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  actorId: text('actor_id').notNull(),
  digest: text('digest').notNull(),
  result: jsonb('result').notNull(),
  lineage: jsonb('lineage'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 上传确认候选对象 */
export const fileConfirmCandidates = pgTable('file_confirm_candidates', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  uploadId: text('upload_id').notNull(),
  generation: integer('generation').notNull(),
  status: text('status').notNull(),
  tempKey:text('temp_key').notNull(),
  sourceVersion: text('source_version').notNull(),
  objectKey: text('object_key').notNull(),
  coverKey: text('cover_key'),
  writeUntil: timestamp('write_until', { withTimezone: true }).notNull(),
  sweepAt: timestamp('sweep_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 文件保留引用 */
export const filePins = pgTable('file_pins', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  fileId: text('file_id').notNull(),
  domain: text('domain').notNull(),
  bizKey: text('biz_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 素材单作品绝对贡献明细（931 CHG-06 同事务幂等 UPSERT） */
export const assetWorkContributions = pgTable('asset_work_contributions', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  assetId: text('asset_id').notNull(),
  sourceType: text('source_type').notNull(),
  sourceObjectId: text('source_object_id').notNull(),
  impressions: bigint('impressions', { mode: 'number' }).notNull().default(0),
  leads: bigint('leads', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
