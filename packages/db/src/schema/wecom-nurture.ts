import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  AssetId,
  HitlApprovalId,
  LeadId,
  StoreId,
  TenantId,
  UserId,
  WecomCampaignStatus,
  WecomConnectionId,
  WecomContactSyncRunId,
  WecomContactSyncStatus,
  WecomFeedbackInsightId,
  WecomFeedbackKind,
  WecomFeedbackStatus,
  WecomFeedbackTarget,
  WecomMomentsRhythm,
  WecomMomentsTaskId,
  WecomRecipientReceiptStatus,
  WecomWakeupCampaignId,
  WecomWakeupDispatchId,
  WecomWakeupDispatchStatus,
  WecomWakeupGroupSummary,
  WecomWakeupRecipientId,
  WecomWakeupTier,
} from '@lingshu/shared';

/**
 * Feature 928：企微存量外部联系人同步、智能沉默唤醒、合规朋友圈养熟与私域反哺闭环 6 张核心表（零物理外键）
 */

export const wecomContactSyncRuns = pgTable(
  'wecom_contact_sync_runs',
  {
    id: text('id').$type<WecomContactSyncRunId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    triggerSource: text('trigger_source').$type<'MANUAL' | 'DAILY_CRON'>().notNull(),
    filterTagIdsJson: jsonb('filter_tag_ids_json').$type<string[]>().notNull().default([]),
    status: text('status').$type<WecomContactSyncStatus>().notNull().default('RUNNING'),
    memberUserIdsJson: jsonb('member_user_ids_json').$type<string[]>().notNull().default([]),
    cursorMemberIdx: integer('cursor_member_idx').notNull().default(0),
    cursorNextPage: text('cursor_next_page'),
    syncedCount: integer('synced_count').notNull().default(0),
    mergedCount: integer('merged_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    maxCap: integer('max_cap').notNull().default(5000),
    lastErrorCode: text('last_error_code'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').$type<UserId>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_sync_runs_active_conn')
      .on(t.tenantId, t.connectionId)
      .where(sql`${t.status} IN ('RUNNING', 'PAUSED_RATE_LIMIT')`),
    index('idx_wecom_sync_runs_tenant_created').on(t.tenantId, t.createdAt.desc()),
    index('idx_wecom_sync_runs_stale_poll')
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} IN ('RUNNING', 'PAUSED_RATE_LIMIT')`),
  ],
);

export const wecomWakeupCampaigns = pgTable(
  'wecom_wakeup_campaigns',
  {
    id: text('id').$type<WecomWakeupCampaignId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    title: text('title').notNull(),
    triggerSource: text('trigger_source').$type<'MANUAL' | 'ROUTINE' | 'WORKBENCH'>().notNull().default('MANUAL'),
    tiersJson: jsonb('tiers_json').$type<WecomWakeupTier[]>().notNull().default(['D3', 'D7', 'D15']),
    intentLevelsJson: jsonb('intent_levels_json').$type<Array<'A' | 'B' | 'C'>>().notNull().default(['A', 'B', 'C']),
    status: text('status').$type<WecomCampaignStatus>().notNull().default('DRAFT'),
    eligibleCount: integer('eligible_count').notNull().default(0),
    skippedSummaryJson: jsonb('skipped_summary_json').$type<Record<string, number>>().notNull().default({}),
    /** 仅存 <= 5 个分组摘要，严禁冗余全量客户数组 */
    groupsJson: jsonb('groups_json').$type<WecomWakeupGroupSummary[]>().notNull().default([]),
    /** 暂存待审批阶段的互斥目标客户映射，审批入库 recipients 后清空 */
    draftRecipientsJson: jsonb('draft_recipients_json')
      .$type<Array<{ groupKey: string; leadId: LeadId; externalUserId: string; wecomUserId: string }>>()
      .notNull()
      .default([]),
    approvalId: text('approval_id').$type<HitlApprovalId>(),
    quotaConsumed: boolean('quota_consumed').notNull().default(false),
    quotaMonthKey: text('quota_month_key'),
    totalStaffCount: integer('total_staff_count').notNull().default(0),
    confirmedStaffCount: integer('confirmed_staff_count').notNull().default(0),
    deliveredCustomerCount: integer('delivered_customer_count').notNull().default(0),
    replied72hCount: integer('replied_72h_count').notNull().default(0),
    progressed72hCount: integer('progressed_72h_count').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    lastReceiptSyncedAt: timestamp('last_receipt_synced_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').$type<UserId>(),
    approvedByUserId: text('approved_by_user_id').$type<UserId>(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_wakeup_campaigns_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_wecom_wakeup_campaigns_quota').on(t.tenantId, t.quotaMonthKey, t.quotaConsumed),
    index('idx_wecom_wakeup_campaigns_list').on(t.tenantId, t.status, t.createdAt.desc()),
    index('idx_wecom_wakeup_campaigns_approval')
      .on(t.tenantId, t.approvalId)
      .where(sql`${t.approvalId} IS NOT NULL`),
  ],
);

export const wecomWakeupDispatches = pgTable(
  'wecom_wakeup_dispatches',
  {
    id: text('id').$type<WecomWakeupDispatchId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    campaignId: text('campaign_id').$type<WecomWakeupCampaignId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    groupKey: text('group_key').notNull(),
    wecomUserId: text('wecom_userid').notNull(),
    staffName: text('staff_name').notNull(),
    wecomMsgId: text('wecom_msgid'),
    claimId: text('claim_id').notNull(),
    targetCount: integer('target_count').notNull().default(0),
    dispatchStatus: text('dispatch_status').$type<WecomWakeupDispatchStatus>().notNull().default('PENDING'),
    sentCount: integer('sent_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    lastNudgedAt: timestamp('last_nudged_at', { withTimezone: true }),
    nudgeCount: integer('nudge_count').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_wakeup_dispatches_key').on(t.tenantId, t.campaignId, t.groupKey, t.wecomUserId),
    index('idx_wecom_wakeup_dispatches_poll_active')
      .on(t.dispatchStatus, t.lastSyncedAt)
      .where(sql`${t.dispatchStatus} IN ('PENDING', 'DISPATCHED')`),
  ],
);

export const wecomWakeupRecipients = pgTable(
  'wecom_wakeup_recipients',
  {
    id: text('id').$type<WecomWakeupRecipientId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    campaignId: text('campaign_id').$type<WecomWakeupCampaignId>().notNull(),
    dispatchId: text('dispatch_id').$type<WecomWakeupDispatchId>().notNull(),
    groupKey: text('group_key').notNull(),
    leadId: text('lead_id').$type<LeadId>().notNull(),
    externalUserId: text('external_userid').notNull(),
    wecomUserId: text('wecom_userid').notNull(),
    sentMonthKey: text('sent_month_key').notNull(),
    sentDateKey: text('sent_date_key').notNull(),
    receiptStatus: text('receipt_status').$type<WecomRecipientReceiptStatus>().notNull().default('QUEUED'),
    rejectReasonText: text('reject_reason_text'),
    touchedAt: timestamp('touched_at', { withTimezone: true }).notNull(),
    repliedWithin72h: boolean('replied_within_72h').notNull().default(false),
    progressedWithin72h: boolean('progressed_within_72h').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_wakeup_recipients_camp_ext').on(t.tenantId, t.campaignId, t.externalUserId),
    index('idx_wecom_wakeup_recipients_freq')
      .on(t.tenantId, t.externalUserId, t.touchedAt.desc())
      .where(sql`${t.receiptStatus} IN ('QUEUED', 'DELIVERED')`),
    index('idx_wecom_wakeup_recipients_dispatch').on(t.tenantId, t.dispatchId),
    index('idx_wecom_wakeup_recipients_72h').on(t.tenantId, t.leadId, t.touchedAt),
  ],
);

export interface WecomMomentStaffResult {
  readonly wecomUserId: string;
  readonly staffName: string;
  readonly published: boolean;
  readonly visibleCustomerCount: number;
  readonly publishedAt?: string | null;
  readonly lastNudgedAt?: string | null;
  readonly resigned?: boolean;
}

export const wecomMomentsTasks = pgTable(
  'wecom_moments_tasks',
  {
    id: text('id').$type<WecomMomentsTaskId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    batchKey: text('batch_key'),
    triggerSource: text('trigger_source').$type<'MANUAL' | 'ROUTINE' | 'WORKBENCH'>().notNull().default('MANUAL'),
    rhythm: text('rhythm').$type<WecomMomentsRhythm>().notNull().default('DAILY_LIFE'),
    scheduledDate: text('scheduled_date').notNull(),
    dispatchedDateKey: text('dispatched_date_key'),
    contentText: text('content_text').notNull(),
    assetIdsJson: jsonb('asset_ids_json').$type<AssetId[]>().notNull().default([]),
    targetWecomUserIdsJson: jsonb('target_wecom_user_ids_json').$type<string[]>().notNull().default([]),
    visibleTagIdsJson: jsonb('visible_tag_ids_json').$type<string[]>().notNull().default([]),
    complianceStatus: text('compliance_status').$type<'PASS' | 'WARN' | 'BLOCK'>().notNull().default('PASS'),
    complianceSummary: text('compliance_summary'),
    status: text('status').$type<WecomCampaignStatus>().notNull().default('DRAFT'),
    approvalId: text('approval_id').$type<HitlApprovalId>(),
    claimId: text('claim_id'),
    wecomJobId: text('wecom_job_id'),
    wecomMomentId: text('wecom_moment_id'),
    quotaConsumed: boolean('quota_consumed').notNull().default(false),
    quotaMonthKey: text('quota_month_key'),
    totalStaffCount: integer('total_staff_count').notNull().default(0),
    publishedStaffCount: integer('published_staff_count').notNull().default(0),
    visibleCustomerCount: integer('visible_customer_count').notNull().default(0),
    staffResultsJson: jsonb('staff_results_json').$type<WecomMomentStaffResult[]>().notNull().default([]),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    lastReceiptSyncedAt: timestamp('last_receipt_synced_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').$type<UserId>(),
    approvedByUserId: text('approved_by_user_id').$type<UserId>(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_moments_tasks_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_wecom_moments_tasks_quota').on(t.tenantId, t.quotaMonthKey, t.quotaConsumed),
    index('idx_wecom_moments_tasks_dispatch_date')
      .on(t.tenantId, t.dispatchedDateKey, t.status)
      .where(sql`${t.dispatchedDateKey} IS NOT NULL`),
    index('idx_wecom_moments_tasks_poll_active')
      .on(t.status, t.lastReceiptSyncedAt)
      .where(sql`${t.status} IN ('DISPATCHING', 'SENT', 'PARTIAL_FAILED')`),
    index('idx_wecom_moments_tasks_approval')
      .on(t.tenantId, t.approvalId)
      .where(sql`${t.approvalId} IS NOT NULL`),
  ],
);

export interface WecomAppliedFeedbackRecord {
  readonly targetRefId: string;
  readonly deepLink: string;
  readonly idempotencyKey: string;
  readonly appliedByUserId: UserId;
  readonly appliedAt: string;
}

export const wecomFeedbackInsights = pgTable(
  'wecom_feedback_insights',
  {
    id: text('id').$type<WecomFeedbackInsightId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    kind: text('kind').$type<WecomFeedbackKind>().notNull(),
    clusterFingerprint: text('cluster_fingerprint').notNull(),
    windowStartAt: timestamp('window_start_at', { withTimezone: true }).notNull(),
    windowEndAt: timestamp('window_end_at', { withTimezone: true }).notNull(),
    title: text('title').notNull(),
    hitCount: integer('hit_count').notNull().default(1),
    maskedSampleQuotesJson: jsonb('masked_sample_quotes_json').$type<string[]>().notNull().default([]),
    suggestedTarget: text('suggested_target').$type<WecomFeedbackTarget>().notNull(),
    suggestedTitle: text('suggested_title').notNull(),
    suggestedContent: text('suggested_content').notNull(),
    status: text('status').$type<WecomFeedbackStatus>().notNull().default('PENDING'),
    appliedTargetsJson: jsonb('applied_targets_json')
      .$type<Partial<Record<WecomFeedbackTarget, WecomAppliedFeedbackRecord>>>()
      .notNull()
      .default({}),
    ignoredAt: timestamp('ignored_at', { withTimezone: true }),
    submittedByWecomMemberId: text('submitted_by_wecom_member_id'),
    submittedByName: text('submitted_by_name'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_feedback_insights_fp').on(t.tenantId, t.kind, t.clusterFingerprint, t.windowEndAt),
    index('idx_wecom_feedback_insights_list').on(t.tenantId, t.status, t.hitCount.desc()),
    index('idx_wecom_feedback_pending_sidebar')
      .on(t.tenantId, t.createdAt.desc())
      .where(sql`${t.kind} = 'SIDEBAR_QA_CANDIDATE' AND ${t.status} = 'PENDING'`),
  ],
);

export type WecomContactSyncRunRow = typeof wecomContactSyncRuns.$inferSelect;
export type WecomWakeupCampaignRow = typeof wecomWakeupCampaigns.$inferSelect;
export type WecomWakeupDispatchRow = typeof wecomWakeupDispatches.$inferSelect;
export type WecomWakeupRecipientRow = typeof wecomWakeupRecipients.$inferSelect;
export type WecomMomentsTaskRow = typeof wecomMomentsTasks.$inferSelect;
export type WecomFeedbackInsightRow = typeof wecomFeedbackInsights.$inferSelect;
