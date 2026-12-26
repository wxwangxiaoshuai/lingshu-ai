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

/** GEO 租户级生命周期与一次性体验计数状态表（订阅到期宽限直读 subscriptions.grace_period_end） */
export const geoTenantStates = pgTable('geo_tenant_states', {
  tenantId: text('tenant_id').primaryKey(),
  trialDiagnosisUsed: integer('trial_diagnosis_used').notNull().default(0),
  trialDraftUsed: integer('trial_draft_used').notNull().default(0),
  downgradeGraceDeadlineAt: timestamp('downgrade_grace_deadline_at', { withTimezone: true }),
  downgradeSourcePlan: text('downgrade_source_plan'),
  downgradeRetainedStoreId: text('downgrade_retained_store_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** GEO 月度桌面端真探针词次配额账本（与积分中心解耦，按东八区 YYYY-MM 懒创建） */
export const geoMonthlyQuotas = pgTable(
  'geo_monthly_quotas',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    periodYm: text('period_ym').notNull(),
    desktopProbeReserved: integer('desktop_probe_reserved').notNull().default(0),
    desktopProbeUsed: integer('desktop_probe_used').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_geo_monthly_quotas_tenant_period').on(t.tenantId, t.periodYm)],
);

/** GEO 买单意图词库表 */
export const geoIntentKeywords = pgTable(
  'geo_intent_keywords',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id'),
    keyword: text('keyword').notNull(),
    category: text('category').notNull().default('GENERAL'),
    competitorNames: jsonb('competitor_names').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('ACTIVE'),
    priorityOrder: integer('priority_order').notNull().default(100),
    vanityFlaggedAt: timestamp('vanity_flagged_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_geo_intent_keywords_active')
      .on(t.tenantId, sql`lower(${t.keyword})`)
      .where(sql`${t.deletedAt} IS NULL AND ${t.status} = 'ACTIVE'`),
    index('idx_geo_intent_keywords_tenant_priority').on(t.tenantId, t.status, t.priorityOrder),
  ],
);

/** GEO 探针执行批次表 */
export const geoProbeRuns = pgTable(
  'geo_probe_runs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    probeMode: text('probe_mode').notNull(),
    triggerSource: text('trigger_source').notNull(),
    status: text('status').notNull().default('RUNNING'),
    wordCreditsReserved: integer('word_credits_reserved').notNull().default(0),
    wordCreditsCharged: integer('word_credits_charged').notNull().default(0),
    wordCreditsRefunded: integer('word_credits_refunded').notNull().default(0),
    idempotencyKey: text('idempotency_key').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_geo_probe_runs_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_geo_probe_runs_tenant_status').on(t.tenantId, t.status, t.createdAt),
  ],
);

/** GEO 探针单引擎执行与存证结果表 */
export const geoProbeResults = pgTable(
  'geo_probe_results',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    probeRunId: text('probe_run_id').notNull(),
    keywordId: text('keyword_id').notNull(),
    engine: text('engine').notNull(),
    desktopExecutionId: text('desktop_execution_id'),
    status: text('status').notNull().default('PENDING'),
    errorCode: text('error_code'),
    wordSettled: boolean('word_settled').notNull().default(false),
    brandMentioned: boolean('brand_mentioned'),
    brandRank: integer('brand_rank'),
    answerSummary: text('answer_summary'),
    citedDomains: jsonb('cited_domains').$type<string[]>().notNull().default([]),
    citedUrlsJson: jsonb('cited_urls_json').$type<Array<{ title?: string; url: string; domain: string }>>().notNull().default([]),
    competitorsMentioned: jsonb('competitors_mentioned').$type<string[]>().notNull().default([]),
    screenshotCosKey: text('screenshot_cos_key'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_geo_probe_results_run_settled').on(t.tenantId, t.probeRunId, t.wordSettled),
    index('idx_geo_probe_results_keyword').on(t.tenantId, t.keywordId, t.createdAt),
    index('idx_geo_probe_results_pending_queue')
      .on(t.tenantId, t.status, t.createdAt)
      .where(sql`${t.status} = 'PENDING'`),
    index('idx_geo_probe_results_desktop_exec')
      .on(t.desktopExecutionId)
      .where(sql`${t.desktopExecutionId} IS NOT NULL`),
    index('idx_geo_probe_results_tenant_succeeded_created')
      .on(t.tenantId, t.createdAt)
      .where(sql`${t.status} = 'SUCCEEDED'`),
    index('idx_geo_probe_results_succeeded_created')
      .on(t.createdAt)
      .where(sql`${t.status} = 'SUCCEEDED'`),
  ],
);

/** GEO 平台托管名片页（SSR + JSON-LD + llms.txt 活页主表） */
export const geoAnchorPages = pgTable(
  'geo_anchor_pages',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id'),
    tenantSlug: text('tenant_slug').notNull(),
    storeSlug: text('store_slug'),
    city: text('city'),
    industryCode: text('industry_code'),
    subIndustryCode: text('sub_industry_code'),
    templateCode: text('template_code').notNull().default('GENERAL'),
    indexState: text('index_state').notNull().default('PREVIEW_NOINDEX'),
    complianceState: text('compliance_state').notNull().default('PENDING'),
    factsComplete: boolean('facts_complete').notNull().default(false),
    approvedForPublish: boolean('approved_for_publish').notNull().default(false),
    adminForceOffline: boolean('admin_force_offline').notNull().default(false),
    adminOfflineReason: text('admin_offline_reason'),
    autoRefreshOnCompliancePass: boolean('auto_refresh_on_compliance_pass').notNull().default(false),
    snapshotVersion: integer('snapshot_version').notNull().default(1),
    publishedSnapshotJson: jsonb('published_snapshot_json').$type<Record<string, unknown> | null>(),
    draftSnapshotJson: jsonb('draft_snapshot_json').$type<Record<string, unknown> | null>(),
    pendingDiffJson: jsonb('pending_diff_json').$type<Record<string, unknown> | null>(),
    conversionConfigJson: jsonb('conversion_config_json').$type<Record<string, unknown>>().notNull().default({}),
    crawlerHits30d: integer('crawler_hits_30d').notNull().default(0),
    lastCrawledAt: timestamp('last_crawled_at', { withTimezone: true }),
    aiCitedCount: integer('ai_cited_count').notNull().default(0),
    lastCitedAt: timestamp('last_cited_at', { withTimezone: true }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_geo_anchor_pages_public_slug')
      .on(sql`lower(${t.tenantSlug})`, sql`coalesce(lower(${t.storeSlug}), '')`)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_geo_anchor_pages_tenant_store')
      .on(t.tenantId, t.storeId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_geo_anchor_pages_directory')
      .on(t.indexState, t.city, t.industryCode, t.subIndustryCode, t.updatedAt)
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

/** GEO 名片页旧路径 301 永久重定向表 */
export const geoAnchorSlugRedirects = pgTable(
  'geo_anchor_slug_redirects',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    anchorPageId: text('anchor_page_id').notNull(),
    oldTenantSlug: text('old_tenant_slug').notNull(),
    oldStoreSlug: text('old_store_slug'),
    newTenantSlug: text('new_tenant_slug').notNull(),
    newStoreSlug: text('new_store_slug'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_geo_slug_redirects_old').on(
      sql`lower(${t.oldTenantSlug})`,
      sql`coalesce(lower(${t.oldStoreSlug}), '')`,
    ),
    index('idx_geo_slug_redirects_tenant_page').on(t.tenantId, t.anchorPageId),
  ],
);

/** GEO 寄生分发合规稿件与发布状态表 */
export const geoSyndicateContents = pgTable(
  'geo_syndicate_contents',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    keywordId: text('keyword_id').notNull(),
    channel: text('channel').notNull(),
    publishMode: text('publish_mode').notNull(),
    title: text('title').notNull(),
    summary: text('summary').notNull().default(''),
    bodyMarkdown: text('body_markdown').notNull(),
    coverCosKey: text('cover_cos_key'),
    softAttributionCode: text('soft_attribution_code'),
    complianceState: text('compliance_state').notNull().default('PENDING'),
    approvalId: text('approval_id'),
    desktopExecutionId: text('desktop_execution_id'),
    publishStatus: text('publish_status').notNull().default('DRAFT'),
    publishedUrl: text('published_url'),
    idempotencyKey: text('idempotency_key').notNull(),
    batchGroupId: text('batch_group_id'),
    batchIdempotencyKey: text('batch_idempotency_key'),
    batchFingerprint: text('batch_fingerprint'),
    tagsJson: jsonb('tags_json').$type<string[]>().notNull().default([]),
    mediaFileIdsJson: jsonb('media_file_ids_json').$type<string[]>().notNull().default([]),
    mediaSource: text('media_source').notNull().default('NONE'),
    infoCardSlidesJson: jsonb('info_card_slides_json')
      .$type<Array<{ heading: string; bullets: string[]; footerLabel: string }>>()
      .notNull()
      .default([]),
    targetSlotId: text('target_slot_id'),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    scheduleNonce: text('schedule_nonce'),
    canonicalContentKey: text('canonical_content_key'),
    aiCitedCount: integer('ai_cited_count').notNull().default(0),
    citedEnginesJson: jsonb('cited_engines_json').$type<string[]>().notNull().default([]),
    lastCitedAt: timestamp('last_cited_at', { withTimezone: true }),
    consecutiveRiskFailures: integer('consecutive_risk_failures').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_geo_syndicate_contents_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_geo_syndicate_contents_tenant_status')
      .on(t.tenantId, t.publishStatus, t.createdAt)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_geo_syndicate_contents_tenant_keyword').on(t.tenantId, t.keywordId),
    index('idx_geo_syndicate_contents_tenant_approval')
      .on(t.tenantId, t.approvalId)
      .where(sql`${t.approvalId} IS NOT NULL`),
    index('idx_geo_syndicate_contents_desktop_exec')
      .on(t.desktopExecutionId)
      .where(sql`${t.desktopExecutionId} IS NOT NULL`),
    index('idx_geo_syndicate_contents_tenant_batch')
      .on(t.tenantId, t.batchGroupId)
      .where(sql`${t.deletedAt} IS NULL AND ${t.batchGroupId} IS NOT NULL`),
    index('idx_geo_syndicate_contents_tenant_batch_idem')
      .on(t.tenantId, t.batchIdempotencyKey)
      .where(sql`${t.deletedAt} IS NULL AND ${t.batchIdempotencyKey} IS NOT NULL`),
    index('idx_geo_syndicate_contents_tenant_slot_dispatched')
      .on(t.tenantId, t.targetSlotId, t.dispatchedAt)
      .where(sql`${t.deletedAt} IS NULL AND ${t.publishStatus} IN ('DISPATCHING', 'PUBLISHED')`),
    index('idx_geo_syndicate_contents_tenant_slot_scheduled')
      .on(t.tenantId, t.targetSlotId, t.scheduledAt)
      .where(sql`${t.deletedAt} IS NULL AND ${t.publishStatus} = 'SCHEDULED'`),
    index('idx_geo_syndicate_contents_scheduled_due')
      .on(t.scheduledAt)
      .where(sql`${t.deletedAt} IS NULL AND ${t.publishStatus} = 'SCHEDULED'`),
    index('idx_geo_syndicate_contents_tenant_canonical')
      .on(t.tenantId, t.canonicalContentKey)
      .where(sql`${t.deletedAt} IS NULL AND ${t.canonicalContentKey} IS NOT NULL`),
  ],
);

/** GEO 本地 4 平台 POI 一致性核查表 */
export const geoPoiAudits = pgTable(
  'geo_poi_audits',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    storeId: text('store_id').notNull(),
    platform: text('platform').notNull(),
    auditStatus: text('audit_status').notNull().default('NOT_FOUND'),
    diffItemsJson: jsonb('diff_items_json').$type<Array<{ field: string; expected: string; observed: string }>>().notNull().default([]),
    fixCopyPack: text('fix_copy_pack').notNull().default(''),
    sourceMode: text('source_mode').notNull().default('OFFICIAL_MAP_API'),
    claimGuideJson: jsonb('claim_guide_json').$type<string[]>().notNull().default([]),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_geo_poi_audits_tenant_store_platform').on(t.tenantId, t.storeId, t.platform)],
);

/** 平台级脱敏信源权重图谱表（物理无 tenant_id，严禁落任何租户私有字段） */
export const geoSourceAuthorityGraph = pgTable(
  'geo_source_authority_graph',
  {
    id: text('id').primaryKey(),
    industryCode: text('industry_code').notNull(),
    subIndustryCode: text('sub_industry_code').notNull().default(''),
    engine: text('engine').notNull(),
    citedDomain: text('cited_domain').notNull(),
    contentFormTag: text('content_form_tag').notNull(),
    windowDays: integer('window_days').notNull(),
    citationCount: integer('citation_count').notNull().default(0),
    weightedRankScore: bigint('weighted_rank_score', { mode: 'number' }).notNull().default(0),
    lastAggregatedAt: timestamp('last_aggregated_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_geo_source_graph_key').on(
      t.industryCode,
      t.subIndustryCode,
      t.engine,
      t.citedDomain,
      t.contentFormTag,
      t.windowDays,
    ),
    index('idx_geo_source_graph_rank').on(
      t.industryCode,
      t.subIndustryCode,
      t.engine,
      t.windowDays,
      t.weightedRankScore,
    ),
  ],
);

export type GeoTenantStateRow = typeof geoTenantStates.$inferSelect;
export type GeoMonthlyQuotaRow = typeof geoMonthlyQuotas.$inferSelect;
export type GeoIntentKeywordRow = typeof geoIntentKeywords.$inferSelect;
export type GeoProbeRunRow = typeof geoProbeRuns.$inferSelect;
export type GeoProbeResultRow = typeof geoProbeResults.$inferSelect;
export type GeoAnchorPageRow = typeof geoAnchorPages.$inferSelect;
export type GeoAnchorSlugRedirectRow = typeof geoAnchorSlugRedirects.$inferSelect;
export type GeoSyndicateContentRow = typeof geoSyndicateContents.$inferSelect;
export type GeoPoiAuditRow = typeof geoPoiAudits.$inferSelect;
export type GeoSourceAuthorityGraphRow = typeof geoSourceAuthorityGraph.$inferSelect;
