import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  IdFactory,
  type DesktopSlotId,
  type GeoAnchorPageId,
  type GeoComplianceState,
  type GeoIndexState,
  type GeoKeywordId,
  type GeoMediaSource,
  type GeoPoiAuditId,
  type GeoPoiAuditStatus,
  type GeoPoiPlatform,
  type GeoSyndicateChannel,
  type GeoSyndicateContentId,
  type GeoSyndicatePublishMode,
  type GeoSyndicatePublishStatus,
  type GeoTemplateCode,
  type StoreId,
  type TenantId,
} from '@lingshu/shared';
import type { TenantTx } from '../client.js';
import { createTenantScope } from '../tenant-scope.js';
import {
  geoIntentKeywords,
  geoAnchorPages,
  geoAnchorSlugRedirects,
  geoPoiAudits,
  geoSyndicateContents,
  type GeoAnchorPageRow,
  type GeoAnchorSlugRedirectRow,
  type GeoPoiAuditRow,
  type GeoSyndicateContentRow,
} from '../schema/geo.js';

/**
 * GEO 托管名片页、寄生分发稿件与本地 POI 核查租户仓储（强制显式 tenantId + TenantTx）
 */
export const geoRepository = {
  async channelMetrics(tx: TenantTx, tenantId: TenantId, since: Date, storeId?: StoreId | null) {
    const c = geoSyndicateContents;
    const k = geoIntentKeywords;
    // 门店归属沿意图词解析，在聚合前完成双表租户隔离与时间窗过滤。
    return tx.select({
      channel: c.channel,
      publishedCount: sql<number>`count(*) filter (where ${c.publishStatus} = 'PUBLISHED')::int`,
      draftCount: sql<number>`count(*) filter (where ${c.publishStatus} in ('DRAFT','PENDING_APPROVAL','DRAFT_SAVED','SCHEDULED'))::int`,
      citedCount: sql<number>`count(*) filter (where ${c.publishStatus} = 'PUBLISHED' and ${c.aiCitedCount} > 0)::int`,
      ids: sql<string[]>`array_agg(${c.id})`,
    }).from(c).innerJoin(k, and(eq(k.id, c.keywordId), eq(k.tenantId, tenantId)))
      .where(and(eq(c.tenantId, tenantId), isNull(c.deletedAt), gte(c.createdAt, since),
        storeId ? eq(k.storeId, storeId) : undefined)).groupBy(c.channel);
  },

  // ── 托管名片页 ────────────────────────────────────────────────────────────────

  async listAnchorPages(tx: TenantTx, tenantId: TenantId): Promise<GeoAnchorPageRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(geoAnchorPages, isNull(geoAnchorPages.deletedAt))
      .orderBy(desc(geoAnchorPages.updatedAt));
  },

  async findAnchorPageById(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageId: GeoAnchorPageId,
  ): Promise<GeoAnchorPageRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoAnchorPages, eq(geoAnchorPages.id, anchorPageId), isNull(geoAnchorPages.deletedAt))
      .limit(1);
    return row ?? null;
  },

  async lockAnchorPageById(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageId: GeoAnchorPageId,
  ): Promise<GeoAnchorPageRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoAnchorPages, eq(geoAnchorPages.id, anchorPageId), isNull(geoAnchorPages.deletedAt))
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async findAnchorPageByStore(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId | null,
  ): Promise<GeoAnchorPageRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const storeCond = storeId ? eq(geoAnchorPages.storeId, storeId) : isNull(geoAnchorPages.storeId);
    const [row] = await scope
      .selectFrom(geoAnchorPages, storeCond, isNull(geoAnchorPages.deletedAt))
      .limit(1);
    return row ?? null;
  },

  async createAnchorPage(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId?: StoreId | null;
      readonly tenantSlug: string;
      readonly storeSlug?: string | null;
      readonly city?: string | null;
      readonly industryCode?: string | null;
      readonly subIndustryCode?: string | null;
      readonly templateCode: GeoTemplateCode;
      readonly indexState: GeoIndexState;
      readonly complianceState: GeoComplianceState;
      readonly factsComplete: boolean;
      readonly approvedForPublish: boolean;
      readonly draftSnapshotJson: Record<string, unknown>;
      readonly publishedSnapshotJson?: Record<string, unknown> | null;
      readonly conversionConfigJson?: Record<string, unknown>;
    },
  ): Promise<GeoAnchorPageRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .insert(geoAnchorPages)
      .values({
        id: IdFactory.geoAnchorPage(),
        tenantId,
        storeId: input.storeId ?? null,
        tenantSlug: input.tenantSlug.toLowerCase(),
        storeSlug: input.storeSlug ? input.storeSlug.toLowerCase() : null,
        city: input.city ?? null,
        industryCode: input.industryCode ?? null,
        subIndustryCode: input.subIndustryCode ?? null,
        templateCode: input.templateCode,
        indexState: input.indexState,
        complianceState: input.complianceState,
        factsComplete: input.factsComplete,
        approvedForPublish: input.approvedForPublish,
        draftSnapshotJson: input.draftSnapshotJson,
        publishedSnapshotJson: input.publishedSnapshotJson ?? null,
        conversionConfigJson: input.conversionConfigJson ?? {},
      })
      .returning();
    return row!;
  },

  async updateAnchorPage(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageId: GeoAnchorPageId,
    patch: Partial<Omit<typeof geoAnchorPages.$inferInsert, 'id' | 'tenantId'>>,
  ): Promise<GeoAnchorPageRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        geoAnchorPages,
        { ...patch, updatedAt: new Date() },
        eq(geoAnchorPages.id, anchorPageId),
        isNull(geoAnchorPages.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  /** 933：平滑同步租户下所有名片页的两级行业元数据（绝不覆盖门店地址/电话/FAQ 事实字段） */
  async syncAnchorPagesIndustry(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly industryCode: string; readonly subIndustryCode: string | null },
  ): Promise<Array<{ readonly id: GeoAnchorPageId; readonly tenantSlug: string; readonly storeSlug: string | null }>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        geoAnchorPages,
        {
          industryCode: input.industryCode,
          subIndustryCode: input.subIndustryCode,
          draftSnapshotJson: sql`CASE WHEN ${geoAnchorPages.draftSnapshotJson} IS NOT NULL AND jsonb_typeof(${geoAnchorPages.draftSnapshotJson} -> '_route') = 'object' THEN jsonb_set(${geoAnchorPages.draftSnapshotJson}, '{_route,industryCode}', to_jsonb(${input.industryCode}::text), true) ELSE ${geoAnchorPages.draftSnapshotJson} END`,
          publishedSnapshotJson: sql`CASE WHEN ${geoAnchorPages.publishedSnapshotJson} IS NOT NULL AND jsonb_typeof(${geoAnchorPages.publishedSnapshotJson} -> '_route') = 'object' THEN jsonb_set(${geoAnchorPages.publishedSnapshotJson}, '{_route,industryCode}', to_jsonb(${input.industryCode}::text), true) ELSE ${geoAnchorPages.publishedSnapshotJson} END`,
          updatedAt: new Date(),
        },
        isNull(geoAnchorPages.deletedAt),
      )
      .returning({
        id: geoAnchorPages.id,
        tenantSlug: geoAnchorPages.tenantSlug,
        storeSlug: geoAnchorPages.storeSlug,
      });
    return rows.map((r) => ({
      id: r.id as GeoAnchorPageId,
      tenantSlug: r.tenantSlug,
      storeSlug: r.storeSlug,
    }));
  },

  /** 933：幂等重算赋值名片页 AI 引用统计（FR-10） */
  async updateAnchorCitationStats(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageId: GeoAnchorPageId,
    input: { readonly aiCitedCount: number; readonly lastCitedAt: Date | null },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoAnchorPages,
      {
        aiCitedCount: input.aiCitedCount,
        lastCitedAt: input.lastCitedAt,
        updatedAt: new Date(),
      },
      eq(geoAnchorPages.id, anchorPageId),
      isNull(geoAnchorPages.deletedAt),
    );
  },

  /** 批量切换同租户多张名片页索引状态（消除循环单行 UPDATE） */
  async batchUpdateAnchorIndexState(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageIds: readonly GeoAnchorPageId[],
    indexState: GeoIndexState,
  ): Promise<void> {
    if (anchorPageIds.length === 0) return;
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoAnchorPages,
      { indexState, updatedAt: new Date() },
      inArray(geoAnchorPages.id, [...anchorPageIds]),
      isNull(geoAnchorPages.deletedAt),
    );
  },

  /** 932 双向闭环：引用素材复检变 BLOCKED 时批量下线受影响名片并标 REJECTED，返回待失效的公开 Slug */
  async batchRejectAnchorsForBlockedAsset(
    tx: TenantTx,
    tenantId: TenantId,
    anchorPageIds: readonly GeoAnchorPageId[],
  ): Promise<Array<{ readonly tenantSlug: string; readonly storeSlug: string | null }>> {
    if (anchorPageIds.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope
      .update(
        geoAnchorPages,
        {
          complianceState: 'REJECTED',
          indexState: 'PREVIEW_NOINDEX',
          approvedForPublish: false,
          updatedAt: new Date(),
        },
        inArray(geoAnchorPages.id, [...anchorPageIds]),
        isNull(geoAnchorPages.deletedAt),
      )
      .returning({
        tenantSlug: geoAnchorPages.tenantSlug,
        storeSlug: geoAnchorPages.storeSlug,
      });
    return rows.map((r) => ({ tenantSlug: r.tenantSlug, storeSlug: r.storeSlug }));
  },
  async recordSlugRedirectAndFlatten(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly anchorPageId: GeoAnchorPageId;
      readonly oldTenantSlug: string;
      readonly oldStoreSlug: string | null;
      readonly newTenantSlug: string;
      readonly newStoreSlug: string | null;
    },
  ): Promise<GeoAnchorSlugRedirectRow> {
    const oldT = input.oldTenantSlug.toLowerCase();
    const oldS = input.oldStoreSlug ? input.oldStoreSlug.toLowerCase() : null;
    const newT = input.newTenantSlug.toLowerCase();
    const newS = input.newStoreSlug ? input.newStoreSlug.toLowerCase() : null;
    const scope = createTenantScope(tx, tenantId);

    // 1. 若改回己方历史旧 Slug，先删除对应反向重定向行防环
    await tx
      .delete(geoAnchorSlugRedirects)
      .where(
        and(
          eq(geoAnchorSlugRedirects.tenantId, tenantId),
          sql`lower(${geoAnchorSlugRedirects.oldTenantSlug}) = ${newT}`,
          sql`coalesce(lower(${geoAnchorSlugRedirects.oldStoreSlug}), '') = ${newS ?? ''}`,
        ),
      );

    // 2. 压平多跳链：将历史指向 old 的所有重定向直接改为指向 new
    await scope.update(
      geoAnchorSlugRedirects,
      { newTenantSlug: newT, newStoreSlug: newS },
      eq(geoAnchorSlugRedirects.anchorPageId, input.anchorPageId),
    );

    // 3. 插入本次 old -> new 重定向
    const [row] = await scope.tx
      .insert(geoAnchorSlugRedirects)
      .values({
        id: IdFactory.geoAnchorSlugRedirect(),
        tenantId,
        anchorPageId: input.anchorPageId,
        oldTenantSlug: oldT,
        oldStoreSlug: oldS,
        newTenantSlug: newT,
        newStoreSlug: newS,
      })
      .returning();
    return row!;
  },

  // ── 寄生分发合规稿件 ──────────────────────────────────────────────────────────

  async listSyndicateContents(
    tx: TenantTx,
    tenantId: TenantId,
    limit = 100,
  ): Promise<GeoSyndicateContentRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(geoSyndicateContents, isNull(geoSyndicateContents.deletedAt))
      .orderBy(desc(geoSyndicateContents.createdAt))
      .limit(limit);
  },

  async findSyndicateContentById(
    tx: TenantTx,
    tenantId: TenantId,
    contentId: GeoSyndicateContentId,
  ): Promise<GeoSyndicateContentRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        geoSyndicateContents,
        eq(geoSyndicateContents.id, contentId),
        isNull(geoSyndicateContents.deletedAt),
      )
      .limit(1);
    return row ?? null;
  },

  /** 悲观锁查询寄生稿件（用于发布/群发前原子 CAS 状态机守卫，防并发重复群发） */
  async lockSyndicateContentById(
    tx: TenantTx,
    tenantId: TenantId,
    contentId: GeoSyndicateContentId,
  ): Promise<GeoSyndicateContentRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        geoSyndicateContents,
        eq(geoSyndicateContents.id, contentId),
        isNull(geoSyndicateContents.deletedAt),
      )
      .for('update')
      .limit(1);
    return row ?? null;
  },

  async findSyndicateContentByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<GeoSyndicateContentRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(geoSyndicateContents, eq(geoSyndicateContents.idempotencyKey, idempotencyKey))
      .limit(1);
    return row ?? null;
  },

  async findSyndicateContentByDesktopExecutionId(
    tx: TenantTx,
    tenantId: TenantId,
    desktopExecutionId: string,
  ): Promise<GeoSyndicateContentRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .selectFrom(
        geoSyndicateContents,
        eq(geoSyndicateContents.desktopExecutionId, desktopExecutionId),
        isNull(geoSyndicateContents.deletedAt),
      )
      .limit(1);
    return row ?? null;
  },

  async createSyndicateContent(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly keywordId: GeoKeywordId;
      readonly channel: GeoSyndicateChannel;
      readonly publishMode: GeoSyndicatePublishMode;
      readonly title: string;
      readonly summary: string;
      readonly bodyMarkdown: string;
      readonly coverCosKey?: string | null;
      readonly softAttributionCode?: string | null;
      readonly complianceState: GeoComplianceState;
      readonly publishStatus?: GeoSyndicatePublishStatus;
      readonly idempotencyKey: string;
      readonly batchGroupId?: string | null;
      readonly batchIdempotencyKey?: string | null;
      readonly batchFingerprint?: string | null;
      readonly tagsJson?: string[];
      readonly mediaFileIdsJson?: string[];
      readonly mediaSource?: GeoMediaSource;
      readonly infoCardSlidesJson?: Array<{ heading: string; bullets: string[]; footerLabel: string }>;
      readonly targetSlotId?: DesktopSlotId | null;
      readonly canonicalContentKey?: string | null;
    },
  ): Promise<GeoSyndicateContentRow> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope.tx
      .insert(geoSyndicateContents)
      .values({
        id: IdFactory.geoSyndicateContent(),
        tenantId,
        keywordId: input.keywordId,
        channel: input.channel,
        publishMode: input.publishMode,
        title: input.title,
        summary: input.summary,
        bodyMarkdown: input.bodyMarkdown,
        coverCosKey: input.coverCosKey ?? null,
        softAttributionCode: input.softAttributionCode ?? null,
        complianceState: input.complianceState,
        publishStatus: input.publishStatus ?? 'DRAFT',
        idempotencyKey: input.idempotencyKey,
        batchGroupId: input.batchGroupId ?? null,
        batchIdempotencyKey: input.batchIdempotencyKey ?? null,
        batchFingerprint: input.batchFingerprint ?? null,
        tagsJson: input.tagsJson ?? [],
        mediaFileIdsJson: input.mediaFileIdsJson ?? [],
        mediaSource: input.mediaSource ?? 'NONE',
        infoCardSlidesJson: input.infoCardSlidesJson ?? [],
        targetSlotId: input.targetSlotId ?? null,
        canonicalContentKey: input.canonicalContentKey ?? null,
      })
      .returning();
    return row!;
  },

  /** 933：按批次幂等键精确查询已落库变体（替代 LIKE 前缀查） */
  async listSyndicateContentsByBatchIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    batchIdempotencyKey: string,
  ): Promise<GeoSyndicateContentRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        geoSyndicateContents,
        eq(geoSyndicateContents.batchIdempotencyKey, batchIdempotencyKey),
        isNull(geoSyndicateContents.deletedAt),
      )
      .orderBy(desc(geoSyndicateContents.createdAt));
  },

  /** 933：按批次号查询同批所有渠道变体 */
  async listSyndicateContentsByBatchGroupId(
    tx: TenantTx,
    tenantId: TenantId,
    batchGroupId: string,
  ): Promise<GeoSyndicateContentRow[]> {
    const scope = createTenantScope(tx, tenantId);
    return scope
      .selectFrom(
        geoSyndicateContents,
        eq(geoSyndicateContents.batchGroupId, batchGroupId),
        isNull(geoSyndicateContents.deletedAt),
      )
      .orderBy(desc(geoSyndicateContents.createdAt));
  },

  /** 933：按东八区目标自然日统计单槽位已发/派发中（dispatched_at）+ 排期中（scheduled_at）篇数 */
  async countSlotDailySyndicateUsage(
    tx: TenantTx,
    tenantId: TenantId,
    targetSlotId: DesktopSlotId,
    dayStartUtc: Date,
    dayEndUtc: Date,
  ): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [[dispatchedRes], [scheduledRes]] = await Promise.all([
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(geoSyndicateContents)
        .where(
          scope.where(
            geoSyndicateContents,
            eq(geoSyndicateContents.targetSlotId, targetSlotId),
            inArray(geoSyndicateContents.publishStatus, ['DISPATCHING', 'PUBLISHED']),
            gte(geoSyndicateContents.dispatchedAt, dayStartUtc),
            lt(geoSyndicateContents.dispatchedAt, dayEndUtc),
            isNull(geoSyndicateContents.deletedAt),
          ),
        ),
      tx
        .select({ count: sql<number>`count(*)::int` })
        .from(geoSyndicateContents)
        .where(
          scope.where(
            geoSyndicateContents,
            eq(geoSyndicateContents.targetSlotId, targetSlotId),
            eq(geoSyndicateContents.publishStatus, 'SCHEDULED'),
            gte(geoSyndicateContents.scheduledAt, dayStartUtc),
            lt(geoSyndicateContents.scheduledAt, dayEndUtc),
            isNull(geoSyndicateContents.deletedAt),
          ),
        ),
    ]);
    return (dispatchedRes?.count ?? 0) + (scheduledRes?.count ?? 0);
  },

  /** 933：按平台级等价内容标识批量查询租户内已发布稿件（用于探针命中回链归因） */
  async listSyndicateContentsByCanonicalKeys(
    tx: TenantTx,
    tenantId: TenantId,
    canonicalKeys: readonly string[],
  ): Promise<GeoSyndicateContentRow[]> {
    if (canonicalKeys.length === 0) return [];
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(
      geoSyndicateContents,
      inArray(geoSyndicateContents.canonicalContentKey, [...canonicalKeys]),
      isNull(geoSyndicateContents.deletedAt),
    );
  },

  /** 933：幂等重算赋值单篇稿件的 AI 引用统计（杜绝重复累加漂移） */
  async updateSyndicateCitationStats(
    tx: TenantTx,
    tenantId: TenantId,
    contentId: GeoSyndicateContentId,
    input: {
      readonly aiCitedCount: number;
      readonly citedEnginesJson: string[];
      readonly lastCitedAt: Date | null;
    },
  ): Promise<void> {
    const scope = createTenantScope(tx, tenantId);
    await scope.update(
      geoSyndicateContents,
      {
        aiCitedCount: input.aiCitedCount,
        citedEnginesJson: input.citedEnginesJson,
        lastCitedAt: input.lastCitedAt,
        updatedAt: new Date(),
      },
      eq(geoSyndicateContents.id, contentId),
      isNull(geoSyndicateContents.deletedAt),
    );
  },

  async updateSyndicateContent(
    tx: TenantTx,
    tenantId: TenantId,
    contentId: GeoSyndicateContentId,
    patch: Partial<Omit<typeof geoSyndicateContents.$inferInsert, 'id' | 'tenantId'>>,
  ): Promise<GeoSyndicateContentRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const [row] = await scope
      .update(
        geoSyndicateContents,
        { ...patch, updatedAt: new Date() },
        eq(geoSyndicateContents.id, contentId),
        isNull(geoSyndicateContents.deletedAt),
      )
      .returning();
    return row ?? null;
  },

  async countTodayWechatMassSend(tx: TenantTx, tenantId: TenantId, dayStartUtc: Date): Promise<number> {
    const scope = createTenantScope(tx, tenantId);
    const [res] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(geoSyndicateContents)
      .where(
        scope.where(
          geoSyndicateContents,
          eq(geoSyndicateContents.channel, 'WECHAT_MP'),
          eq(geoSyndicateContents.publishMode, 'WECHAT_MASS_SEND'),
          inArray(geoSyndicateContents.publishStatus, ['DISPATCHING', 'PUBLISHED']),
          sql`${geoSyndicateContents.updatedAt} >= ${dayStartUtc}`,
          isNull(geoSyndicateContents.deletedAt),
        ),
      );
    return res?.count ?? 0;
  },

  // ── 本地 4 平台 POI 核查 ──────────────────────────────────────────────────────

  async listPoiAudits(
    tx: TenantTx,
    tenantId: TenantId,
    storeId?: StoreId,
  ): Promise<GeoPoiAuditRow[]> {
    const scope = createTenantScope(tx, tenantId);
    const conds = storeId ? [eq(geoPoiAudits.storeId, storeId)] : [];
    return scope.selectFrom(geoPoiAudits, ...conds).orderBy(desc(geoPoiAudits.updatedAt));
  },

  async upsertPoiAudit(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly storeId: StoreId;
      readonly platform: GeoPoiPlatform;
      readonly auditStatus: GeoPoiAuditStatus;
      readonly diffItemsJson: Array<{ field: string; expected: string; observed: string }>;
      readonly fixCopyPack: string;
      readonly sourceMode?: string;
      readonly claimGuideJson?: string[];
    },
  ): Promise<GeoPoiAuditRow> {
    const now = new Date();
    const sourceMode = input.sourceMode ?? 'OFFICIAL_MAP_API';
    const claimGuideJson = input.claimGuideJson ?? [];
    const [row] = await tx
      .insert(geoPoiAudits)
      .values({
        id: IdFactory.geoPoiAudit(),
        tenantId,
        storeId: input.storeId,
        platform: input.platform,
        auditStatus: input.auditStatus,
        diffItemsJson: input.diffItemsJson,
        fixCopyPack: input.fixCopyPack,
        sourceMode,
        claimGuideJson,
        resolvedAt: input.auditStatus === 'CONSISTENT' ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [geoPoiAudits.tenantId, geoPoiAudits.storeId, geoPoiAudits.platform],
        set: {
          auditStatus: input.auditStatus,
          diffItemsJson: input.diffItemsJson,
          fixCopyPack: input.fixCopyPack,
          sourceMode,
          claimGuideJson,
          resolvedAt: input.auditStatus === 'CONSISTENT' ? now : null,
          updatedAt: now,
        },
      })
      .returning();
    return row!;
  },

  async resolvePoiAudit(
    tx: TenantTx,
    tenantId: TenantId,
    auditId: GeoPoiAuditId,
  ): Promise<GeoPoiAuditRow | null> {
    const scope = createTenantScope(tx, tenantId);
    const now = new Date();
    const [row] = await scope
      .update(
        geoPoiAudits,
        { auditStatus: 'CONSISTENT', diffItemsJson: [], resolvedAt: now, updatedAt: now },
        eq(geoPoiAudits.id, auditId),
      )
      .returning();
    return row ?? null;
  },
};
