import { sql } from 'drizzle-orm';
import {
  bigint,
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
  LeadActivityId,
  LeadId,
  StoreId,
  TenantId,
  UserId,
  WecomConnectionId,
  WecomDomainVerificationId,
  WecomGroupBroadcastDispatchId,
  WecomGroupBroadcastDispatchStatus,
  WecomGroupBroadcastId,
  WecomGroupBroadcastStatus,
  WecomGroupBroadcastTargetId,
  WecomGroupBroadcastTargetStatus,
  WecomGroupHealthStatus,
  WecomGroupId,
  WecomGroupMemberId,
  WecomGroupOwnerDailyStatId,
  WecomGroupWelcomeTemplateId,
  WecomMemberId,
  WecomSidebarAiUsageId,
  WecomSidebarEventId,
  WecomSidebarEventKind,
} from '@lingshu/shared';

/**
 * Feature 927：企微聊天侧边栏 AI 销冠副驾驶与客户群轻运营闭环 10 张新增核心表（零物理外键）
 */

export const wecomDomainVerifications = pgTable(
  'wecom_domain_verifications',
  {
    id: text('id').$type<WecomDomainVerificationId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    fileName: text('file_name').notNull(),
    fileContent: text('file_content').notNull(),
    uploadedByUserId: text('uploaded_by_user_id').$type<UserId>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_domain_verify_filename_global').on(t.fileName),
    uniqueIndex('uq_wecom_domain_verify_tenant_conn').on(t.tenantId, t.connectionId),
  ],
);

export const wecomSidebarAiUsageMonthly = pgTable(
  'wecom_sidebar_ai_usage_monthly',
  {
    id: text('id').$type<WecomSidebarAiUsageId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    monthKey: text('month_key').notNull(),
    usedCount: integer('used_count').notNull().default(0),
    replyCount: integer('reply_count').notNull().default(0),
    polishCount: integer('polish_count').notNull().default(0),
    noteCount: integer('note_count').notNull().default(0),
    complaintAidCount: integer('complaint_aid_count').notNull().default(0),
    notified80At: timestamp('notified_80_at', { withTimezone: true }),
    notified100At: timestamp('notified_100_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_wecom_sidebar_ai_usage_tenant_month').on(t.tenantId, t.monthKey)],
);

export const wecomSidebarEvents = pgTable(
  'wecom_sidebar_events',
  {
    id: text('id').$type<WecomSidebarEventId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    wecomMemberId: text('wecom_member_id').$type<WecomMemberId>().notNull(),
    memberName: text('member_name').notNull(),
    eventKind: text('event_kind').$type<WecomSidebarEventKind>().notNull(),
    capsuleKey: text('capsule_key'),
    leadId: text('lead_id').$type<LeadId>(),
    leadActivityId: text('lead_activity_id').$type<LeadActivityId>(),
    dealAmountCents: bigint('deal_amount_cents', { mode: 'number' }),
    revertedAt: timestamp('reverted_at', { withTimezone: true }),
    eventDateKey: text('event_date_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_wecom_sidebar_events_analytics').on(
      t.tenantId,
      t.storeId,
      t.eventDateKey,
      t.eventKind,
      t.capsuleKey,
    ),
    index('idx_wecom_sidebar_events_member_day').on(t.tenantId, t.wecomMemberId, t.eventDateKey),
    index('idx_wecom_sidebar_events_activity')
      .on(t.tenantId, t.leadActivityId)
      .where(sql`${t.leadActivityId} IS NOT NULL`),
  ],
);

export const wecomGroups = pgTable(
  'wecom_groups',
  {
    id: text('id').$type<WecomGroupId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    chatId: text('chat_id').notNull(),
    name: text('name').notNull().default('未命名客户群'),
    storeId: text('store_id').$type<StoreId>(),
    ownerWecomUserId: text('owner_wecom_userid').notNull(),
    ownerName: text('owner_name').notNull().default(''),
    officialStatus: integer('official_status').notNull().default(0),
    memberCount: integer('member_count').notNull().default(0),
    externalMemberCount: integer('external_member_count').notNull().default(0),
    joins7dCount: integer('joins_7d_count').notNull().default(0),
    leaves7dCount: integer('leaves_7d_count').notNull().default(0),
    lastBroadcastAt: timestamp('last_broadcast_at', { withTimezone: true }),
    healthStatus: text('health_status').$type<WecomGroupHealthStatus>().notNull().default('HEALTHY'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_groups_conn_chat').on(t.tenantId, t.connectionId, t.chatId),
    index('idx_wecom_groups_tenant_store_status').on(t.tenantId, t.storeId, t.officialStatus),
    index('idx_wecom_groups_tenant_owner').on(t.tenantId, t.ownerWecomUserId),
  ],
);

export const wecomGroupMembers = pgTable(
  'wecom_group_members',
  {
    id: text('id').$type<WecomGroupMemberId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    groupId: text('group_id').$type<WecomGroupId>().notNull(),
    chatId: text('chat_id').notNull(),
    memberType: integer('member_type').notNull(),
    memberUserId: text('member_user_id').notNull(),
    unionid: text('unionid'),
    nickname: text('nickname').notNull().default('群成员'),
    joinScene: integer('join_scene'),
    joinTime: timestamp('join_time', { withTimezone: true }).notNull(),
    stateCode: text('state_code'),
    leftAt: timestamp('left_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_group_members_group_user').on(t.tenantId, t.groupId, t.memberUserId),
    index('idx_wecom_group_members_active_chat')
      .on(t.tenantId, t.chatId)
      .where(sql`${t.leftAt} IS NULL`),
    index('idx_wecom_group_members_active_user')
      .on(t.tenantId, t.memberUserId)
      .where(sql`${t.leftAt} IS NULL`),
  ],
);

export type WecomGroupWelcomeAttachment =
  | { readonly kind: 'ASSET'; readonly assetId: AssetId }
  | { readonly kind: 'BRAND_CARD'; readonly storeId: StoreId };

export const wecomGroupWelcomeTemplates = pgTable(
  'wecom_group_welcome_templates',
  {
    id: text('id').$type<WecomGroupWelcomeTemplateId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    name: text('name').notNull(),
    wecomTemplateId: text('wecom_template_id'),
    contentText: text('content_text').notNull(),
    attachmentJson: jsonb('attachment_json').$type<WecomGroupWelcomeAttachment | null>().default(null),
    complianceStatus: text('compliance_status').$type<'PASS' | 'WARN' | 'BLOCK'>().notNull().default('PASS'),
    lastNotifiedAt: timestamp('last_notified_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').$type<UserId>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_wecom_gw_templates_tenant_conn_store').on(t.tenantId, t.connectionId, t.storeId),
    uniqueIndex('uq_wecom_gw_templates_wecom_id')
      .on(t.tenantId, t.connectionId, t.wecomTemplateId)
      .where(sql`${t.wecomTemplateId} IS NOT NULL`),
  ],
);

export const wecomGroupBroadcasts = pgTable(
  'wecom_group_broadcasts',
  {
    id: text('id').$type<WecomGroupBroadcastId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    title: text('title').notNull(),
    triggerSource: text('trigger_source').$type<'MANUAL' | 'WORKBENCH'>().notNull().default('MANUAL'),
    contentText: text('content_text').notNull(),
    assetIdsJson: jsonb('asset_ids_json').$type<AssetId[]>().notNull().default([]),
    targetChatIdsJson: jsonb('target_chat_ids_json').$type<string[]>().notNull().default([]),
    skippedSummaryJson: jsonb('skipped_summary_json').$type<Record<string, number>>().notNull().default({}),
    complianceStatus: text('compliance_status').$type<'PASS' | 'WARN' | 'BLOCK'>().notNull().default('PASS'),
    status: text('status').$type<WecomGroupBroadcastStatus>().notNull().default('PENDING_APPROVAL'),
    approvalId: text('approval_id').$type<HitlApprovalId>(),
    quotaConsumed: boolean('quota_consumed').notNull().default(false),
    quotaMonthKey: text('quota_month_key'),
    totalGroupCount: integer('total_group_count').notNull().default(0),
    deliveredGroupCount: integer('delivered_group_count').notNull().default(0),
    failedGroupCount: integer('failed_group_count').notNull().default(0),
    totalOwnerCount: integer('total_owner_count').notNull().default(0),
    confirmedOwnerCount: integer('confirmed_owner_count').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    lastReceiptSyncedAt: timestamp('last_receipt_synced_at', { withTimezone: true }),
    createdByUserId: text('created_by_user_id').$type<UserId>(),
    approvedByUserId: text('approved_by_user_id').$type<UserId>(),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_gb_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_wecom_gb_quota').on(t.tenantId, t.quotaMonthKey, t.quotaConsumed),
    index('idx_wecom_gb_status_created').on(t.tenantId, t.status, t.createdAt.desc()),
    index('idx_wecom_gb_approval')
      .on(t.tenantId, t.approvalId)
      .where(sql`${t.approvalId} IS NOT NULL`),
  ],
);

export const wecomGroupBroadcastDispatches = pgTable(
  'wecom_group_broadcast_dispatches',
  {
    id: text('id').$type<WecomGroupBroadcastDispatchId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    broadcastId: text('broadcast_id').$type<WecomGroupBroadcastId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    ownerWecomUserId: text('owner_wecom_userid').notNull(),
    ownerName: text('owner_name').notNull(),
    batchIndex: integer('batch_index').notNull().default(0),
    chatIdsJson: jsonb('chat_ids_json').$type<string[]>().notNull().default([]),
    claimId: text('claim_id').notNull(),
    wecomMsgId: text('wecom_msgid'),
    dispatchStatus: text('dispatch_status').$type<WecomGroupBroadcastDispatchStatus>().notNull().default('PENDING'),
    sentGroupCount: integer('sent_group_count').notNull().default(0),
    failedGroupCount: integer('failed_group_count').notNull().default(0),
    lastNudgedAt: timestamp('last_nudged_at', { withTimezone: true }),
    nudgeCount: integer('nudge_count').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_gb_dispatches_owner_batch').on(
      t.tenantId,
      t.broadcastId,
      t.ownerWecomUserId,
      t.batchIndex,
    ),
    index('idx_wecom_gb_dispatches_pending')
      .on(t.id)
      .where(sql`${t.dispatchStatus} = 'PENDING'`),
    index('idx_wecom_gb_dispatches_dispatched_poll')
      .on(t.dispatchedAt, t.id)
      .where(sql`${t.dispatchStatus} = 'DISPATCHED'`),
    index('idx_wecom_gb_dispatches_bcast').on(t.tenantId, t.broadcastId),
  ],
);

export const wecomGroupBroadcastTargets = pgTable(
  'wecom_group_broadcast_targets',
  {
    id: text('id').$type<WecomGroupBroadcastTargetId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    broadcastId: text('broadcast_id').$type<WecomGroupBroadcastId>().notNull(),
    dispatchId: text('dispatch_id').$type<WecomGroupBroadcastDispatchId>().notNull(),
    chatId: text('chat_id').notNull(),
    groupName: text('group_name').notNull(),
    ownerWecomUserId: text('owner_wecom_userid').notNull(),
    sentDateKey: text('sent_date_key').notNull(),
    receiptStatus: text('receipt_status').$type<WecomGroupBroadcastTargetStatus>().notNull().default('QUEUED'),
    rejectReasonText: text('reject_reason_text'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_gb_targets_bcast_chat').on(t.tenantId, t.broadcastId, t.chatId),
    uniqueIndex('uq_wecom_gb_targets_daily_cap')
      .on(t.tenantId, t.chatId, t.sentDateKey)
      .where(sql`${t.receiptStatus} IN ('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT')`),
    index('idx_wecom_gb_targets_dispatch').on(t.tenantId, t.dispatchId),
  ],
);

export const wecomGroupOwnerDailyStats = pgTable(
  'wecom_group_owner_daily_stats',
  {
    id: text('id').$type<WecomGroupOwnerDailyStatId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    ownerWecomUserId: text('owner_wecom_userid').notNull(),
    statDateKey: text('stat_date_key').notNull(),
    chatTotal: integer('chat_total').notNull().default(0),
    chatHasMsg: integer('chat_has_msg').notNull().default(0),
    newChatCnt: integer('new_chat_cnt').notNull().default(0),
    newMemberCnt: integer('new_member_cnt').notNull().default(0),
    memberTotal: integer('member_total').notNull().default(0),
    memberHasMsg: integer('member_has_msg').notNull().default(0),
    msgTotal: integer('msg_total').notNull().default(0),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_group_owner_daily_stat').on(
      t.tenantId,
      t.connectionId,
      t.ownerWecomUserId,
      t.statDateKey,
    ),
    index('idx_wecom_group_owner_daily_stat_day').on(t.tenantId, t.statDateKey),
  ],
);

export type WecomDomainVerificationRow = typeof wecomDomainVerifications.$inferSelect;
export type WecomSidebarAiUsageMonthlyRow = typeof wecomSidebarAiUsageMonthly.$inferSelect;
export type WecomSidebarEventRow = typeof wecomSidebarEvents.$inferSelect;
export type WecomGroupRow = typeof wecomGroups.$inferSelect;
export type WecomGroupMemberRow = typeof wecomGroupMembers.$inferSelect;
export type WecomGroupWelcomeTemplateRow = typeof wecomGroupWelcomeTemplates.$inferSelect;
export type WecomGroupBroadcastRow = typeof wecomGroupBroadcasts.$inferSelect;
export type WecomGroupBroadcastDispatchRow = typeof wecomGroupBroadcastDispatches.$inferSelect;
export type WecomGroupBroadcastTargetRow = typeof wecomGroupBroadcastTargets.$inferSelect;
export type WecomGroupOwnerDailyStatRow = typeof wecomGroupOwnerDailyStats.$inferSelect;
