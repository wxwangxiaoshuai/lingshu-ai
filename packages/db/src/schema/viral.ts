import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type {
  LightVideoPath,
  ViralApprovalStatus,
  ViralComplianceStatus,
  ViralContentFormat,
  ViralDiffCheckStatus,
  ViralMetricsWindow,
  ViralMonitorStatus,
  ViralMonitorType,
  ViralPlatform,
  ViralPublishItemStatus,
  ViralRenderJobStatus,
  ViralSensitivity,
  ViralSourceType,
  ViralTaskStatus,
} from '@lingshu/shared';

/** 931 追爆对标与关键词监控配置 */
export const viralMonitors = pgTable('viral_monitors', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  monitorType: text('monitor_type').$type<ViralMonitorType>().notNull(),
  platform: text('platform').$type<ViralPlatform | null>(),
  targetValue: text('target_value').notNull(),
  displayName: text('display_name').notNull(),
  sensitivity: text('sensitivity').$type<ViralSensitivity>().notNull().default('STANDARD'),
  status: text('status').$type<ViralMonitorStatus>().notNull().default('ACTIVE'),
  lastSweptAt: timestamp('last_swept_at', { withTimezone: true }),
  createdBy: text('created_by').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 爆款雷达发现条目 */
export const viralRadarItems = pgTable('viral_radar_items', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  monitorId: text('monitor_id'),
  sourceType: text('source_type').$type<ViralSourceType>().notNull(),
  platform: text('platform').$type<ViralPlatform>().notNull(),
  sourceUrl: text('source_url'),
  sourceExternalId: text('source_external_id'),
  canonicalDedupKey: text('canonical_dedup_key').notNull(),
  title: text('title').notNull(),
  authorName: text('author_name'),
  coverFileId: text('cover_file_id'),
  durationSec: integer('duration_sec'),
  imageCount: integer('image_count'),
  metricsJson: jsonb('metrics_json').$type<Record<string, unknown>>().notNull().default({}),
  highPotentialReason: text('high_potential_reason'),
  isHighPotential: boolean('is_high_potential').notNull().default(false),
  broadcastedAt: timestamp('broadcasted_at', { withTimezone: true }),
  recommendedFormat: text('recommended_format').$type<ViralContentFormat>().notNull().default('LIGHT_VIDEO'),
  status: text('status').$type<'NEW' | 'IGNORED' | 'CONVERTED'>().notNull().default('NEW'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 爆款基因库（允许 BRAND_SHARED store_id 为空） */
export const viralGenes = pgTable('viral_genes', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id'),
  scope: text('scope').$type<'BRAND_SHARED' | 'STORE_ONLY'>().notNull().default('STORE_ONLY'),
  name: text('name').notNull(),
  hookType: text('hook_type').notNull(),
  recommendedFormat: text('recommended_format').$type<ViralContentFormat>().notNull(),
  structureJson: jsonb('structure_json').$type<Record<string, unknown>>().notNull().default({}),
  previewAssetIdsJson: jsonb('preview_asset_ids_json').$type<string[]>().notNull().default([]),
  reuseCount: integer('reuse_count').notNull().default(0),
  totalLeadsAttributed: bigint('total_leads_attributed', { mode: 'number' }).notNull().default(0),
  totalDealsWon: bigint('total_deals_won', { mode: 'number' }).notNull().default(0),
  lastReusedAt: timestamp('last_reused_at', { withTimezone: true }),
  sourceTaskId: text('source_task_id'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 追爆任务主表 */
export const viralTasks = pgTable('viral_tasks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  sourceType: text('source_type').$type<ViralSourceType>().notNull(),
  radarItemId: text('radar_item_id'),
  geneId: text('gene_id'),
  title: text('title').notNull(),
  inputPayloadJson: jsonb('input_payload_json').$type<Record<string, unknown>>().notNull().default({}),
  deconstructJson: jsonb('deconstruct_json').$type<Record<string, unknown> | null>(),
  status: text('status').$type<ViralTaskStatus>().notNull().default('DECONSTRUCTING'),
  activeHoldId: text('active_hold_id'),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 追爆多平台差异化草稿 */
export const viralDrafts = pgTable('viral_drafts', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  taskId: text('task_id').notNull(),
  platform: text('platform').$type<ViralPlatform>().notNull(),
  contentFormat: text('content_format').$type<ViralContentFormat>().notNull(),
  version: integer('version').notNull().default(1),
  contentSnapshotHash: text('content_snapshot_hash').notNull(),
  title: text('title').notNull(),
  bodyText: text('body_text').notNull().default(''),
  sectionsJson: jsonb('sections_json')
    .$type<{ opening: string; body: string; cta: string }>()
    .notNull()
    .default({ opening: '', body: '', cta: '' }),
  hashtagsJson: jsonb('hashtags_json').$type<string[]>().notNull().default([]),
  scriptText: text('script_text').notNull().default(''),
  storyboardJson: jsonb('storyboard_json').$type<Array<Record<string, unknown>>>().notNull().default([]),
  videoPackJson: jsonb('video_pack_json').$type<Record<string, unknown>>().notNull().default({}),
  renderedVideoFileId: text('rendered_video_file_id'),
  renderedCoverFileId: text('rendered_cover_file_id'),
  renderedForVersion: integer('rendered_for_version'),
  attributionSourceObjectId: text('attribution_source_object_id').notNull(),
  attributionHookJson: jsonb('attribution_hook_json').$type<Record<string, unknown>>().notNull().default({}),
  complianceStatus: text('compliance_status').$type<ViralComplianceStatus>().notNull().default('PASS'),
  complianceResultJson: jsonb('compliance_result_json').$type<Record<string, unknown>>().notNull().default({}),
  diffCheckStatus: text('diff_check_status').$type<ViralDiffCheckStatus>().notNull().default('PASS'),
  diffSummary: text('diff_summary'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 追爆独立审批单 */
export const viralApprovals = pgTable('viral_approvals', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  taskId: text('task_id').notNull(),
  draftId: text('draft_id').notNull(),
  draftVersion: integer('draft_version').notNull(),
  platform: text('platform').$type<ViralPlatform>().notNull(),
  accountSlotId: text('account_slot_id').notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
  targetSnapshotHash: text('target_snapshot_hash').notNull(),
  requesterUserId: text('requester_user_id').notNull(),
  status: text('status').$type<ViralApprovalStatus>().notNull().default('PENDING'),
  decidedBy: text('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decisionNote: text('decision_note'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 分镜 TTS 音轨缓存（免重跑省分） */
export const viralAudioTracks = pgTable('viral_audio_tracks', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  audioHash: text('audio_hash').notNull(),
  voiceId: text('voice_id').notNull(),
  cosFileId: text('cos_file_id').notNull(),
  durationMs: integer('duration_ms').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 轻量短视频自动成片任务 */
export const viralRenderJobs = pgTable('viral_render_jobs', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  draftId: text('draft_id').notNull(),
  draftVersion: integer('draft_version').notNull(),
  lightVideoPath: text('light_video_path').$type<LightVideoPath>().notNull(),
  reusedTtsCount: integer('reused_tts_count').notNull().default(0),
  synthesizedTtsCount: integer('synthesized_tts_count').notNull().default(0),
  status: text('status').$type<ViralRenderJobStatus>().notNull().default('QUEUED'),
  holdId: text('hold_id'),
  settlementStatus: text('settlement_status').$type<'PENDING' | 'SETTLED' | 'RELEASED'>().notNull().default('PENDING'),
  settlementPayloadJson: jsonb('settlement_payload_json').$type<Record<string, unknown> | null>(),
  outputVideoFileId: text('output_video_file_id'),
  outputCoverFileId: text('output_cover_file_id'),
  durationMs: integer('duration_ms'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  idempotencyKey: text('idempotency_key'),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 追爆矩阵发布明细 */
export const viralPublishItems = pgTable('viral_publish_items', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  taskId: text('task_id').notNull(),
  draftId: text('draft_id').notNull(),
  draftVersion: integer('draft_version').notNull(),
  targetSnapshotHash: text('target_snapshot_hash').notNull(),
  approvalId: text('approval_id'),
  platform: text('platform').$type<ViralPlatform>().notNull(),
  accountSlotId: text('account_slot_id').notNull(),
  accountDisplayName: text('account_display_name').notNull(),
  authorizerUserId: text('authorizer_user_id').notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
  status: text('status').$type<ViralPublishItemStatus>().notNull().default('SCHEDULED'),
  desktopExecutionId: text('desktop_execution_id'),
  stageStartedAt: timestamp('stage_started_at', { withTimezone: true }),
  submitAttempted: boolean('submit_attempted').notNull().default(false),
  failureConfirmedUnsubmitted: boolean('failure_confirmed_unsubmitted').notNull().default(false),
  publishedUrl: text('published_url'),
  platformWorkId: text('platform_work_id'),
  evidenceFileIdsJson: jsonb('evidence_file_ids_json').$type<string[]>().notNull().default([]),
  duplicateEvidenceJson: jsonb('duplicate_evidence_json').$type<Record<string, unknown> | null>(),
  attributionSyncStatus: text('attribution_sync_status').$type<'PENDING' | 'SYNCED' | 'FAILED'>().notNull().default('PENDING'),
  metricsStatus: text('metrics_status').$type<'SCHEDULED' | 'COLLECTED' | 'UNAVAILABLE' | 'FAILED'>().notNull().default('SCHEDULED'),
  nextCollectWindow: text('next_collect_window').$type<'24H' | '72H' | '168H' | null>(),
  nextCollectDueAt: timestamp('next_collect_due_at', { withTimezone: true }),
  latestMetricsJson: jsonb('latest_metrics_json').$type<Record<string, unknown> | null>(),
  hiddenFromList: boolean('hidden_from_list').notNull().default(false),
  idempotencyKey: text('idempotency_key').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 排期/发布素材原子占位（防同账号同素材并发撞车） */
export const viralAssetReservations = pgTable('viral_asset_reservations', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  publishItemId: text('publish_item_id').notNull(),
  platform: text('platform').$type<ViralPlatform>().notNull(),
  accountSlotId: text('account_slot_id').notNull(),
  assetId: text('asset_id').notNull(),
  status: text('status').$type<'ACTIVE' | 'RELEASED' | 'CONVERTED_COOLDOWN'>().notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  releasedAt: timestamp('released_at', { withTimezone: true }),
});

/** 931 TRIAL 体验版单周期 3 次发布原子预占流水 */
export const viralTrialPublishLedgers = pgTable('viral_trial_publish_ledgers', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  periodStart: timestamp('period_start', { withTimezone: true }).notNull(),
  periodEnd: timestamp('period_end', { withTimezone: true }).notNull(),
  publishItemId: text('publish_item_id').notNull(),
  status: text('status').$type<'RESERVED' | 'CONSUMED' | 'RELEASED' | 'OVERFLOW_ANOMALY'>().notNull().default('RESERVED'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 已发作品衰减窗口互动快照 */
export const viralMetricsSnapshots = pgTable('viral_metrics_snapshots', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  publishItemId: text('publish_item_id').notNull(),
  windowType: text('window_type').$type<ViralMetricsWindow>().notNull(),
  revision: bigint('revision', { mode: 'number' }).notNull(),
  collectedAt: timestamp('collected_at', { withTimezone: true }).notNull(),
  status: text('status').$type<'COLLECTED' | 'SKIPPED' | 'UNAVAILABLE' | 'FAILED'>().notNull(),
  impressions: bigint('impressions', { mode: 'number' }),
  plays: bigint('plays', { mode: 'number' }),
  likes: bigint('likes', { mode: 'number' }),
  collects: bigint('collects', { mode: 'number' }),
  comments: bigint('comments', { mode: 'number' }),
  shares: bigint('shares', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 基因库线索/成交指标冲正基线 */
export const viralMetricsSyncBaselines = pgTable('viral_metrics_sync_baselines', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  publishItemId: text('publish_item_id').notNull(),
  geneId: text('gene_id').notNull(),
  metricKey: text('metric_key').$type<'LEAD' | 'DEAL'>().notNull(),
  confirmedValue: bigint('confirmed_value', { mode: 'number' }).notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** 931 待核实防重发人工核实审计记录 */
export const viralReconcileAudits = pgTable('viral_reconcile_audits', {
  id: text('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  storeId: text('store_id').notNull(),
  publishItemId: text('publish_item_id').notNull(),
  operatorUserId: text('operator_user_id').notNull(),
  conclusion: text('conclusion').$type<'CONFIRMED_PUBLISHED' | 'CONFIRMED_UNSUBMITTED' | 'STILL_UNKNOWN'>().notNull(),
  evidenceRefJson: jsonb('evidence_ref_json').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
