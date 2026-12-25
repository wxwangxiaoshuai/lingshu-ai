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
import {
  DEFAULT_WECOM_TAG_POLICY,
  type LeadId,
  type StoreId,
  type TenantId,
  type UserId,
  type WecomActionJobId,
  type WecomActionJobKind,
  type WecomActionJobStatus,
  type WecomChannelEntryId,
  type WecomChannelEntryType,
  type WecomConnectMode,
  type WecomConnectionId,
  type WecomConnectionStatus,
  type WecomContactIdentityId,
  type WecomCorpTagId,
  type WecomKfAccountId,
  type WecomMemberId,
  type WecomMessageId,
  type WecomSessionHostState,
  type WecomSessionId,
  type WecomSessionKind,
  type WecomTagMappingId,
  type WecomTagPolicy,
  type WecomTagTrigger,
} from '@lingshu/shared';

/**
 * Feature 930：企微官方接入、活码归因与微信客服 7×24 AI 自动承接 10 张核心表（零物理外键）
 */

export const wecomConnections = pgTable(
  'wecom_connections',
  {
    id: text('id').$type<WecomConnectionId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectMode: text('connect_mode').$type<WecomConnectMode>().notNull().default('SELF_BUILT'),
    corpId: text('corp_id').notNull(),
    corpName: text('corp_name').notNull(),
    agentId: integer('agent_id').notNull(),
    /** 经 @lingshu/shared/credential-cipher AES-256-GCM 加密的凭证信封 */
    encryptedCredentials: text('encrypted_credentials').notNull(),
    keyVersion: text('key_version').notNull(),
    status: text('status').$type<WecomConnectionStatus>().notNull().default('ACTIVE'),
    probeResultJson: jsonb('probe_result_json').$type<Record<string, unknown>>().notNull().default({}),
    configVersion: integer('config_version').notNull().default(1),
    tagPolicyJson: jsonb('tag_policy_json').$type<WecomTagPolicy>().notNull().default(DEFAULT_WECOM_TAG_POLICY),
    welcomeTemplateText: text('welcome_template_text').notNull().default(''),
    customHandoffKeywordsJson: jsonb('custom_handoff_keywords_json').$type<string[]>().notNull().default([]),
    tagSyncWarning: text('tag_sync_warning'),
    autoWakeupEnabled: boolean('auto_wakeup_enabled').notNull().default(false),
    autoMomentsEnabled: boolean('auto_moments_enabled').notNull().default(false),
    sidebarDomain: text('sidebar_domain'),
    sidebarDomainVerifiedAt: timestamp('sidebar_domain_verified_at', { withTimezone: true }),
    sidebarAllowAllActiveMembers: boolean('sidebar_allow_all_active_members').notNull().default(true),
    sidebarRevocationEpoch: integer('sidebar_revocation_epoch').notNull().default(1),
    autoGroupHealthEnabled: boolean('auto_group_health_enabled').notNull().default(false),
    lastContactSyncAt: timestamp('last_contact_sync_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // 免登录回调核心防线：激活态 corpId 全平台唯一，杜绝串租（INV-03）
    uniqueIndex('uq_wecom_connections_active_corp')
      .on(t.corpId)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.deletedAt} IS NULL`),
    // 单租户单活防线：杜绝同租户并发双活连接（P1-5）
    uniqueIndex('uq_wecom_connections_active_tenant')
      .on(t.tenantId)
      .where(sql`${t.status} = 'ACTIVE' AND ${t.deletedAt} IS NULL`),
    index('idx_wecom_connections_tenant_status').on(t.tenantId, t.status),
  ],
);

export const wecomKfAccounts = pgTable(
  'wecom_kf_accounts',
  {
    id: text('id').$type<WecomKfAccountId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    openKfId: text('open_kfid').notNull(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    defaultStoreId: text('default_store_id').$type<StoreId>(),
    defaultServicerWecomUserId: text('default_servicer_wecom_userid'),
    syncCursor: text('sync_cursor'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_kf_accounts_conn_open_kfid').on(t.tenantId, t.connectionId, t.openKfId),
    index('idx_wecom_kf_accounts_tenant_conn').on(t.tenantId, t.connectionId),
  ],
);

export const wecomMembers = pgTable(
  'wecom_members',
  {
    id: text('id').$type<WecomMemberId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    wecomUserId: text('wecom_userid').notNull(),
    name: text('name').notNull(),
    departmentIdsJson: jsonb('department_ids_json').$type<number[]>().notNull().default([]),
    boundUserId: text('bound_user_id').$type<UserId>(),
    storeId: text('store_id').$type<StoreId>(),
    lastPickedStoreId: text('last_picked_store_id').$type<StoreId>(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_members_conn_userid').on(t.tenantId, t.connectionId, t.wecomUserId),
    index('idx_wecom_members_tenant_store').on(t.tenantId, t.storeId),
  ],
);

export const wecomCorpTags = pgTable(
  'wecom_corp_tags',
  {
    id: text('id').$type<WecomCorpTagId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    wecomTagId: text('wecom_tag_id').notNull(),
    wecomGroupId: text('wecom_group_id').notNull(),
    groupName: text('group_name').notNull(),
    tagName: text('tag_name').notNull(),
    isDeleted: boolean('is_deleted').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_corp_tags_conn_tag').on(t.tenantId, t.connectionId, t.wecomTagId),
    index('idx_wecom_corp_tags_tenant_group').on(t.tenantId, t.connectionId, t.wecomGroupId),
  ],
);

export const wecomTagMappings = pgTable(
  'wecom_tag_mappings',
  {
    id: text('id').$type<WecomTagMappingId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    /** 'TENANT' 表示企业默认，否则为具体 storeId */
    scopeKey: text('scope_key').notNull(),
    matchKind: text('match_kind').$type<'INTENT' | 'HANDOFF'>().notNull(),
    matchValue: text('match_value').$type<WecomTagTrigger>().notNull(),
    wecomTagId: text('wecom_tag_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_tag_mappings_scope_trigger_tag').on(
      t.tenantId,
      t.connectionId,
      t.scopeKey,
      t.matchKind,
      t.matchValue,
      t.wecomTagId,
    ),
    index('idx_wecom_tag_mappings_conn_tag').on(t.tenantId, t.connectionId, t.wecomTagId),
  ],
);

export const wecomChannelEntries = pgTable(
  'wecom_channel_entries',
  {
    id: text('id').$type<WecomChannelEntryId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    entryType: text('entry_type').$type<WecomChannelEntryType>().notNull(),
    name: text('name').notNull(),
    storeId: text('store_id').$type<StoreId>().notNull(),
    sourceChannel: text('source_channel').notNull(),
    kfAccountId: text('kf_account_id').$type<WecomKfAccountId>(),
    servicerWecomUserIdsJson: jsonb('servicer_wecom_userids_json').$type<string[]>().notNull().default([]),
    groupChatIdsJson: jsonb('group_chat_ids_json').$type<string[]>().notNull().default([]),
    autoCreateRoom: boolean('auto_create_room').notNull().default(true),
    roomBaseName: text('room_base_name'),
    roomBaseId: integer('room_base_id'),
    wecomConfigId: text('wecom_config_id'),
    stateCode: text('state_code'),
    sceneCode: text('scene_code'),
    sceneParam: text('scene_param'),
    qrCodeUrl: text('qr_code_url'),
    kfUrl: text('kf_url'),
    intentTag: text('intent_tag'),
    promisedOffer: text('promised_offer'),
    entryVersion: integer('entry_version').notNull().default(1),
    secretCode: text('secret_code'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    leadCount: integer('lead_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_channel_entries_tenant_state')
      .on(t.tenantId, t.stateCode)
      .where(sql`${t.stateCode} IS NOT NULL`),
    uniqueIndex('uq_wecom_channel_entries_tenant_scene')
      .on(t.tenantId, t.sceneCode)
      .where(sql`${t.sceneCode} IS NOT NULL`),
    index('idx_wecom_channel_entries_tenant_store_type').on(
      t.tenantId,
      t.storeId,
      t.entryType,
      t.isEnabled,
    ),
    index('idx_wecom_channel_entries_tenant_conn').on(t.tenantId, t.connectionId),
  ],
);

export const wecomContactIdentities = pgTable(
  'wecom_contact_identities',
  {
    id: text('id').$type<WecomContactIdentityId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    unionid: text('unionid'),
    kfExternalUserId: text('kf_external_userid'),
    contactExternalUserId: text('contact_external_userid'),
    nickname: text('nickname').notNull().default('微信客户'),
    avatarUrl: text('avatar_url'),
    followWecomUserId: text('follow_wecom_userid'),
    followWecomUserIdsJson: jsonb('follow_wecom_userids_json').$type<string[]>().notNull().default([]),
    isFriend: boolean('is_friend').notNull().default(false),
    /** 逻辑外键 → leads.id（经 944 LeadIngestPort 返回） */
    leadId: text('lead_id').$type<LeadId>(),
    /** 仅作 UI 展示投影，去重与唤醒以 wecom_action_jobs 为真源 */
    pendingTagSync: boolean('pending_tag_sync').notNull().default(false),
    corpTagIdsJson: jsonb('corp_tag_ids_json').$type<string[]>().notNull().default([]),
    contactSyncedAt: timestamp('contact_synced_at', { withTimezone: true }),
    isDeletedByCustomer: boolean('is_deleted_by_customer').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_identity_tenant_unionid')
      .on(t.tenantId, t.connectionId, t.unionid)
      .where(sql`${t.unionid} IS NOT NULL`),
    uniqueIndex('uq_wecom_identity_tenant_kf_ext')
      .on(t.tenantId, t.connectionId, t.kfExternalUserId)
      .where(sql`${t.kfExternalUserId} IS NOT NULL`),
    uniqueIndex('uq_wecom_identity_tenant_contact_ext')
      .on(t.tenantId, t.connectionId, t.contactExternalUserId)
      .where(sql`${t.contactExternalUserId} IS NOT NULL`),
    index('idx_wecom_identity_tenant_lead').on(t.tenantId, t.leadId),
  ],
);

export const wecomSessions = pgTable(
  'wecom_sessions',
  {
    id: text('id').$type<WecomSessionId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    sessionKind: text('session_kind').$type<WecomSessionKind>().notNull(),
    kfAccountId: text('kf_account_id').$type<WecomKfAccountId>(),
    channelEntryId: text('channel_entry_id').$type<WecomChannelEntryId>(),
    contactIdentityId: text('contact_identity_id').$type<WecomContactIdentityId>().notNull(),
    leadId: text('lead_id').$type<LeadId>(),
    storeId: text('store_id').$type<StoreId>().notNull(),
    hostState: text('host_state').$type<WecomSessionHostState>().notNull().default('AI_HOSTED'),
    officialServiceState: integer('official_service_state').notNull().default(1),
    officialSyncPending: boolean('official_sync_pending').notNull().default(false),
    assignedServicerWecomUserId: text('assigned_servicer_wecom_userid'),
    windowExpiresAt: timestamp('window_expires_at', { withTimezone: true }),
    windowSentCount: integer('window_sent_count').notNull().default(0),
    aiDisclosureSent: boolean('ai_disclosure_sent').notNull().default(false),
    mutedUntil: timestamp('muted_until', { withTimezone: true }),
    muteReason: text('mute_reason'),
    muteRemindSentAt: timestamp('mute_remind_sent_at', { withTimezone: true }),
    muteVersion: integer('mute_version').notNull().default(0),
    suggestedReplyText: text('suggested_reply_text'),
    lastMessagePreview: text('last_message_preview').notNull().default(''),
    lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
    contactWayPushedAt: timestamp('contact_way_pushed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_sessions_kf_contact')
      .on(t.tenantId, t.kfAccountId, t.contactIdentityId)
      .where(sql`${t.sessionKind} = 'KF_CHAT'`),
    index('idx_wecom_sessions_tenant_state_last').on(t.tenantId, t.hostState, t.lastMessageAt),
    index('idx_wecom_sessions_tenant_store_last').on(t.tenantId, t.storeId, t.lastMessageAt),
    index('idx_wecom_sessions_muted_until_id')
      .on(t.mutedUntil, t.id)
      .where(sql`${t.mutedUntil} IS NOT NULL`),
  ],
);

export const wecomMessages = pgTable(
  'wecom_messages',
  {
    id: text('id').$type<WecomMessageId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    sessionId: text('session_id').$type<WecomSessionId>().notNull(),
    wecomMsgId: text('wecom_msg_id'),
    origin: integer('origin').notNull(),
    direction: text('direction').$type<'INBOUND' | 'OUTBOUND' | 'SYSTEM'>().notNull(),
    msgType: text('msg_type').notNull(),
    contentText: text('content_text').notNull().default(''),
    mediaMetaJson: jsonb('media_meta_json').$type<Record<string, unknown>>(),
    aiCitationsJson: jsonb('ai_citations_json').$type<Array<{ kind: 'KB' | 'ASSET'; id: string; title: string }>>(),
    syncBadgesJson: jsonb('sync_badges_json').$type<string[]>(),
    repliedByDebounceSeq: integer('replied_by_debounce_seq'),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_messages_tenant_wecom_msgid')
      .on(t.tenantId, t.wecomMsgId)
      .where(sql`${t.wecomMsgId} IS NOT NULL`),
    index('idx_wecom_messages_tenant_session_sent').on(t.tenantId, t.sessionId, t.sentAt),
    index('idx_wecom_messages_unreplied_customer')
      .on(t.tenantId, t.sessionId, t.sentAt)
      .where(sql`${t.origin} = 3 AND ${t.repliedByDebounceSeq} IS NULL`),
  ],
);

export const wecomActionJobs = pgTable(
  'wecom_action_jobs',
  {
    id: text('id').$type<WecomActionJobId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    subjectId: text('subject_id').notNull(),
    kind: text('kind').$type<WecomActionJobKind>().notNull(),
    sourceSeq: integer('source_seq').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status').$type<WecomActionJobStatus>().notNull().default('PENDING'),
    /** 短期敏感载荷或不可变回执快照（AES-256-GCM 密文或脱敏 JSON） */
    snapshotCipher: text('snapshot_cipher'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    leaseToken: text('lease_token'),
    attempts: integer('attempts').notNull().default(0),
    lastErrorCode: text('last_error_code'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_action_jobs_conn_kind_idem').on(
      t.tenantId,
      t.connectionId,
      t.kind,
      t.idempotencyKey,
    ),
    index('idx_wecom_action_jobs_tenant_subject').on(t.tenantId, t.connectionId, t.subjectId, t.kind),
    index('idx_wecom_action_jobs_scan_status_run').on(t.kind, t.status, t.nextRunAt, t.expiresAt),
  ],
);

export type WecomConnectionRow = typeof wecomConnections.$inferSelect;
export type WecomKfAccountRow = typeof wecomKfAccounts.$inferSelect;
export type WecomMemberRow = typeof wecomMembers.$inferSelect;
export type WecomCorpTagRow = typeof wecomCorpTags.$inferSelect;
export type WecomTagMappingRow = typeof wecomTagMappings.$inferSelect;
export type WecomChannelEntryRow = typeof wecomChannelEntries.$inferSelect;
export type WecomContactIdentityRow = typeof wecomContactIdentities.$inferSelect;
export type WecomSessionRow = typeof wecomSessions.$inferSelect;
export type WecomMessageRow = typeof wecomMessages.$inferSelect;
export type WecomActionJobRow = typeof wecomActionJobs.$inferSelect;
