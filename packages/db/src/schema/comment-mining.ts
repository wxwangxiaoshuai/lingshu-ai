import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  CommentActionStatus,
  CommentBatchStatus,
  CommentLeadItemId,
  CommentMiningPrefId,
  CommentPlatform,
  CommentReplyMode,
  CommentScanBatchId,
  CommentScanMode,
  CommentTriggerSource,
  DesktopExecutionId,
  DesktopSlotId,
  LeadId,
  LeadIntentLevel,
  PlanCode,
  ProactiveRoutineId,
  ProactiveRoutineRunId,
  StoreId,
  TenantId,
  UserId,
} from '@lingshu/shared';

/** 1. 公域评论区巡检批次表（零物理外键，全中文 COMMENT 见迁移 0064） */
export const commentScanBatches = pgTable(
  'comment_scan_batches',
  {
    id: text('id').$type<CommentScanBatchId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    storeId: text('store_id').$type<StoreId>().notNull(),
    mode: text('mode').$type<CommentScanMode>().notNull(),
    platform: text('platform').$type<CommentPlatform>().notNull(),
    workUrl: text('work_url'),
    workId: text('work_id'),
    workTitle: text('work_title').notNull().default('自家近期作品评论区'),
    workAuthorName: text('work_author_name'),
    desktopExecutionId: text('desktop_execution_id').$type<DesktopExecutionId>(),
    routineId: text('routine_id').$type<ProactiveRoutineId>(),
    routineRunId: text('routine_run_id').$type<ProactiveRoutineRunId>(),
    triggerSource: text('trigger_source').$type<CommentTriggerSource>().notNull().default('MANUAL'),
    status: text('status').$type<CommentBatchStatus>().notNull().default('RUNNING'),
    quotaPlanCode: text('quota_plan_code').$type<PlanCode>().notNull(),
    totalScanned: integer('total_scanned').notNull().default(0),
    newDedupedCount: integer('new_deduped_count').notNull().default(0),
    highIntentCount: integer('high_intent_count').notNull().default(0),
    localHighCount: integer('local_high_count').notNull().default(0),
    mediumIntentCount: integer('medium_intent_count').notNull().default(0),
    lockedCount: integer('locked_count').notNull().default(0),
    riskCircuitOpen: boolean('risk_circuit_open').notNull().default(false),
    atmosphereSummary: text('atmosphere_summary'),
    hookSuggestion: text('hook_suggestion'),
    createdByUserId: text('created_by_user_id').$type<UserId>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_comment_scan_batches_tenant_quota').on(t.tenantId, t.mode, t.triggerSource, t.createdAt),
    index('idx_comment_scan_batches_tenant_exec').on(t.tenantId, t.desktopExecutionId),
    index('idx_comment_scan_batches_tenant_routine').on(t.tenantId, t.routineId, t.createdAt),
    index('idx_comment_scan_batches_tenant_routine_run').on(t.tenantId, t.routineRunId),
  ],
);

/** 2. 公域评论线索明细与去重表（零物理外键） */
export const commentLeadItems = pgTable(
  'comment_lead_items',
  {
    id: text('id').$type<CommentLeadItemId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    storeId: text('store_id').$type<StoreId>().notNull(),
    batchId: text('batch_id').$type<CommentScanBatchId>().notNull(),
    scanMode: text('scan_mode').$type<CommentScanMode>().notNull(),
    platform: text('platform').$type<CommentPlatform>().notNull(),
    workId: text('work_id').notNull(),
    workUrl: text('work_url').notNull(),
    workTitle: text('work_title').notNull(),
    externalCommentId: text('external_comment_id'),
    dedupFingerprint: text('dedup_fingerprint').notNull(),
    authorNickname: text('author_nickname').notNull(),
    authorNicknameNorm: text('author_nickname_norm').notNull(),
    authorProfileUrl: text('author_profile_url'),
    externalAccountId: text('external_account_id'),
    ipLocation: text('ip_location'),
    isLocalMatch: boolean('is_local_match').notNull().default(false),
    commentText: text('comment_text').notNull(),
    commentPublishedAt: timestamp('comment_published_at', { withTimezone: true }),
    likeCount: integer('like_count').notNull().default(0),
    replyCount: integer('reply_count').notNull().default(0),
    intentLevel: text('intent_level').$type<LeadIntentLevel>().notNull(),
    intentTagsJson: jsonb('intent_tags_json').$type<string[]>().notNull().default([]),
    publicReplyFriendly: text('public_reply_friendly'),
    publicReplyProfessional: text('public_reply_professional'),
    privateReplyScript: text('private_reply_script'),
    editedReplyText: text('edited_reply_text'),
    compliancePassed: boolean('compliance_passed').notNull().default(false),
    actionStatus: text('action_status').$type<CommentActionStatus>().notNull().default('PENDING'),
    repliedAt: timestamp('replied_at', { withTimezone: true }),
    leadId: text('lead_id').$type<LeadId>(),
    mergedWecomLeadId: text('merged_wecom_lead_id').$type<LeadId>(),
    isLockedByPlan: boolean('is_locked_by_plan').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_comment_lead_items_tenant_fingerprint').on(t.tenantId, t.dedupFingerprint),
    index('idx_comment_lead_items_tenant_batch').on(t.tenantId, t.batchId, t.intentLevel, t.isLocalMatch),
    index('idx_comment_lead_items_soft_match').on(t.tenantId, t.actionStatus, t.repliedAt),
    index('idx_comment_lead_items_tenant_lead').on(t.tenantId, t.leadId),
  ],
);

/** 3. 租户评论挖掘偏好与 946 巡检槽位配置表（零物理外键） */
export const commentMiningPreferences = pgTable(
  'comment_mining_preferences',
  {
    id: text('id').$type<CommentMiningPrefId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    replyMode: text('reply_mode').$type<CommentReplyMode>().notNull().default('LIGHT_COPY'),
    prefillRiskAckedAt: timestamp('prefill_risk_acked_at', { withTimezone: true }),
    prefillRiskAckedByUserId: text('prefill_risk_acked_by_user_id').$type<UserId>(),
    patrolSlotIdsJson: jsonb('patrol_slot_ids_json').$type<DesktopSlotId[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_comment_mining_prefs_tenant').on(t.tenantId)],
);

export type CommentScanBatchRow = typeof commentScanBatches.$inferSelect;
export type NewCommentScanBatchRow = typeof commentScanBatches.$inferInsert;
export type CommentLeadItemRow = typeof commentLeadItems.$inferSelect;
export type NewCommentLeadItemRow = typeof commentLeadItems.$inferInsert;
export type CommentMiningPrefRow = typeof commentMiningPreferences.$inferSelect;
export type NewCommentMiningPrefRow = typeof commentMiningPreferences.$inferInsert;
