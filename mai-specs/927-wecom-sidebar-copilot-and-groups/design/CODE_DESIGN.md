# Feature 927 供评审的代码设计附录（CODE_DESIGN）

> 所属主文：[TECH_DESIGN.md](TECH_DESIGN.md)（v4） | 风险分级：`L4` | 代码基线：`main @ b98fde1` | 版本：v4（依据第 3 轮 L4 复评报告清零全部 R3-P0-1~R3-P0-2、R3-P1-1~R3-P1-7，并顺带采纳 R3-P2-1~R3-P2-5）
> 声明：本文代码均为**供评审的设计示意与核心骨架（尚未写入生产源码，未编译/运行）**。所有跨包符号、表名、索引与端口签名均已对照真实仓库核实；核心鉴权、隔离、并发、幂等、合规、配额、SSRF/CSRF、952 绑案幂等裁决、946 三端装配与播报落库及异常恢复分支均已完整展开，不以 TODO 隐藏待审决策。

---

## 1. Shared 契约、Branded ID、`RedisKeys`、`PLAN_CATALOG` 与 927 计费项

- **目标文件**：`packages/shared/src/{ids.ts,tenant.ts,errors.ts,wecom.ts,wecom-api.ts,lead.ts,proactive-routine.ts,a2ui-catalog.ts,a2ui-actions.ts}`、`packages/shared/src/wecom-sidebar.ts`（新增）、`packages/billing/src/domain/{plans.ts,catalog-seed-data.ts}`
- **审查重点**：① `WECOM_ACTION_JOB_KINDS` 增 `'FOLLOWUP_REMINDER'`（R2-P1-2）；② `RedisKeys` 增 `wecomPublicMediaRateLimit` 与 `wecomGroupPatrolBroadcastCooldown`（共 14 类，零私有并发槽，严守 L1）；③ 10m 胶囊缓存 `storeScopeKey` 严格三态隔离（`ALL_STORES` / `{storeId}` / `GLOBAL`，R2-P0-3）；④ `WecomComplianceGuardPort.fields[].hits` 兼容 `ComplianceHit` 并经 `toComplianceAnnotations` 转 `ComplianceAnnotationItem[]`（R3-P1-3）；⑤ 3 个新增 `meterKey` 均显式 `freeOnFailure: true`。

```ts
// 1) packages/shared/src/ids.ts（拟新增 10 枚 Branded ID）
export const WecomDomainVerificationIdSchema = createBrandedIdSchema('wdv');
export const WecomSidebarAiUsageIdSchema = createBrandedIdSchema('wsau');
export const WecomSidebarEventIdSchema = createBrandedIdSchema('wsev');
export const WecomGroupIdSchema = createBrandedIdSchema('wgrp');
export const WecomGroupMemberIdSchema = createBrandedIdSchema('wgmb');
export const WecomGroupWelcomeTemplateIdSchema = createBrandedIdSchema('wgwt');
export const WecomGroupBroadcastIdSchema = createBrandedIdSchema('wgb');
export const WecomGroupBroadcastDispatchIdSchema = createBrandedIdSchema('wgbd');
export const WecomGroupBroadcastTargetIdSchema = createBrandedIdSchema('wgbt');
export const WecomGroupOwnerDailyStatIdSchema = createBrandedIdSchema('wgds');

// 2) packages/shared/src/tenant.ts（RedisKeys 新增 14 类键工厂，零私有并发槽，严守门禁 L1）
// wecomSidebarOAuthState(nonce: string) -> RedisKeys.system('wecom', `sidebar-oauth-state:${nonce}`)
// wecomSidebarSession(tenantId: TenantId, sid: string) -> RedisKeys.tenant(tenantId, 'wecom', `sidebar-sess:${sid}`)
// wecomSidebarMemberSids(tenantId: TenantId, memberId: WecomMemberId) -> RedisKeys.tenant(tenantId, 'wecom', `sidebar-member-sids:${memberId}`)
// wecomJsApiTicket(tenantId: TenantId, connectionId: WecomConnectionId, kind: 'corp' | 'agent')
//   -> RedisKeys.tenant(tenantId, 'wecom', `jsapi-ticket:${connectionId}:${kind}`)
// wecomSidebarCapsuleCache(tenantId: TenantId, storeScopeKey: 'ALL_STORES' | 'GLOBAL' | StoreId, extId: string, capsuleKey: string, stageKey: string)
//   -> RedisKeys.tenant(tenantId, 'wecom', `sidebar-capsule:${storeScopeKey}:${extId}:${capsuleKey}:${stageKey}`)
// wecomTempMediaCache(tenantId: TenantId, connectionId: WecomConnectionId, assetId: AssetId)
//   -> RedisKeys.tenant(tenantId, 'wecom', `temp-media:${connectionId}:${assetId}`)
// wecomGroupSyncCooldown(tenantId: TenantId) -> RedisKeys.tenant(tenantId, 'wecom', 'group-sync-cooldown')
// wecomGroupDirty(tenantId: TenantId, chatId: string) -> RedisKeys.tenant(tenantId, 'wecom', `group-dirty:${chatId}`)
// wecomGroupPatrolBroadcastCooldown(tenantId: TenantId, kind: 'URGENT_ROTATE' | 'DORMANT' | 'WEEKLY_ASSIST', scopeKey: string)
//   -> RedisKeys.tenant(tenantId, 'wecom', `group-patrol-bcast-cd:${kind}:${scopeKey}`) // R3-P1-1：AC-10 管家播报冷却去重
// wecomSidebarMemberRateLimit(tenantId: TenantId, memberId: WecomMemberId) -> RedisKeys.tenant(tenantId, 'wecom', `sidebar-rl:${memberId}`)
// wecomDomainProbeRateLimit(tenantId: TenantId) -> RedisKeys.tenant(tenantId, 'wecom', 'domain-probe-rl')
// wecomPublicMediaRateLimit(ip: string) -> RedisKeys.system('wecom', `public-media-rl:${ip}`) // R2-P0-2：匿名素材代理外置 IP 频控
// wecomSidebarBriefViewDedup(tenantId: TenantId, memberId: WecomMemberId, dateKey: string)
//   -> RedisKeys.tenant(tenantId, 'wecom', `sidebar-brief-dedup:${memberId}:${dateKey}`)
// wecomContactIngestLock(tenantId: TenantId, extId: string) -> RedisKeys.tenant(tenantId, 'wecom', `contact-ingest-lock:${extId}`)

// 3) packages/shared/src/{wecom.ts,wecom-sidebar.ts,lead.ts,proactive-routine.ts,a2ui-catalog.ts,a2ui-actions.ts}
// - WECOM_ACTION_JOB_KINDS 新增: 'FOLLOWUP_REMINDER'（R2-P1-2）
// - WECOM_CHANNEL_ENTRY_TYPES 新增: 'GROUP_JOIN_WAY'
// - BUILTIN_LEAD_SOURCE_CHANNELS 新增: WECOM_DIRECT: '企微好友直聊'
// - ROUTINE_TYPES / getRoutineKindByType('SCHEDULED') / ROUTINE_TYPE_LABELS 新增: 'WECOM_GROUP_HEALTH_PATROL'
// - HITL_CONVERGEABLE_CARD_COMPONENTS 新增: 'wecom_group_code_confirm', 'wecom_group_broadcast_confirm'
// - LIQUID_INSPECT_MODAL_KINDS 新增: 'wecom_group_code_poster'（配图放大复用 'media_preview' + source:'asset'）
// - R3-P1-3：packages/core-domains/src/wecom/services/wecom-compliance.helper.ts：
//     export type WecomComplianceHitItem = Pick<ComplianceHit, 'start' | 'end' | 'matchedText' | 'severity' | 'legalBasis' | 'suggestedReplacement'>;
//     WecomComplianceGuardPort.checkFields 返回 fields: ReadonlyArray<{ readonly decision: 'PASS' | 'WARN' | 'BLOCK'; readonly hits?: readonly WecomComplianceHitItem[] }>;
//     export function toComplianceAnnotations(hits: readonly WecomComplianceHitItem[]): ComplianceAnnotationItem[] {
//       return hits.map((h) => ({ start: h.start, end: h.end, matchedText: h.matchedText, severity: h.severity, reason: h.legalBasis || undefined, suggestedReplacement: h.suggestedReplacement ?? undefined }));
//     }
//     -> apps/api/src/app.ts:2017 直接传 complianceCenter.guardService 零类型冲突；apps/agent-worker/src/worker-app.ts:985 改为 { decision: f.decision, hits: f.hits } 不丢 hits！

// 4) packages/billing/src/domain/catalog-seed-data.ts（P0-4：3 个 927 聚合父计费项均显式 freeOnFailure: true）
export const WECOM_927_METER_SEEDS = [
  {
    meterKey: 'wecom.sidebar_ai_assist',
    displayName: '企微侧边栏 AI 帮回/改写/帮记（聚合父计费项）',
    mode: 'FLAT_UNIT',
    status: 'ACTIVE',
    costConfig: { mode: 'FLAT_UNIT', unitName: '积分', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 0 },
    chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 1 },
    freeOnFailure: true,
  },
  {
    meterKey: 'wecom.group_welcome_draft',
    displayName: '企微客户群入群欢迎语 AI 起草（聚合父计费项）',
    mode: 'FLAT_UNIT',
    status: 'ACTIVE',
    costConfig: { mode: 'FLAT_UNIT', unitName: '积分', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 0 },
    chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 1 },
    freeOnFailure: true,
  },
  {
    meterKey: 'wecom.group_broadcast_draft',
    displayName: '企微客户群精准群发 AI 起草（聚合父计费项）',
    mode: 'FLAT_UNIT',
    status: 'ACTIVE',
    costConfig: { mode: 'FLAT_UNIT', unitName: '积分', unitStep: 1, roundingMode: 'CEIL', unitCostMicros: 0 },
    chargeConfig: { strategy: 'FIXED_POINTS', pointsPerUnit: 1 },
    freeOnFailure: true,
  },
] as const;

// 5) packages/billing/src/domain/plans.ts（PLAN_CATALOG[plan].wecom 8 项增量扩展）
export interface WecomPlanEntitlementsV927Ext {
  readonly allowSidebarRealUse: boolean;                  // TRIAL:false | LITE/PRO/ENT:true
  readonly monthlySidebarAiAssistLimit: number | null;    // TRIAL:0 | LITE:20 | PRO/ENT:null
  readonly allowSidebarKbCandidate: boolean;              // TRIAL/LITE:false | PRO/ENT:true
  readonly maxGroupChannelCodes: number;                  // TRIAL:0 | LITE:2 | PRO:20 | ENT:200
  readonly groupWelcomeScope: 'NONE' | 'TEMPLATE_1' | 'AI_UNLIMITED'; // TRIAL:NONE | LITE:TEMPLATE_1 | PRO/ENT:AI_UNLIMITED
  readonly monthlyGroupBroadcastLimit: number;            // TRIAL/LITE:0 | PRO:15 | ENT:100
  readonly allowGroupHealthRoutine: boolean;              // TRIAL/LITE:false | PRO/ENT:true
  readonly allowCrossStoreSidebarRanking: boolean;        // TRIAL/LITE/PRO:false | ENT:true
}
```

---

## 2. 全部 10 张新增表 Drizzle Schema、`client.ts` 注册与 Migration `0062` 完整约束（R2-P0-1 / R2-P0-4 / R2-P2-2 / R2-P2-3）

- **目标文件**：`packages/db/src/schema/wecom-sidebar-groups.ts`（新增）、`packages/db/src/schema/{wecom.ts,wecom-nurture.ts,lead.ts}`（增量列）、**`packages/db/src/client.ts`**（纳入 `schema` 与 `TENANT_TABLE_REGISTRY`）、`packages/db/migrations/0062_wecom_sidebar_and_groups.sql`（新增）
- **核心不变量**：零物理外键 DDL、全中文 `COMMENT`、全部 10 表 ENABLE & FORCE RLS **复用 `0061` 模板含 `app.is_platform_admin` 放行**、`wecom_group_broadcasts.status` 对齐 928 增 `SENT` 态、`idx_wecom_gb_dispatches_pending (id)` 与 `idx_wecom_gb_dispatches_dispatched_poll (dispatched_at, id)` 匹配两路游标翻页（72h 截断）、`uq_wecom_gb_targets_daily_cap` 覆盖 `('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT')`。

```ts
// packages/db/src/schema/wecom-sidebar-groups.ts（10 张表完整定义）

// 表 1：WW_verify_*.txt 校验文件托管表（全局唯一文件名 + 单连接原子替换）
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

// 表 2：LITE 侧边栏 AI 月度共享用量与 PLG 触达表
export const wecomSidebarAiUsageMonthly = pgTable(
  'wecom_sidebar_ai_usage_monthly',
  {
    id: text('id').$type<WecomSidebarAiUsageId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    monthKey: text('month_key').notNull(), // 东八区 YYYY-MM
    usedCount: integer('used_count').notNull().default(0),
    replyCount: integer('reply_count').notNull().default(0),
    polishCount: integer('polish_count').notNull().default(0),
    noteCount: integer('note_count').notNull().default(0),
    notified80At: timestamp('notified_80_at', { withTimezone: true }),
    notified100At: timestamp('notified_100_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_wecom_sidebar_ai_usage_tenant_month').on(t.tenantId, t.monthKey)],
);

// 表 3：侧边栏采纳与助攻事件表（支持 5 分钟撤回冲销 revertedAt + 180 天清理）
export const wecomSidebarEvents = pgTable(
  'wecom_sidebar_events',
  {
    id: text('id').$type<WecomSidebarEventId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    storeId: text('store_id').$type<StoreId>(),
    wecomMemberId: text('wecom_member_id').$type<WecomMemberId>().notNull(),
    memberName: text('member_name').notNull(),
    eventKind: text('event_kind')
      .$type<'BRIEF_VIEW' | 'AI_REPLY_ADOPTED' | 'AI_POLISH_ADOPTED' | 'ASSET_SENT' | 'BRAND_CARD_SENT' | 'CRM_PROGRESS'>()
      .notNull(),
    capsuleKey: text('capsule_key'),
    leadId: text('lead_id').$type<LeadId>(),
    leadActivityId: text('lead_activity_id').$type<LeadActivityId>(),
    dealAmountCents: bigint('deal_amount_cents', { mode: 'number' }),
    revertedAt: timestamp('reverted_at', { withTimezone: true }),
    eventDateKey: text('event_date_key').notNull(), // YYYY-MM-DD 东八区
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_wecom_sidebar_events_analytics').on(t.tenantId, t.storeId, t.eventDateKey, t.eventKind, t.capsuleKey),
    index('idx_wecom_sidebar_events_member_day').on(t.tenantId, t.wecomMemberId, t.eventDateKey),
    index('idx_wecom_sidebar_events_activity')
      .on(t.tenantId, t.leadActivityId)
      .where(sql`${t.leadActivityId} IS NOT NULL`),
  ],
);

// 表 4：客户群快照表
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
    officialStatus: integer('official_status').notNull().default(0), // 0正常 1群主离职 2继承中 3已继承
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

// 表 5：客户群成员表（批量 upsert + 退群重入重置 leftAt）
export const wecomGroupMembers = pgTable(
  'wecom_group_members',
  {
    id: text('id').$type<WecomGroupMemberId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    groupId: text('group_id').$type<WecomGroupId>().notNull(),
    chatId: text('chat_id').notNull(),
    memberType: integer('member_type').notNull(), // 1企业成员 2外部联系人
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
    index('idx_wecom_group_members_active_chat').on(t.tenantId, t.chatId).where(sql`${t.leftAt} IS NULL`),
    index('idx_wecom_group_members_active_user').on(t.tenantId, t.memberUserId).where(sql`${t.leftAt} IS NULL`),
  ],
);

// 表 6：入群欢迎语素材库表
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
    attachmentJson: jsonb('attachment_json')
      .$type<{ kind: 'ASSET'; assetId: AssetId } | { kind: 'BRAND_CARD'; storeId: StoreId } | null>()
      .default(null),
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

// 表 7：客户群精准群发主单表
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
    status: text('status')
      .$type<'DRAFT' | 'PENDING_APPROVAL' | 'DISPATCHING' | 'SENT' | 'COMPLETED' | 'PARTIAL_FAILED' | 'FAILED' | 'CANCELLED'>()
      .notNull()
      .default('PENDING_APPROVAL'),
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
    index('idx_wecom_gb_approval').on(t.tenantId, t.approvalId).where(sql`${t.approvalId} IS NOT NULL`),
  ],
);

// 表 8：客户群精准群发按群主分批派发单表（含 claimId 与 952 UNKNOWN 裁决字段）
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
    dispatchStatus: text('dispatch_status')
      .$type<'PENDING' | 'DISPATCHED' | 'CONFIRMED' | 'PARTIAL_FAILED' | 'FAILED' | 'UNKNOWN'>()
      .notNull()
      .default('PENDING'),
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
    uniqueIndex('uq_wecom_gb_dispatches_owner_batch').on(t.tenantId, t.broadcastId, t.ownerWecomUserId, t.batchIndex),
    // R3-P1-7：拆分为两路部分索引：PENDING 全量恢复游标 + DISPATCHED 72h 窗口复合游标（防历史未确认行永久空扫）
    index('idx_wecom_gb_dispatches_pending')
      .on(t.id)
      .where(sql`${t.dispatchStatus} = 'PENDING'`),
    index('idx_wecom_gb_dispatches_dispatched_poll')
      .on(t.dispatchedAt, t.id)
      .where(sql`${t.dispatchStatus} = 'DISPATCHED'`),
    index('idx_wecom_gb_dispatches_bcast').on(t.tenantId, t.broadcastId),
  ],
);

// 表 9：客户群单群回执与每日 1 次硬上限唯一锁表（R2-P2-3：覆盖 REJECTED_DAILY_LIMIT 防当日重复撞锁）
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
    sentDateKey: text('sent_date_key').notNull(), // 东八区 YYYY-MM-DD
    receiptStatus: text('receipt_status')
      .$type<'QUEUED' | 'DELIVERED' | 'REJECTED_DAILY_LIMIT' | 'FAILED'>()
      .notNull()
      .default('QUEUED'),
    rejectReasonText: text('reject_reason_text'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_wecom_gb_targets_bcast_chat').on(t.tenantId, t.broadcastId, t.chatId),
    // INV-07 / R2-P2-3：部分唯一索引物理锁死每群每日 1 次上限（含企微当日已拒收态）；网关明确拒收置 FAILED 释放槽位，UNKNOWN 保持 QUEUED 锁槽
    uniqueIndex('uq_wecom_gb_targets_daily_cap')
      .on(t.tenantId, t.chatId, t.sentDateKey)
      .where(sql`${t.receiptStatus} IN ('QUEUED', 'DELIVERED', 'REJECTED_DAILY_LIMIT')`),
    index('idx_wecom_gb_targets_dispatch').on(t.tenantId, t.dispatchId),
  ],
);

// 表 10：企微官方 groupchat/statistic 群主级自然日统计表
export const wecomGroupOwnerDailyStats = pgTable(
  'wecom_group_owner_daily_stats',
  {
    id: text('id').$type<WecomGroupOwnerDailyStatId>().primaryKey(),
    tenantId: text('tenant_id').$type<TenantId>().notNull(),
    connectionId: text('connection_id').$type<WecomConnectionId>().notNull(),
    ownerWecomUserId: text('owner_wecom_userid').notNull(),
    statDateKey: text('stat_date_key').notNull(), // YYYY-MM-DD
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
    uniqueIndex('uq_wecom_group_owner_daily_stat').on(t.tenantId, t.connectionId, t.ownerWecomUserId, t.statDateKey),
    index('idx_wecom_group_owner_daily_stat_day').on(t.tenantId, t.statDateKey),
  ],
);

// R2-P0-1：0062 SQL 必须复用 0061_wecom_nurture_and_feedback.sql:415-431 模板，对以上 10 张表逐一执行：
// DO $$ DECLARE t text; BEGIN
//   FOREACH t IN ARRAY ARRAY[
//     'wecom_domain_verifications','wecom_sidebar_ai_usage_monthly','wecom_sidebar_events',
//     'wecom_groups','wecom_group_members','wecom_group_welcome_templates',
//     'wecom_group_broadcasts','wecom_group_broadcast_dispatches',
//     'wecom_group_broadcast_targets','wecom_group_owner_daily_stats'
//   ] LOOP
//     EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
//     EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
//     EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
//     EXECUTE format(
//       'CREATE POLICY tenant_isolation ON %I USING (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true)) WITH CHECK (current_setting(''app.is_platform_admin'', true) = ''true'' OR tenant_id = current_setting(''app.current_tenant_id'', true))',
//       t
//     );
//   END LOOP;
// END $$;
//
// R2-P0-1：并在 packages/db/src/client.ts 显式导入与合并 schema：
//   import * as wecomSidebarGroupsSchema from './schema/wecom-sidebar-groups.js';
//   export const schema = { ...existing, ...wecomSidebarGroupsSchema };
//   -> 自动纳入 TENANT_TABLE_REGISTRY 激活 TenantIsolationViolationError 运行时租户守卫。
//
// 并对 lead_activities 执行：
// ALTER TABLE lead_activities ADD COLUMN idempotency_key text;
// CREATE UNIQUE INDEX uq_lead_activities_tenant_idem ON lead_activities(tenant_id, idempotency_key)
//   WHERE idempotency_key IS NOT NULL;
```

---

## 3. 双轨侧边栏鉴权、AND 防 CSRF、唯一 `/bind` 加固、`saveConnection` 换主体清理与防绕过 SSRF 体检（R2-P0-3 / R2-P1-4 / R2-P1-5 / R2-P1-6 / R2-P2-2 / R2-P2-5）

- **目标文件**：`apps/api/src/modules/wecom/wecom-sidebar-auth.guard.ts`（新增）、`packages/core-domains/src/wecom/services/{wecom-sidebar-auth.service.ts,wecom-connection.service.ts}`
- **审查重点**：① 拦 `!tenant || INACTIVE/TRIAL/ARCHIVED/isFrozen`、`!sub || INACTIVE/ARCHIVED`、`platform_admin`；② Cookie 写路由强制 **AND** 校验 `Origin`/`Referer` 白名单 + `X-Requested-With: XMLHttpRequest`，Cookie `secure` 复用 `resolveCookieSecure(env)`，`/auth/authorize` `redirect_uri` 锁 DB `conn.sidebarDomain`，`/auth/exchange` 校验 `storedState.corpId === body.corpId` 与 `timingSafeEqual`；③ 明确 `COLLABORATOR` `TenantContext` 构造契约与 `storeScope.isMultiStore`；④ 收口唯一既有 `PATCH /scrm/members/:id/bind`（禁店长劫持原 `tenant_owner`/他店成员，变更后事务外驱逐）与 `saveConnection` 换 `corpId` 同事务清理校验文件/Epoch/巡检；⑤ 体检补全保留段 + DNS 2s 超时 + `agent: false`。

```ts
export interface WecomSidebarPrincipal {
  readonly sessionId: string;
  readonly tenantId: TenantId;
  readonly connectionId: WecomConnectionId;
  readonly wecomMemberId: WecomMemberId;
  readonly wecomUserId: string;
  readonly memberName: string;
  readonly identityTrack: 'BOUND_USER' | 'COLLABORATOR';
  readonly boundUserId: UserId | null;
  readonly boundRole: 'tenant_owner' | 'store_manager' | 'store_operator' | null;
  readonly planCode: PlanCode;
  readonly tenantReadOnly: boolean;
  readonly storeScope: {
    readonly resolvedStoreId: StoreId | null;
    readonly isUnassignedMultiStore: boolean;
    /** R2-P2-2：基于 LIMIT 2 采样判定是否多店，避免误作真实门店总数 */
    readonly isMultiStore: boolean;
    readonly lastPickedStoreId: StoreId | null;
  };
  readonly epoch: number;
}

/** R2-P0-3：三态胶囊缓存键严格隔离多店老板与未分店协作者 */
export function resolveSidebarCapsuleScopeKey(principal: WecomSidebarPrincipal): 'ALL_STORES' | 'GLOBAL' | StoreId {
  if (principal.boundRole === 'tenant_owner' && !principal.storeScope.resolvedStoreId) {
    return 'ALL_STORES';
  }
  return principal.storeScope.resolvedStoreId ?? 'GLOBAL';
}

/** R2-P1-4：明确 BOUND_USER 与 COLLABORATOR 构造 TenantContext 的统一契约（供计费/模型/980 复用） */
export function buildSidebarTenantContext(
  principal: WecomSidebarPrincipal,
  traceId: TraceId,
): TenantContext {
  return {
    traceId,
    tenantId: principal.tenantId,
    userId: principal.identityTrack === 'BOUND_USER' && principal.boundUserId
      ? principal.boundUserId
      : ('usr_system_wecom' as UserId),
    role: principal.identityTrack === 'BOUND_USER' && principal.boundRole
      ? principal.boundRole
      : 'store_operator',
    storeId: principal.storeScope.resolvedStoreId ?? undefined,
    entitlements: { planCode: principal.planCode },
  };
}

/** R2-P1-5：Cookie 写路由 AND 语义 CSRF 校验（x-wecom-sidebar-token 非 Cookie 鉴权不经此守卫） */
export function assertSidebarCookieCsrf(req: FastifyRequest, allowedOrigins: readonly string[]): void {
  const originHeader = req.headers.origin;
  const refererHeader = req.headers.referer;
  const candidateOrigin = originHeader
    ? originHeader.toLowerCase()
    : refererHeader
      ? (() => { try { return new URL(refererHeader).origin.toLowerCase(); } catch { return ''; } })()
      : '';
  const hasValidOrigin = Boolean(candidateOrigin) && allowedOrigins.includes(candidateOrigin);
  const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  if (!hasValidOrigin || !hasCustomHeader) {
    throw AppError.forbidden('非法跨站请求，请在企业微信侧边栏内重试');
  }
}

/** 写入会话并刷新成员集合 12h TTL（防集合无限膨胀）；Set-Cookie 复用 resolveCookieSecure(env)（R2-P1-5） */
export async function issueSidebarSessionRedis(
  redis: RedisHandle['client'],
  input: { readonly tenantId: TenantId; readonly sid: string; readonly connectionId: WecomConnectionId; readonly wecomMemberId: WecomMemberId; readonly epoch: number },
): Promise<void> {
  const TTL_SEC = 12 * 3600;
  const sessKey = RedisKeys.wecomSidebarSession(input.tenantId, input.sid);
  const setKey = RedisKeys.wecomSidebarMemberSids(input.tenantId, input.wecomMemberId);
  await redis
    .multi()
    .set(sessKey, JSON.stringify({ connectionId: input.connectionId, wecomMemberId: input.wecomMemberId, epoch: input.epoch }), 'EX', TTL_SEC)
    .sadd(setKey, input.sid)
    .expire(setKey, TTL_SEC)
    .exec();
}

/**
 * 实时鉴权守卫（R2-P0-3 + R2-P1-5 + R2-P2-2 + R3-P2-2）：
 * - 拦 !tenant / INACTIVE / TRIAL / ARCHIVED / isFrozen、!sub / INACTIVE / TRIAL / ARCHIVED / !allowSidebarRealUse、platform_admin；
 * - tenantReadOnly 覆盖 tenant.status === 'FROZEN_READONLY' || sub.status === 'FROZEN_READONLY'；
 * - 路由层支持显式 isWriteAction?: boolean（POST /js-sdk/sign 设 false 保留 CSRF 且在只读欠费态放行）；
 * - 事务内零 Redis I/O，事务外执行驱逐；O(1) 门店判定返回 isMultiStore。
 */
export async function verifySidebarSessionLive(
  deps: { db: LingShuDb; redis: RedisHandle['client'] },
  rawToken: string,
  opts: { readonly isWriteAction: boolean },
): Promise<WecomSidebarPrincipal> {
  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0 || dotIdx === rawToken.length - 1) {
    throw AppError.unauthorized('请重新在企业微信侧边栏打开');
  }
  const parsedTid = TenantIdSchema.safeParse(rawToken.slice(0, dotIdx));
  const sid = rawToken.slice(dotIdx + 1);
  if (!parsedTid.success || !sid) {
    throw AppError.unauthorized('请重新在企业微信侧边栏打开');
  }
  const tenantId = parsedTid.data;
  const sessRaw = await deps.redis.get(RedisKeys.wecomSidebarSession(tenantId, sid));
  if (!sessRaw) throw AppError.unauthorized('侧边栏登录状态已失效，请重新打开');
  const cached = JSON.parse(sessRaw) as { connectionId: WecomConnectionId; wecomMemberId: WecomMemberId; epoch: number };

  type LiveCheckResult =
    | { readonly ok: true; readonly principal: WecomSidebarPrincipal }
    | { readonly ok: false; readonly evict: 'MEMBER' | 'SINGLE' | 'NONE'; readonly error: AppError };

  const verdict = await withTenantTransaction<LiveCheckResult>(deps.db, tenantId, async (tx) => {
    const [tenant, sub, conn, member] = await Promise.all([
      tenantRepository.findById(tx, tenantId),
      subscriptionRepository.findByTenant(tx, tenantId),
      wecomConnectionRepository.findActiveByTenant(tx, tenantId),
      wecomConnectionRepository.findMemberById(tx, tenantId, cached.wecomMemberId),
    ]);

    if (
      !tenant ||
      tenant.status === 'INACTIVE' ||
      tenant.status === 'TRIAL' ||
      tenant.status === 'ARCHIVED' ||
      tenant.isFrozen
    ) {
      return { ok: false, evict: 'MEMBER', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业账号未激活或已冻结' }) };
    }
    if (!sub || sub.status === 'INACTIVE' || sub.status === 'TRIAL' || sub.status === 'ARCHIVED') {
      return { ok: false, evict: 'SINGLE', error: AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '企业订阅未生效或已失效，请联系老板升级或续费', action: 'UPGRADE_PLAN' }) };
    }
    const ent = getWecomPlanEntitlements(sub.planCode);
    if (!ent.allowSidebarRealUse) {
      return { ok: false, evict: 'SINGLE', error: AppError.of({ code: 'WECOM_PLAN_REQUIRED', httpStatus: 403, message: '当前体验版暂不支持真实侧边栏，请联系老板升级套餐', action: 'UPGRADE_PLAN' }) };
    }
    if (!conn || conn.id !== cached.connectionId || conn.status !== 'ACTIVE') {
      return { ok: false, evict: 'MEMBER', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业微信连接已失效' }) };
    }
    if (conn.sidebarRevocationEpoch !== cached.epoch) {
      return { ok: false, evict: 'SINGLE', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '登录权限已更新，请重新打开侧边栏' }) };
    }
    if (!member || !member.isActive) {
      return { ok: false, evict: 'MEMBER', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '你的企微账号未在职，暂无法使用企微侧边栏' }) };
    }

    let boundRole: WecomSidebarPrincipal['boundRole'] = null;
    let effectiveStoreId: StoreId | null = member.storeId;
    if (member.boundUserId) {
      const user = await userRepository.findById(tx, tenantId, member.boundUserId);
      if (!user || user.status !== 'ACTIVE' || user.role === 'platform_admin') {
        return { ok: false, evict: 'MEMBER', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '绑定的灵枢账号不可用，请联系管理员处理' }) };
      }
      boundRole = user.role as WecomSidebarPrincipal['boundRole'];
      effectiveStoreId = boundRole === 'tenant_owner' ? null : ((user.storeId as StoreId | null) ?? member.storeId);
    } else if (!conn.sidebarAllowAllActiveMembers) {
      return { ok: false, evict: 'MEMBER', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '企业暂未开启全员使用权限，请联系门店管理员绑定账号' }) };
    }

    let resolvedStoreId: StoreId | null = null;
    let isUnassignedMultiStore = false;
    let isMultiStore = false;
    if (boundRole === 'tenant_owner') {
      const sample = await storeRepository.listActiveSample(tx, tenantId, 2);
      isMultiStore = sample.length > 1;
      resolvedStoreId = sample.length === 1 ? (sample[0]!.id as StoreId) : null;
      isUnassignedMultiStore = false;
    } else if (effectiveStoreId) {
      const st = await storeRepository.findById(tx, tenantId, effectiveStoreId);
      if (!st || st.deletedAt || st.status !== 'ACTIVE') {
        return { ok: false, evict: 'NONE', error: AppError.of({ code: 'WECOM_SIDEBAR_ACCESS_DENIED', httpStatus: 403, message: '当前所属门店已冻结，暂不可操作' }) };
      }
      resolvedStoreId = effectiveStoreId;
    } else {
      const sample = await storeRepository.listActiveSample(tx, tenantId, 2);
      isMultiStore = sample.length > 1;
      if (sample.length === 1) resolvedStoreId = sample[0]!.id as StoreId;
      else if (sample.length > 1) isUnassignedMultiStore = true;
    }

    const tenantReadOnly = tenant.status === 'FROZEN_READONLY' || sub.status === 'FROZEN_READONLY';
    if (tenantReadOnly && opts.isWriteAction) {
      return { ok: false, evict: 'NONE', error: AppError.of({ code: 'TENANT_FROZEN_READONLY', httpStatus: 403, message: '企业账户处于只读欠费状态，暂不可执行写操作' }) };
    }

    return {
      ok: true,
      principal: {
        sessionId: sid,
        tenantId,
        connectionId: conn.id,
        wecomMemberId: member.id,
        wecomUserId: member.wecomUserId,
        memberName: member.name,
        identityTrack: member.boundUserId ? 'BOUND_USER' : 'COLLABORATOR',
        boundUserId: member.boundUserId,
        boundRole,
        planCode: sub.planCode,
        tenantReadOnly,
        storeScope: { resolvedStoreId, isUnassignedMultiStore, isMultiStore, lastPickedStoreId: member.lastPickedStoreId },
        epoch: conn.sidebarRevocationEpoch,
      },
    };
  });

  if (!verdict.ok) {
    if (verdict.evict === 'MEMBER') await evictSidebarSessionsForMember(deps.redis, tenantId, cached.wecomMemberId);
    else if (verdict.evict === 'SINGLE') await deps.redis.del(RedisKeys.wecomSidebarSession(tenantId, sid));
    throw verdict.error;
  }
  return verdict.principal;
}

/**
 * R2-P0-3 & R2-P1-6 & R3-P2-3：wecomConnectionService.bindMember（唯一既有 PATCH /scrm/members/:id/bind）与 saveConnection 换主体清理：
 * 1) bindMember / assignMembersByDepartments：
 *    - 入口显式校验 ent.allowRealBinding（TRIAL 抛 403 WECOM_PLAN_REQUIRED）与 assertPermission(ctx, 'connector.manage')；
 *    - 无论操作者是老板或店长，均校验：
 *      - 非空 patch.boundUserId 存在且 status === 'ACTIVE' && role !== 'platform_admin'；
 *      - 非空 patch.storeId 属于 ctx.tenantId 且 status === 'ACTIVE' && deletedAt === null；
 *    - 若 ctx.role !== 'tenant_owner'（店长）：
 *      - 查目标 member；若 member.storeId && member.storeId !== ctx.storeId -> 403；
 *      - 若 member.boundUserId 非空：查原绑定用户，若 origUser.role === 'tenant_owner' || (origUser.storeId && origUser.storeId !== ctx.storeId) -> 403（禁店长劫持多店老板）；
 *      - 若 patch.storeId 非空且 !== ctx.storeId -> 403；
 *      - 若 patch.boundUserId 非空：强校验 targetUser.role !== 'tenant_owner' && targetUser.storeId === ctx.storeId -> 否则 403；
 *    - 事务提交后于事务外执行 evictSidebarSessionsForMember(redis, ctx.tenantId, memberId)。
 * 2) saveConnection（L214-220 切换 corpId 断开旧连接分支）：
 *    同事务 deleteDomainVerificationByConnection(tx, tenantId, existing.id)、自增 sidebarRevocationEpoch 并暂停 WECOM_GROUP_HEALTH_PATROL。
 * 3) R3-P2-4：apps/api/src/config/env.ts EnvSchema.superRefine 在 NODE_ENV === 'production' 强校验 WECOM_PUBLIC_MEDIA_BASE_URL 为非 localhost/127.0.0.1 的合法 https:// URL。
 */

/** R2-P2-5：一键连通性体检防 SSRF 守卫（补齐保留段 + DNS 2s 超时 + agent: false） */
export async function probeVerifyFilePinnedIp(domain: string, fileName: string, expectedContent: string): Promise<void> {
  const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
  if (!HOSTNAME_RE.test(domain) || domain.toLowerCase() === 'localhost') {
    throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 400, message: '请输入合法的公网已备案子域名' });
  }
  const [v4s, v6s] = await withTimeout(
    Promise.all([
      dns.promises.resolve4(domain).catch(() => [] as string[]),
      dns.promises.resolve6(domain).catch(() => [] as string[]),
    ]),
    2000,
    'DNS 解析超时',
  );
  const allIps = [...v4s, ...v6s];
  if (allIps.length === 0 || allIps.some((ip) => isBlockedPrivateOrReservedIp(ip))) {
    // 拒绝：10/8, 127/8, 169.254/16, 172.16/12, 192.168/16, 100.64/10, 0/8, 192.0.0.0/24, 198.18.0.0/15, 224/4, 240.0.0.0/4,
    // ::/128, ::1, 64:ff9b::/96, 2001:db8::/32, fc00::/7, fe80::/10, ff00::/8, ::ffff:0:0/96
    throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 400, message: '域名解析指向受限或内网地址，请检查 CNAME 解析' });
  }
  const verifiedIp = allIps[0]!;
  // 绑已校验公网 IP 直连（agent: false 禁连接池复用），封死 DNS Rebinding；禁 3xx；超时 3s；流读超 4096 字节立即 destroy()
  const { statusCode, body } = await httpsGetPinned({
    host: verifiedIp, port: 443, path: `/${fileName}`, servername: domain, hostHeader: domain, agent: false, timeoutMs: 3000, maxBytes: 4096,
  });
  if (statusCode >= 300 && statusCode < 400) {
    throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: '校验文件不可返回重定向，请确认网关直出根路径' });
  }
  if (statusCode !== 200 || body.trim() !== expectedContent.trim()) {
    throw AppError.of({ code: 'WECOM_DOMAIN_PROBE_FAILED', httpStatus: 422, message: `域名校验文件未通过验证（HTTP ${statusCode}）` });
  }
}
```

---

## 4. 单聊副驾驶：未分店素材防越权与 `searchSidebarAssets`、先原子扣次后扣分（含失败精准补偿与提交后 PLG）与 1A(30天)+2A 媒体降级（R3-P0-1 / R2-P0-2 / R2-P1-4）

- **目标文件**：`packages/core-domains/src/wecom/services/{wecom-sidebar-copilot.service.ts,wecom-public-media.service.ts}`（新增）、`packages/db/src/repositories/assets/distribution.ts`、`packages/core-domains/src/assets/distribution.ts`、`packages/core-domains/src/wecom/ports.ts`（`downloadAssetBuffer` 扩 3 参 + `searchSidebarAssets`）、`apps/api/src/app.ts`
- **审查重点**：① 升级 `resolveAssetsForWecomDispatch`（`ctx.role !== 'tenant_owner' && storeId === null` 拦截 `row.storeId !== null`）+ 新增免 `verifyActor`、支持三态 `AssetRange` 与 `IMAGE+VIDEO` 及 1A `cover` 缩略图的 `searchSidebarAssets` + `POST /media/prepare` 非老板锁 `resolvedStoreId`（R3-P0-1）；② 预检对齐 2 点；③ `settleAggregatedCommit` 成功后才触发 PLG 打标与双轨播报，commit 失败且 `rel.status === 'RELEASED'` 时精准补偿 `GREATEST(0, used_count - 1)`；④ 1A 代理绕开 `fileQueryPort` 直查 `tenants` + `media_assets(ACTIVE+PASS)` + `storage_files(CONFIRMED & deleted_at IS NULL)`，视频封面联查 `cover_file_id`（空则回落默认静图），`/meta` 仅允 `kind='preview'` 且子 URL 继承原 `exp` 禁续期，`news` 严格拼装绝对 `https://` 基址。

```ts
// 0) R3-P0-1：packages/core-domains/src/assets/distribution.ts（封死未分店越权 + 新增 searchSidebarAssets）
// a) 升级 resolveAssetsForWecomDispatch（L141）：
//    if (ctx.role !== 'tenant_owner' && storeId === null && row.storeId !== null) {
//      throw AppError.forbidden('未分配门店成员仅可使用全品牌通用素材，不可使用门店专属素材');
//    }
//    if (storeId && row.storeId && row.storeId !== storeId) {
//      throw AppError.forbidden('不可跨门店使用其他门店专属素材');
//    }
// b) 新增 searchSidebarAssets(tenantId: TenantId, range: AssetRange, input: { q?: string; limit?: number })：
//    - 跳过 verifyActor（允许 COLLABORATOR userId:'usr_system_wecom' 正常检索）；
//    - 底层 packages/db/src/repositories/assets/distribution.ts 新增 searchSidebarAssetsRows(tx, tenantId, range, query)：
//      复用 library.ts visible(range) 三态过滤（undefined=全租户, StoreId=本店+全局, null=仅全局 storeId IS NULL），
//      强制 media_assets(status='ACTIVE' AND light='PASS') INNER JOIN storage_files(status='CONFIRMED' AND deleted_at IS NULL)，
//      支持 mediaType IN ('IMAGE', 'VIDEO')，返回 assetId/title/mediaType/mimeType/fileSize/providerCode/storageKey/coverFileId；
//    - 调用侧（wecom-sidebar-copilot.service.ts GET /assets）传：
//      range = principal.boundRole === 'tenant_owner' && !principal.storeScope.resolvedStoreId
//        ? undefined
//        : (principal.storeScope.resolvedStoreId ?? null);
//      并以 1A 短时 cover 代理 URL（kind: 'cover', ttlSeconds: 1800）构造每条素材的 thumbUrl；
// c) POST /api/v1/wecom-sidebar/media/prepare：
//    - 对非老板（principal.boundRole !== 'tenant_owner'）强锁 effectiveStoreId = principal.storeScope.resolvedStoreId，
//      彻底忽略/拒绝请求体 body.storeId（未分店协作者不可发他店 BRAND_CARD，且 ASSET 经升级后的 resolveAssetsForWecomDispatch 强校验）。

/**
 * R2-P1-4：单聊 AI 帮回/改写核心计费与配额执行顺序（零资损 + 零烧次 + 零 PLG 误发）：
 * 1) 三态隔离 10m 缓存命中（并复核配套素材仍 ACTIVE+PASS）-> 0 扣次 0 扣分直返
 * 2) 只读预检：余额 >= 2 点 (对齐 Hold, 禁 -50 透支) + LITE 查 PG used_count < 20 + 单成员频控
 * 3) estimateAndHold(meterKey: 'wecom.sidebar_ai_assist', quantity: 2, allowOverdraft: false)
 * 4) LLM 生成 + 980 合规检查 (回传 ComplianceAnnotationItem[])
 * 5) 若 LITE：先执行 PG 条件原子扣次 (WHERE used_count < 20)，暂不写 PLG 标记
 * 6) 扣次成功后执行 settleAggregatedCommit(capOverdraftAtLimit: true)
 * 7) commit 成功后：若 LITE 达 80%/100% 再落 notified80At/100At + 写 946 站内播报 + 旁路投递企微战报（失败仅 warn）
 * 8) catch：未 settled 时调 rel = releaseHold；仅当 quotaIncremented && rel.status === 'RELEASED' 时 PG 补偿减次！
 */
export async function executeSidebarAiWithZeroOverdraft<T>(
  deps: SidebarAiBillingDeps,
  ctx: TenantContext,
  input: {
    readonly planCode: PlanCode;
    readonly liteLimit: number | null; // LITE=20, PRO/ENT=null
    readonly kind: 'REPLY' | 'POLISH' | 'NOTE';
    readonly idempotencyKey: string;
    readonly runLlmAndCompliance: (billingRef: WecomAggregatedBillingRef) => Promise<{
      readonly result: T;
      readonly actualPoints: number;
      readonly costCnyMicros: number;
      readonly breakdown: readonly WecomBillingBreakdownItem[];
    }>;
  },
): Promise<{ readonly data: T; readonly quotaRemaining: number | null }> {
  const now = new Date();
  const monthKey = formatYearMonthInShanghai(now);

  // 1) 最前置只读检查（R2-P1-4：对齐 estimateAndHold 的 2 点）
  await assertWecomNurtureCreditOrThrow(deps.creditQuery, ctx, 2);
  if (input.liteLimit !== null) {
    const currentUsed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      wecomSidebarRepository.getMonthlyAiUsedCount(tx, ctx.tenantId, monthKey),
    );
    if (currentUsed >= input.liteLimit) {
      throw AppError.of({
        code: 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED',
        httpStatus: 403,
        message: '本月全店 AI 助手体验次数已用完（20/20，含帮回、改写与帮记），请联系老板升级套餐。',
        action: 'UPGRADE_PLAN',
      });
    }
  }

  // 2) 零透支预冻结（meterKey 显式 freeOnFailure: true）
  const hold = await deps.meteringService.estimateAndHold(ctx, {
    meterKey: 'wecom.sidebar_ai_assist',
    estimatedUsage: { mode: 'FLAT_UNIT', quantity: 2 },
    idempotencyKey: input.idempotencyKey,
    allowOverdraft: false,
  });

  let settled = false;
  let quotaIncremented = false;
  let usageRowId: WecomSidebarAiUsageId | null = null;
  let usedAfterIncrement = 0;

  try {
    const executed = await input.runLlmAndCompliance({
      holdId: hold.holdId,
      meterKey: 'wecom.sidebar_ai_assist',
      idempotencyKey: input.idempotencyKey,
    });

    // 3) 先 PG 条件原子扣次（暂不触发 PLG，待 commit 成功后统一落标与播报）
    let quotaRemaining: number | null = null;
    if (input.liteLimit !== null) {
      const limit = input.liteLimit;
      const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        wecomSidebarRepository.incrementMonthlyAiUsageIfUnderLimit(tx, ctx.tenantId, {
          monthKey,
          limit,
          kind: input.kind,
          now,
        }),
      );
      if (!row) {
        throw AppError.of({
          code: 'WECOM_SIDEBAR_AI_QUOTA_EXCEEDED',
          httpStatus: 403,
          message: '本月全店 AI 助手体验次数已用完（20/20），请联系老板升级套餐。',
          action: 'UPGRADE_PLAN',
        });
      }
      quotaIncremented = true;
      usageRowId = row.id;
      usedAfterIncrement = row.usedCount;
      quotaRemaining = Math.max(0, limit - row.usedCount);
    }

    // 4) 扣次成功后执行方案 A 不可逆聚合结算
    await deps.meteringService.settleAggregatedCommit(ctx, {
      holdId: hold.holdId,
      actualPoints: executed.actualPoints,
      costCnyMicros: executed.costCnyMicros,
      breakdown: executed.breakdown,
      capOverdraftAtLimit: true,
    });
    settled = true;

    // 5) R2-P1-4：仅在 settleAggregatedCommit 成功后触发 PLG 标记、946 站内播报与企微旁路战报
    if (quotaIncremented && usageRowId && input.liteLimit !== null) {
      const limit = input.liteLimit;
      const milestone = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const claimed = await wecomSidebarRepository.claimPlgMilestoneIfDue(tx, ctx.tenantId, {
          usageRowId,
          usedCount: usedAfterIncrement,
          limit,
          now,
        });
        if (claimed) {
          await pushPlgBroadcastToOwnerInTx(tx, ctx.tenantId, { milestone: claimed, usedCount: usedAfterIncrement, limit, now });
        }
        return claimed;
      }).catch((err) => {
        deps.logger.warn({ err, traceId: ctx.traceId, tenantId: ctx.tenantId }, 'PLG 站内播报写入异常（主请求已成功）');
        return null;
      });
      if (milestone) {
        await deps.jobQueue
          .enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.WECOM_PLG_BOSS_NOTIFY,
            {
              traceId: ctx.traceId,
              tenantId: ctx.tenantId,
              idempotencyKey: `wecom:plg:${ctx.tenantId}:${monthKey}:${milestone}`,
              deliveryId: buildFreshDeliveryId(),
              triggerSource: 'event',
              payload: { monthKey, milestone, usedCount: usedAfterIncrement, limit },
            },
            { attempts: 3 },
          )
          .catch((err) => deps.logger.warn({ err, traceId: ctx.traceId, tenantId: ctx.tenantId }, 'PLG 企微战报旁路入队失败（已写站内播报）'));
      }
    }

    return { data: executed.result, quotaRemaining };
  } catch (err) {
    if (!settled) {
      // 严守门禁 E1：严格经计量层合规释冻入口释放 Hold
      const rel = await deps.meteringService
        .releaseHold(ctx, {
          holdId: hold.holdId,
          failureReason: err instanceof AppError ? err.code : 'SIDEBAR_AI_FAILED',
        })
        .catch(() => null);
      // R2-P1-4：仅当确认释冻成功 (status === 'RELEASED') 时补偿减回 LITE 月度次数，杜绝 commit 失败烧次
      if (quotaIncremented && rel?.status === 'RELEASED') {
        await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
          wecomSidebarRepository.decrementMonthlyAiUsageCompensate(tx, ctx.tenantId, {
            monthKey,
            kind: input.kind,
            now: new Date(),
          }),
        ).catch((compErr) => deps.logger.warn({ compErr, traceId: ctx.traceId, tenantId: ctx.tenantId }, 'LITE 扣次补偿失败'));
      }
    }
    throw err;
  }
}

/**
 * R2-P0-2（1A[30天] + 2A 完整安全代理与绝对 URL 拼装）：
 * - Token payload: { tid, aid, kind: 'preview' | 'file' | 'cover', exp }，HMAC 验签强制 timingSafeEqual + Zod safeParse；
 * - GET /api/v1/public/wecom-media/:token 只接受 kind='file'|'cover'；
 * - GET /api/v1/public/wecom-media/:token/meta 只接受 kind='preview'，返回的子 URL 严格继承原 token.exp（remainingTtl = exp - nowSec，禁续期！）；
 * - 底层经 @lingshu/core-domains/assets 新增只读端口 resolveAssetForPublicWecomProxy（绕开 fileQueryPort）：
 *     同事务强校验 tenants(status!=='ARCHIVED' && !isFrozen) + media_assets(status==='ACTIVE' && light==='PASS')
 *     + storage_files(status==='CONFIRMED' && deleted_at IS NULL)；
 *     kind==='cover' 且 mediaType==='VIDEO' 时联查 cover_file_id，为空回落内置默认视频封面静图（绝不 302 .mp4）；
 * - news 卡片绝对 https:// 基址：优先 https://${conn.sidebarDomain}，兜底 WECOM_PUBLIC_MEDIA_BASE_URL；
 * - 响应头：Cache-Control: private, no-store | X-Content-Type-Options: nosniff | Referrer-Policy: no-referrer | X-Robots-Tag: noindex, nofollow。
 */
export async function prepareSidebarMediaPayload(
  deps: {
    redis: RedisHandle['client'];
    gateway: WecomGatewayPort;
    assetSearchPort: WecomAssetSearchPort; // downloadAssetBuffer(storageKey, providerCode?, mimeType?) 3 参
    publicMediaSigner: {
      signAssetUrls(input: {
        readonly tenantId: TenantId;
        readonly assetId: AssetId;
        readonly baseUrl: string; // 优先 https://${conn.sidebarDomain}，兜底 env.WECOM_PUBLIC_MEDIA_BASE_URL
        readonly ttlSeconds?: number;
      }): { readonly previewPageUrl: string; readonly coverProxyUrl: string };
    };
  },
  ctx: TenantContext,
  input: {
    readonly connectionId: WecomConnectionId;
    readonly publicMediaBaseUrl: string;
    readonly creds: WecomDecryptedCredentials;
    readonly asset: {
      readonly assetId: AssetId;
      readonly title: string;
      readonly mediaType: 'IMAGE' | 'VIDEO';
      readonly mimeType: string;
      readonly fileSize: number;
      readonly providerCode: StorageProviderCode;
      readonly storageKey: string;
    };
  },
): Promise<
  | { readonly sendMode: 'image' | 'video'; readonly mediaId: string }
  | { readonly sendMode: 'news'; readonly newsPayload: { readonly title: string; readonly desc: string; readonly url: string; readonly picurl: string }; readonly degradedReason: string }
> {
  const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 10 * 1024 * 1024;
  const THIRTY_DAYS_SEC = 30 * 86400;

  const imageTooLarge = input.asset.mediaType === 'IMAGE' && input.asset.fileSize > MAX_IMAGE_BYTES;
  const videoNeedsDegrade = input.asset.mediaType === 'VIDEO' && (input.asset.mimeType !== 'video/mp4' || input.asset.fileSize > MAX_VIDEO_BYTES);
  if (imageTooLarge || videoNeedsDegrade) {
    const signed = deps.publicMediaSigner.signAssetUrls({
      tenantId: ctx.tenantId,
      assetId: input.asset.assetId,
      baseUrl: input.publicMediaBaseUrl,
      ttlSeconds: THIRTY_DAYS_SEC,
    });
    return {
      sendMode: 'news',
      newsPayload: {
        title: input.asset.title,
        desc: input.asset.mediaType === 'VIDEO' ? '点击查看高清实拍视频' : '点击查看高清实拍原图',
        url: signed.previewPageUrl,
        picurl: signed.coverProxyUrl,
      },
      degradedReason: imageTooLarge ? '图片超 2MB 企微上限，已自动转为图文预览卡发送' : '视频超 10MB 或格式受限，已自动转为图文预览卡发送',
    };
  }

  const cacheKey = RedisKeys.wecomTempMediaCache(ctx.tenantId, input.connectionId, input.asset.assetId);
  const cachedMediaId = await deps.redis.get(cacheKey);
  if (cachedMediaId) {
    return { sendMode: input.asset.mediaType === 'VIDEO' ? 'video' : 'image', mediaId: cachedMediaId };
  }

  const downloaded = await deps.assetSearchPort.downloadAssetBuffer(input.asset.storageKey, input.asset.providerCode, input.asset.mimeType);
  const uploaded = await deps.gateway.uploadTempMedia(ctx.tenantId, input.connectionId, input.creds, {
    type: input.asset.mediaType === 'VIDEO' ? 'video' : 'image',
    buffer: downloaded.buffer,
    filename: downloaded.filename,
    tokenScope: 'app',
  });
  await deps.redis.set(cacheKey, uploaded.mediaId, 'EX', 60 * 3600);
  return { sendMode: input.asset.mediaType === 'VIDEO' ? 'video' : 'image', mediaId: uploaded.mediaId };
}
```

---

## 5. 944 `LeadSidebarPort`、未分店协作者入池局部上下文、跨域解耦 Outbox 与 930/928 `is_friend` 全链路闭环（R3-P0-2 / R3-P1-2 / R2-P1-1 / R2-P1-2）

- **目标文件**：`packages/core-domains/src/lead/lead-sidebar.port.ts`（新增）、`packages/core-domains/src/wecom/services/{wecom-sidebar-copilot.service.ts,wecom-welcome.service.ts,wecom-identity.service.ts,wecom-wakeup.service.ts}`（修改）、`packages/db/src/repositories/{wecom-identity.repository.ts,wecom-nurture-sync.repository.ts}`（修改）、`packages/core-domains/src/lead/lead-sla-sweep.service.ts` & `apps/job-worker/src/handlers/wecom.handlers.ts`（修改）
- **审查重点**：① `ensureLeadArchivedForExternalContact` 先验活跃门店再仅对 `leadIngestPort.ingestLead` 传 `{ ...sidebarCtx, storeId: targetStoreId }`，且 `LeadSidebarPort` 以企微多跟进人归属为授权真源严禁调用 `assertLeadStoreAccess`（R3-P0-2）；② `wecom-identity.service.ts:96` 唤醒 `WAIT_FRIEND` `TAG` 收紧为 `if (identity.isFriend && identity.contactExternalUserId)`（R3-P1-2）；③ `LeadSlaSweepService` 通过注入回调解耦跨域表直插，写 `wecom_action_jobs(kind: 'FOLLOWUP_REMINDER')`，无站内接收人也计入 `followUpAlertedIds`（R2-P1-2）。

```ts
// 0) R3-P0-2：未分店协作者入池局部上下文（彻底消除 100% 403 死锁，不削弱全局 assertLeadStoreAccess）
export async function ensureLeadArchivedForExternalContact(
  deps: { db: LingShuDb; lock: DistributedLockPort; wecomIdentityService: ReturnType<typeof createWecomIdentityService> },
  principal: WecomSidebarPrincipal,
  sidebarCtx: TenantContext, // 注意：未分店协作者此处 storeId === undefined（保护 KB/素材隔离）
  input: { readonly externalUserId: string; readonly pickedStoreId?: StoreId | null },
): Promise<{ readonly leadId: LeadId }> {
  // 已分店成员强锁 resolvedStoreId；仅 isUnassignedMultiStore 或老板可传 pickedStoreId
  const targetStoreId =
    principal.storeScope.resolvedStoreId ??
    (principal.storeScope.isUnassignedMultiStore || principal.boundRole === 'tenant_owner' ? (input.pickedStoreId ?? null) : null);
  if (!targetStoreId) {
    throw AppError.validation({ storeId: ['请先选择归属门店后再入池'] });
  }
  await withTenantTransaction(deps.db, principal.tenantId, async (tx) => {
    const st = await storeRepository.findById(tx, principal.tenantId, targetStoreId);
    if (!st || st.deletedAt || st.status !== 'ACTIVE') {
      throw AppError.forbidden('所选门店不存在或已冻结，无法入池');
    }
    if (principal.storeScope.isUnassignedMultiStore) {
      await wecomConnectionRepository.updateMemberLastPickedStore(tx, principal.tenantId, principal.wecomMemberId, targetStoreId);
    }
  });
  // 仅在调用入池链路时使用带已校验门店的局部上下文，满足 lead-ingest.service.ts:64 assertLeadStoreAccess
  const ingestCtx: TenantContext = { ...sidebarCtx, storeId: targetStoreId };
  return withLock(deps.lock, RedisKeys.wecomContactIngestLock(principal.tenantId, input.externalUserId), 8000, () =>
    deps.wecomIdentityService.resolveAndIngestContact(ingestCtx, {
      connectionId: principal.connectionId,
      storeId: targetStoreId,
      contactExternalUserId: input.externalUserId,
      followWecomUserId: principal.wecomUserId,
      sourceChannel: 'WECOM_DIRECT',
      isFriend: true,
      idempotencyKey: `wecom:sidebar:archive:${principal.tenantId}:${input.externalUserId}`,
    }),
  );
}

// 1) 944 LeadSidebarPort（授权真源：企微多跟进人归属，严禁调用 assertLeadStoreAccess 误拦共客与未分店协作者，R3-P0-2）
// mutateLeadFromSidebar:
//   - 调用前已在 wecom-sidebar-copilot 核验 principal.wecomUserId ∈ followWecomUserIdsJson（或老板/本店管理员）；
//   - 事务内 FOR UPDATE 锁 leads 行（仅按 tenantId + leadId，不复用 assertLeadStoreAccess）；
//   - 先查 lead_activities WHERE tenant_id=$1 AND idempotency_key=$2（命中直接幂等返回当前 lead，绝不重累加成交额）；
//   - SET_FOLLOW_UP：将 actor.wecomUserId / actor.actorId 固化至 leads.metadataJson.sidebarFollowUpWecomUserId；
//   - COMPLETE_FOLLOW_UP：清空 nextFollowUpAt、刷新 lastFollowedAt = now、写入 NOTE/PROGRESS 流水；
//   - 事务提交后发布 LeadDomainEventBus.emitStatusChanged（状态变更/成交/流失时点亮 934/931 ROI）。
//
// undoSidebarAction:
//   - 事务内 FOR UPDATE 锁 leads 行；
//   - 校验目标 activity 距今 <= 300_000ms、尚未撤回、且为该线索最新一条有效推进活动（若之后已有新推进活动则抛 409 CONFLICT）；
//   - APPEND_DEAL_AMOUNT 仅扣减该笔 amountCents 并保持 status === 'WON' 与原 wonAt；
//   - 插入不可变 SIDEBAR_ACTION_UNDONE 流水（携带 idempotency_key）；
//   - 同事务执行 UPDATE wecom_sidebar_events SET reverted_at = $now WHERE tenant_id = $1 AND lead_activity_id = $2 冲销助攻额；
//   - 事务提交后若 status 变化则经 LeadDomainEventBus 发布回退事件。

// 2) R2-P1-1 & R3-P1-2：930/928 全链路透传 isFriend、多跟进人并集与 WAIT_FRIEND 安全唤醒
// - packages/core-domains/src/wecom/services/wecom-identity.service.ts:22-96：
//     ResolveAndIngestWecomContactInput 新增 readonly isFriend?: boolean;
//     resolveAndIngestContact 透传 isFriend: input.isFriend 至 wecomIdentityRepository.upsertByUnionidOrExternalId;
//     L96 唤醒 WAIT_FRIEND TAG 任务严格收紧为：
//       if (identity.isFriend && identity.contactExternalUserId) {
//         return wecomActionJobRepository.wakeBySubject(tx, ctx.tenantId, { connectionId: input.connectionId, subjectId: identity.id, kind: 'TAG', fromStatus: 'WAIT_FRIEND' });
//       }
//     （彻底避免仅扫群活码入群未加好友误唤醒企微 mark_tag 报错！）
// - packages/core-domains/src/wecom/services/wecom-welcome.service.ts:343-356（add_external_contact）与侧边栏归档显式传 isFriend: true；
//   客户群 diff 入池统一调 wecomIdentityService.resolveAndIngestContact(..., isFriend: false)（绝不直调 LeadIngestPort.ingestLead）
// - wecomIdentityRepository.upsertByUnionidOrExternalId：
//     nextIsFriend = existing.isFriend || (input.isFriend === true) // 已有 true 绝不降级
//     nextFollowIds = [...new Set([...existing.followWecomUserIdsJson, ...(input.followWecomUserId ? [input.followWecomUserId] : [])])]
// - wecomNurtureSyncRepository.upsertSyncedContactsBatch：
//     同页先按 externalUserId 聚合 followWecomUserId 集合，强制置 isFriend = true，更新已有行以 JSONB 去重并集保留既有跟进人
// - Webhook del_follow_user / del_external_contact：
//     从 follow_wecom_userids_json 移出对应 UserID；若移除后数组为空，同步置 is_friend = false
// - wecom-wakeup.service.ts:140-149 强校验：
//     if (!idRow || !idRow.isFriend || idRow.isDeletedByCustomer) {
//       skippedSummary.DELETED_FRIEND = (skippedSummary.DELETED_FRIEND ?? 0) + 1;
//       continue; // 严禁缺行 fallback 误放行仅入群未加微成员！
//     }

// 3) R2-P1-2 & R2-P2-6：LeadSlaSweepService 跨域解耦 Outbox 回调与 WECOM_ACTION_JOB_SWEEP 补投
// - LeadSlaSweepServiceDeps 新增可选回调：
//     onFollowUpDueInTx?: (tx: TenantTx, tenantId: TenantId, leads: readonly DueFollowUpLead[]) => Promise<ReadonlyArray<{ leadId: LeadId; actionJobId: WecomActionJobId }>>;
//     onFollowUpDueAfterCommit?: (tenantId: TenantId, items: ReadonlyArray<{ leadId: LeadId; actionJobId: WecomActionJobId }>) => Promise<void>;
// - 在 apps/job-worker 装配侧实现回调：事务内先查 wecomConnectionRepository.findActiveByTenant(tx, tenantId)，
//   仅存在激活连接时插入 wecom_action_jobs（kind: 'FOLLOWUP_REMINDER', connectionId: active.id, subjectId: lead.id, idempotencyKey: `followup:${lead.id}:${nextFollowUpAt.toISOString()}`）；
// - 若某线索未生成站内提醒（recipients 为空）但成功写入了 Outbox，仍将其 leadId 纳入 followUpAlertedIds 执行 markAlertedBatch 防重复扫盘；
// - apps/job-worker/src/handlers/wecom.handlers.ts:417-497（WECOM_ACTION_JOB_SWEEP）：
//   新增 scanDueJobsPlatform(tx, { kind: 'FOLLOWUP_REMINDER', statuses: ['READY','PENDING'], now, limit: 100 })、纳入 deferNextRunAtPlatform 并补投 ASYNC_WORKLOAD_JOB_NAMES.WECOM_FOLLOWUP_REMINDER_PUSH。
```

---

## 6. 客户群同步、精准群发（`SENT` 态与 72h 回执截断）、952 绑案幂等裁决与 946 三端装配/播报落库（R3-P1-1 / R3-P1-2 / R3-P1-5 / R3-P1-6 / R3-P1-7）

- **目标文件**：`packages/core-domains/src/wecom/services/{wecom-group.service.ts,wecom-group-broadcast.service.ts,wecom-group-health.service.ts}`（新增）、`packages/core-domains/src/wecom/services/wecom-channel-entry.service.ts`、`packages/core-domains/src/wecom/adapters/wecom-model-nurture.adapter.ts`、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`、`apps/api/src/modules/job-control/recovery.routes.ts`、`apps/agent-worker/src/worker-app.ts`
- **审查重点**：① `executeGroupChatSync` 群 diff 统一调用 `wecomIdentityService.resolveAndIngestContact(isFriend: false)` 且处理 `activeIds.length === 0`（R3-P1-2）；② `WECOM_GROUP_RECEIPT_POLL` 拆两路游标，`DISPATCHED` 强限 72h（R3-P1-7）；③ 952 裁决强校验 `ATTACH_MSGID` 非空、先锁核 `recovery_cases(id, kind, objectId)` → 先调 `recoveryRepository.command(REQUEST_REVIEW)` 判幂等重放 → 仅新建事件时锁核 `dispatchStatus==='UNKNOWN'` 再三态写回（R3-P1-6）；④ `createWecomNurtureRoutineTrigger` `groupHealthService` 改为必填覆盖 `app.ts`/`wecom.handlers.ts`/`agent-worker/worker-app.ts` 三端（R3-P1-5），且 `proactive-routine.executor.ts:512-520` 同事务调用 `fanoutBroadcastInTx` 真落库 AC-10 三类播报（R3-P1-1）。

```ts
// 1) P1-8：replaceGroupJoinWayChats 目标群全量校验
export async function replaceGroupJoinWayChats(
  deps: WecomChannelEntryServiceDeps,
  ctx: TenantContext,
  entryId: WecomChannelEntryId,
  input: { readonly chatIds: readonly string[]; readonly roomBaseName?: string; readonly roomBaseId?: number },
): Promise<WecomChannelEntryRow> {
  const uniqueChatIds = [...new Set(input.chatIds)];
  if (uniqueChatIds.length < 1 || uniqueChatIds.length > 5) {
    throw AppError.validation({ chatIds: ['客户群活码须关联 1~5 个未满客户群'] });
  }
  const pre = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const connCtx = await deps.connectionService.getActiveConnectionWithCreds(tx, ctx.tenantId);
    const entry = await wecomChannelEntryRepository.findById(tx, ctx.tenantId, entryId);
    if (!connCtx || !entry || entry.entryType !== 'GROUP_JOIN_WAY' || !entry.wecomConfigId) {
      throw AppError.notFound('客户群活码不存在或未绑定企业微信配置');
    }
    assertWritePermission(ctx, entry.storeId);
    const groups = await wecomGroupRepository.listByChatIds(tx, ctx.tenantId, connCtx.connection.id, uniqueChatIds);
    if (groups.length !== uniqueChatIds.length) {
      throw AppError.validation({ chatIds: ['存在不属于当前企业或尚未同步的客户群'] });
    }
    for (const g of groups) {
      if (g.officialStatus !== 0) throw AppError.validation({ chatIds: [`客户群「${g.name}」状态异常（群主离职/继承中），不可挂载`] });
      if (g.memberCount >= 200) throw AppError.validation({ chatIds: [`客户群「${g.name}」已满 200 人，请选择未满新群`] });
      if (g.storeId && g.storeId !== entry.storeId) throw AppError.validation({ chatIds: [`客户群「${g.name}」归属其他门店，禁止跨店挂载`] });
    }
    return { ...connCtx, entry };
  });
  // 事务外调企微 update_join_way（保持 wecomConfigId 与 qrCodeUrl 100% 不变），随后更新本地记录
  await deps.gateway.updateGroupJoinWay(ctx.tenantId, pre.connection.id, pre.creds, {
    configId: pre.entry.wecomConfigId!,
    chatIdList: uniqueChatIds,
    autoCreateRoom: pre.entry.autoCreateRoom,
    roomBaseName: input.roomBaseName ?? pre.entry.roomBaseName ?? undefined,
    roomBaseId: input.roomBaseId ?? pre.entry.roomBaseId ?? undefined,
    state: pre.entry.stateCode ?? undefined,
  });
  return withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    wecomChannelEntryRepository.updateGroupChats(tx, ctx.tenantId, entryId, { groupChatIdsJson: uniqueChatIds, roomBaseName: input.roomBaseName, roomBaseId: input.roomBaseId }),
  );
}

// 2) R2-P2-6：executeGroupChatSync dirty 闭环 + 批量 upsert（处理退群重入与空数组退群边界）
// - Webhook 收到 change_external_chat：SET ls:{tid}:wecom:group-dirty:{chatId} <nowMs> EX 300 + 2.5s 防抖入队(round=1)
// - Worker 执行：记录 syncStartedAt = Date.now() -> 拉 groupchat/get -> 事务内：
//     a) 分片每批 200 行单 SQL INSERT INTO wecom_group_members ... ON CONFLICT(tenant_id, group_id, member_user_id)
//        DO UPDATE SET left_at = NULL, nickname = EXCLUDED.nickname, join_time = EXCLUDED.join_time, state_code = COALESCE(EXCLUDED.state_code, wecom_group_members.state_code)
//     b) 单 SQL 批量标记退群：
//        if (activeIds.length === 0) {
//          UPDATE wecom_group_members SET left_at = $now WHERE tenant_id = $1 AND group_id = $2 AND left_at IS NULL
//        } else {
//          UPDATE wecom_group_members SET left_at = $now WHERE tenant_id = $1 AND group_id = $2 AND left_at IS NULL AND member_user_id != ALL($activeIds)
//        }
// - 事务外：仅对本次 diff 新增且 stateCode 非空的外部成员按有界并发(<=5)调 wecomIdentityService.resolveAndIngestContact（isFriend: false，由 L96 保证不误唤醒 WAIT_FRIEND TAG 任务；严禁直调 LeadIngestPort.ingestLead，R3-P1-2）
// - 尾检：读取 GET group-dirty:{chatId}，若值 > syncStartedAt 且 round < 3，投递下一轮(round+1)闭环重扫
//
// 2.5) R3-P1-7：WECOM_GROUP_RECEIPT_POLL 两路游标（PENDING 全量恢复 + DISPATCHED 72h 截断防永久空轮询）
// - 路 1（PENDING 滞留恢复，不截断）：WHERE dispatch_status = 'PENDING' AND id > $cursor ORDER BY id ASC LIMIT 50
//     查 Redis externalOperationReceipt 回补 wecomMsgId -> DISPATCHED；超 5m 未命中暂存箱 -> UNKNOWN 登 952
// - 路 2（DISPATCHED 回执轮询，限定 72h）：
//     const since72h = new Date(now.getTime() - 72 * 3600 * 1000);
//     WHERE dispatch_status = 'DISPATCHED' AND dispatched_at >= $since72h AND (dispatched_at, id) > ($cursorAt, $cursorId)
//     ORDER BY dispatched_at ASC, id ASC LIMIT 50
//     拉企微回执并调用 finalizeGroupBroadcastStatusInTx；超 72h 未确认不再轮询，前端展示停止回采提示。

// 3) R2-P0-4：finalizeGroupBroadcastStatusInTx 主单状态机（含 SENT 态）与 952 正规 REQUEST_REVIEW 裁决
export async function finalizeGroupBroadcastStatusInTx(
  tx: TenantTx,
  tenantId: TenantId,
  broadcastId: WecomGroupBroadcastId,
  now: Date,
): Promise<void> {
  const [bcast, dispatches, targets] = await Promise.all([
    wecomGroupRepository.lockBroadcastById(tx, tenantId, broadcastId),
    wecomGroupRepository.listDispatchesByBroadcast(tx, tenantId, broadcastId),
    wecomGroupRepository.listTargetsByBroadcast(tx, tenantId, broadcastId),
  ]);
  if (!bcast || bcast.status === 'CANCELLED') return;
  const hasPendingOrUnknown = dispatches.some((d) => d.dispatchStatus === 'PENDING' || d.dispatchStatus === 'UNKNOWN');
  const hasDispatchedAwaitingConfirm = dispatches.some((d) => d.dispatchStatus === 'DISPATCHED');
  const deliveredGroups = targets.filter((t) => t.receiptStatus === 'DELIVERED').length;
  const failedGroups = targets.filter((t) => t.receiptStatus === 'FAILED' || t.receiptStatus === 'REJECTED_DAILY_LIMIT').length;
  const confirmedOwners = dispatches.filter((d) => d.dispatchStatus === 'CONFIRMED').length;

  if (hasPendingOrUnknown) {
    // 仍存在 PENDING/UNKNOWN：保持 DISPATCHING 锁月配额，绝不提前退配额或重发
    await wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
      status: 'DISPATCHING',
      deliveredGroupCount: deliveredGroups,
      failedGroupCount: failedGroups,
      confirmedOwnerCount: confirmedOwners,
      lastReceiptSyncedAt: now,
    });
    return;
  }
  if (hasDispatchedAwaitingConfirm) {
    // R2-P0-4：企微已受理返回 msgid 但尚有群主未在手机点确认 -> 落 SENT 态待 10m 轮询推进，绝不秒变 COMPLETED！
    await wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
      status: 'SENT',
      deliveredGroupCount: deliveredGroups,
      failedGroupCount: failedGroups,
      confirmedOwnerCount: confirmedOwners,
      lastReceiptSyncedAt: now,
    });
    return;
  }
  // 全部批次已脱离 PENDING | DISPATCHED | UNKNOWN，方可收敛终态
  const allFailed = dispatches.length > 0 && dispatches.every((d) => d.dispatchStatus === 'FAILED');
  const anyFailed = dispatches.some((d) => d.dispatchStatus === 'FAILED' || d.dispatchStatus === 'PARTIAL_FAILED') || failedGroups > 0;
  const nextStatus = allFailed ? 'FAILED' : anyFailed ? 'PARTIAL_FAILED' : 'COMPLETED';
  await wecomGroupRepository.updateBroadcastRollup(tx, tenantId, broadcastId, {
    status: nextStatus,
    quotaConsumed: allFailed ? false : bcast.quotaConsumed, // 仅全批次明确失败时退回当月群发配额
    deliveredGroupCount: deliveredGroups,
    failedGroupCount: failedGroups,
    confirmedOwnerCount: confirmedOwners,
    lastReceiptSyncedAt: now,
  });
}

// R3-P1-6：952 管理员三态裁决收口 apps/api/src/modules/job-control/recovery.routes.ts
// 路由：POST /api/v1/admin/jobs/recovery/wecom-group-broadcast（权限：admin.jobs.manage）
// Zod superRefine：action === 'ATTACH_MSGID' 时强制 wecomMsgId 为非空 trim 字符串（1~128 字符）
// 同 TenantTx 严格顺序（杜绝误改正常单 + 保证同一 idempotencyKey 幂等重放成功）：
//   1) 行锁校验案件-对象绑定：
//      SELECT id, revision FROM recovery_cases WHERE tenant_id=$1 AND id=$2 AND kind='WECOM_GROUP_BROADCAST_DISPATCH_UNKNOWN' AND object_id=$3 FOR UPDATE
//      若不存在 -> throw AppError.conflict('案件与客户群群发派发单不匹配');
//      const beforeRevision = incident.revision;
//   2) 先执行 recoveryRepository.command(tx, tenantId, {
//        tenantId, caseId, action: 'REQUEST_REVIEW', round, revision,
//        evidenceRef: `dispatch:${dispatchId}:${action}:${wecomMsgId ?? ''}`, idempotencyKey
//      }, actor.userId);
//      - 若为同一 idempotencyKey 相同参数重放：recoveryRepository.replay 直接返回历史事件且 beforeRevision !== revision -> 立即幂等返回（不二次校验 dispatchStatus）！
//      - 若为同一 idempotencyKey 篡改参数/action/wecomMsgId：replay 摘要不匹配 -> 自动抛 409！
//      - 若为过期 revision 新键：command 自动抛 409！
//   3) 仅新建事件（beforeRevision === revision）时：
//      行锁 wecom_group_broadcast_dispatches（WHERE tenant_id=$1 AND id=$2 FOR UPDATE），强校验 dispatch.dispatchStatus === 'UNKNOWN'（否则抛 409 整事务回滚）；
//      - ATTACH_MSGID:      置 dispatchStatus='DISPATCHED', wecomMsgId=input.wecomMsgId -> finalizeGroupBroadcastStatusInTx（主单转 SENT 待 10m 轮询）
//      - CONFIRM_FAILED:    置 dispatchStatus='FAILED' + 同事务置名下 QUEUED 目标为 'FAILED'(释放当日日 1 唯一槽) -> finalizeGroupBroadcastStatusInTx
//      - CONFIRM_COMPLETED: 置 dispatchStatus='CONFIRMED' + 同事务置名下 QUEUED 目标为 'DELIVERED'(sentAt=now, 防送达数永为 0) -> finalizeGroupBroadcastStatusInTx

// 4) R3-P1-1 & R3-P1-5：createWecomNurtureRoutineTrigger（groupHealthService 必填覆盖三端）+ executor fanoutBroadcastInTx 播报落库
export function createWecomNurtureRoutineTrigger(deps: {
  readonly wakeupService: ReturnType<typeof createWecomWakeupService>;
  readonly momentsService: ReturnType<typeof createWecomMomentsService>;
  readonly feedbackService: ReturnType<typeof createWecomFeedbackService>;
  /** R3-P1-5：改为必填依赖，TS 编译期强兜底 api/app.ts:2062、job-worker/wecom.handlers.ts:202、agent-worker/worker-app.ts:1049 三端无遗漏 */
  readonly groupHealthService: ReturnType<typeof createWecomGroupHealthService>;
}) {
  return async (input: {
    readonly ctx: TenantContext;
    readonly routine: { readonly id: string; readonly routineType: string; readonly storeId: StoreId | null };
    readonly windowKey: string;
  }) => {
    const idem = `routine:${input.routine.id}:${input.windowKey}`;
    switch (input.routine.routineType) {
      case 'WECOM_WAKEUP_SCAN': { /* 既有 928 沉默唤醒逻辑 */ }
      case 'WECOM_MOMENTS_SCHEDULE': { /* 既有 928 朋友圈逻辑 */ }
      case 'WECOM_FEEDBACK_CLUSTER': {
        const insights = await deps.feedbackService.refreshInsights(input.ctx, { idempotencyKey: idem });
        return { summaryText: `本周私域复盘已更新 ${insights.length} 条高频盲区与流失抗拒点洞察。`, bullets: insights.slice(0, 3).map((it) => `${it.title}（提及 ${it.hitCount} 次）`) };
      }
      case 'WECOM_GROUP_HEALTH_PATROL': {
        // 0 积分巡检，经 RedisKeys.wecomGroupPatrolBroadcastCooldown 冷却去重后返回 broadcasts?: [...]（含沉寂群 allowDraftChat: true）
        return deps.groupHealthService.runDailyPatrol(input.ctx, {
          storeId: input.routine.storeId,
          windowKey: input.windowKey,
          idempotencyKey: idem,
        });
      }
      default:
        throw AppError.validation({ routineType: [`不支持的企微巡检类型: ${input.routine.routineType}`] });
    }
  };
}
// R3-P1-1：packages/core-domains/src/agent-ops/proactive-routine.executor.ts:468-524 同步扩展：
//   - 在 routineType 分支纳入 'WECOM_GROUP_HEALTH_PATROL'；
//   - WecomNurtureRoutineTrigger 返回类型增 readonly broadcasts?: ReadonlyArray<{ readonly broadcastKind: ProactiveBroadcastKind; readonly title: string; readonly cardPayload: ProactiveBriefProps }>;
//   - 在 L512-520 同事务 finishRun(SUCCEEDED) 后循环 res.broadcasts 调用：
//     for (const b of res.broadcasts ?? []) {
//       await deps.routineService.fanoutBroadcastInTx(tx, tenantId, preflight.recipients, {
//         routineId: preflight.routine.id, runId: run.id, broadcastKind: b.broadcastKind, title: b.title, cardPayload: b.cardPayload,
//       });
//     }
//   -> 彻底闭环 AC-10 末槽换码预警、沉寂群破冰建议与每周侧边栏助攻战报真落库！
```

---

## 7. 总管家 `APPROVED_WITH_EDITS` 与 L754-801 融合改稿、24h 过期扫盘取消与前端双 `React.lazy` 物理分流（R2-P1-3 / R2-P1-7 / R2-P2-1）

- **目标文件**：`apps/api/src/modules/agent/agent-hitl.service.ts`、`apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`、`apps/agent-worker/src/worker-app.ts`、`apps/web-merchant/src/main.tsx`、`apps/web-merchant/src/pages/scrm/ScrmFeedbackPanel.tsx`、`packages/ui/src/ai/wecom-group-cards.tsx`
- **审查重点**：① `agent-hitl.service.ts:754` 前规范化 `argsToValidate = { ...orig, contentText: nextContent }` 融合复用既有 `safeParse`/L790 唯一 980/L795 `computeArgsDiff`，L841/935 统一传 `validatedEditedArgs`；② `agent-wait-deadline-sweep.handler.ts:116` 同步取消 24h 过期群发草稿；③ `main.tsx` 对 PC 壳与侧边栏壳双 `React.lazy` 彻底分包；④ `ScrmFeedbackPanel.tsx` 三分支展示 `SIDEBAR_QA_CANDIDATE` 与推荐人。

```ts
// 1) apps/api/src/modules/agent/agent-hitl.service.ts（R2-P1-3：与 L754-801 融合，零重复 980、零改稿 400）
// 在 L754 `const toolSpec = deps.toolGovernanceRegistry.requireSpec(approval.toolName)` 之前插入规范化分支：
if (input.decision === 'APPROVED_WITH_EDITS' && approval.toolName === 'sys_wecom_create_group_join_way') {
  throw AppError.of({
    code: 'HITL_EDIT_NOT_SUPPORTED',
    httpStatus: 422,
    message: '创建客户群活码不支持在审批流直接改参，请驳回后重新发起或在私域中心配置。',
  });
}
let rawArgsForValidation: Record<string, unknown> = input.editedArgs ?? {};
if (input.decision === 'APPROVED_WITH_EDITS' && approval.toolName === 'sys_wecom_draft_group_broadcast') {
  const orig = (approval.originalArgs ?? {}) as Record<string, unknown>;
  const nextContent = typeof rawArgsForValidation.contentText === 'string' ? rawArgsForValidation.contentText.trim() : '';
  if (!nextContent || nextContent.length > 2000) {
    throw AppError.validation({ contentText: ['群发文案不能为空且不超过 2000 字'] });
  }
  // 严格锁死 broadcastId/storeId/targetChatIds/assetIds，仅允许替换 contentText，随后直接进入 L754 safeParse + L790 唯一 980 + L795 computeArgsDiff
  rawArgsForValidation = { ...orig, contentText: nextContent };
}
// L755: const parsed = toolSpec.parameters.safeParse(rawArgsForValidation);
// L790: 复用既有单次 deps.complianceGuard.checkFields（toolSpec.complianceChannel = 'WECHAT_PRIVATE'，extractComplianceText 取 contentText）
// L795: 复用既有 computeArgsDiff((approval.originalArgs ?? {}), validatedEditedArgs)
// L841 落库统一用 validatedEditedArgs（替代原始 input.editedArgs）：
//   editedArgs: input.decision === 'APPROVED_WITH_EDITS' ? (validatedEditedArgs ?? {}) : null
// L862 驳回（及 L204 过期 / L712 取消 / worker-app.ts:1226 覆盖 / agent-wait-deadline-sweep.handler.ts:116 后台 24h 过期扫盘）：
//   await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, [approval.id], now);
//   await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, [approval.id], now);
// L935 effectiveArgs 统一用 validatedEditedArgs：
//   const effectiveArgs = input.decision === 'APPROVED_WITH_EDITS' ? (validatedEditedArgs ?? {}) : ((approval.originalArgs ?? {}) as Record<string, unknown>);

// 2) apps/web-merchant/src/main.tsx（R2-P2-1：PC 壳与侧边栏壳双 React.lazy 彻底分包，零下载 PC 会话代码，遵守门禁 M1）
const SidebarPublicRoot = lazy(() => import('./pages/wecom-sidebar/SidebarPublicRoot'));
const MerchantAppRoot = lazy(() => import('./MerchantAppRoot')); // 内含 MerchantSessionProvider + ContextBoundary + App
const isStandaloneWecomPath =
  window.location.pathname.startsWith('/wecom-sidebar') ||
  window.location.pathname.startsWith('/p/wecom-media/');
// render: <Suspense fallback={null}>{isStandaloneWecomPath ? <SidebarPublicRoot /> : <MerchantAppRoot />}</Suspense>

// 3) R3-P1-4：双端反哺洞察三分支统一 + sys_wecom_feedback_summary 截断与 TRIAL 优雅降级
// - packages/ui/src/ai/wecom-nurture-cards.tsx:249-251（WecomFeedbackDigestCard）与
//   apps/web-merchant/src/pages/scrm/ScrmFeedbackPanel.tsx 严格统一三分支（StatusBadge 合法 tone，枚举真实值 LOST_OBJECTION）：
//     kind === 'KF_BLIND_SPOT'        -> tone: 'orange', label: '高频未答盲区' / '未答盲区'
//     kind === 'SIDEBAR_QA_CANDIDATE' -> tone: 'blue',   label: '侧边栏推荐'（ScrmFeedbackPanel 次行展示 `推荐人：${item.submittedByName}` + LITE 只读提示）
//     kind === 'LOST_OBJECTION'       -> tone: 'gray',   label: '流失抗拒点' / '流失抗拒'
// - apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts:90-100（sys_wecom_feedback_summary）：
//     复用 feedbackService.listInsights(ctx, { windowDays })；捕获 WECOM_PLAN_REQUIRED(403)（TRIAL 套餐）优雅返回空卡片与升级提示；
//     正常路径显式 .slice(0, 10) 对齐 WecomFeedbackDigestCardPropsSchema.items.max(10)。
// - R3-P2-1：apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx 新增「体验企微侧边栏（340px 预览）」按钮唤起 ScrmSidebarPreviewModal(mode="mock")。

// 4) apps/web-merchant/src/pages/wecom-sidebar/GroupChatCopilotView.tsx（防大群社死红线）
// 高意向客户居中 Modal 仅允许 2 个动作（严禁引用或调用 sendChatMessage）：
//   ① 「打开客户资料转私聊」 -> ww.openUserProfile({ type: 2, userid: lead.externalUserId })
//   ② 「复制破冰话术」       -> navigator.clipboard.writeText(lead.icebreakerCopy)
```
