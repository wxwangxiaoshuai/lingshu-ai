import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, notInArray, sql, type SQL } from 'drizzle-orm';
import {
  IdFactory,
  type GeoAnchorPageId,
  type GeoIndexState,
  type GeoSyndicateContentId,
  type GeoTemplateCode,
  type StoreId,
  type SubscriptionStatus,
  type TenantId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx } from '../client.js';
import { subscriptions } from '../schema/billing.js';
import {
  geoAnchorPages,
  geoAnchorSlugRedirects,
  geoProbeResults,
  geoSourceAuthorityGraph,
  geoSyndicateContents,
  geoTenantStates,
  type GeoSourceAuthorityGraphRow,
} from '../schema/geo.js';
import { stores, tenants } from '../schema/tenant.js';

/** 公开托管名片页只读白名单投影（严禁返回 draft_snapshot_json / pending_diff_json / admin_offline_reason） */
export interface PublicAnchorPageProjection {
  readonly id: GeoAnchorPageId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly city: string | null;
  readonly industryCode: string | null;
  readonly subIndustryCode: string | null;
  readonly templateCode: GeoTemplateCode;
  readonly indexState: GeoIndexState;
  readonly adminForceOffline: boolean;
  readonly publishedSnapshotJson: Record<string, unknown> | null;
  readonly conversionConfigJson: Record<string, unknown>;
  readonly aiCitedCount: number;
  readonly lastCitedAt: Date | null;
  readonly updatedAt: Date;
}

export interface PublicAnchorLeadRoutingProjection {
  readonly id: GeoAnchorPageId;
  readonly tenantId: TenantId;
  readonly storeId: StoreId | null;
  readonly adminForceOffline: boolean;
  readonly indexState: GeoIndexState;
  readonly subscriptionStatus: SubscriptionStatus | null;
  readonly publishedSnapshotJson: Record<string, unknown> | null;
  readonly conversionConfigJson: Record<string, unknown>;
}

export interface AdminGeoAnchorGovernanceRow {
  readonly planCode:string|null;
  readonly id: GeoAnchorPageId;
  readonly tenantId: TenantId;
  readonly tenantName: string;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly tenantSlug: string;
  readonly storeSlug: string | null;
  readonly city: string | null;
  readonly industryCode: string | null;
  readonly indexState: GeoIndexState;
  readonly complianceState: string;
  readonly adminForceOffline: boolean;
  readonly adminOfflineReason: string | null;
  readonly crawlerHits30d: number;
  readonly updatedAt: Date;
}

const PUBLIC_ANCHOR_SELECT = {
  id: geoAnchorPages.id,
  tenantId: geoAnchorPages.tenantId,
  storeId: geoAnchorPages.storeId,
  tenantSlug: geoAnchorPages.tenantSlug,
  storeSlug: geoAnchorPages.storeSlug,
  city: geoAnchorPages.city,
  industryCode: geoAnchorPages.industryCode,
  subIndustryCode: geoAnchorPages.subIndustryCode,
  templateCode: geoAnchorPages.templateCode,
  indexState: geoAnchorPages.indexState,
  adminForceOffline: geoAnchorPages.adminForceOffline,
  publishedSnapshotJson: geoAnchorPages.publishedSnapshotJson,
  conversionConfigJson: geoAnchorPages.conversionConfigJson,
  aiCitedCount: geoAnchorPages.aiCitedCount,
  lastCitedAt: geoAnchorPages.lastCitedAt,
  updatedAt: geoAnchorPages.updatedAt,
} as const;

/**
 * GEO 公开只读 *Platform 白名单投影、管理端风控治理与脱敏信源图谱仓储（仅接受 PlatformTx）
 */
export const geoPublicRepository = {
  /** 公开 SSR 查找：仅投影白名单列，绝不投影 draft/pending/adminOfflineReason */
  async findPublicAnchorPageBySlugPlatform(
    tx: PlatformTx,
    tenantSlug: string,
    storeSlug: string | null,
  ): Promise<PublicAnchorPageProjection | null> {
    const tSlug = tenantSlug.trim().toLowerCase();
    const sSlug = storeSlug ? storeSlug.trim().toLowerCase() : '';
    const [row] = await tx
      .select(PUBLIC_ANCHOR_SELECT)
      .from(geoAnchorPages)
      .where(
        and(
          sql`lower(${geoAnchorPages.tenantSlug}) = ${tSlug}`,
          sql`coalesce(lower(${geoAnchorPages.storeSlug}), '') = ${sSlug}`,
          isNull(geoAnchorPages.deletedAt),
        ),
      )
      .limit(1);
    return (row as PublicAnchorPageProjection | undefined) ?? null;
  },

  /** 公开 301 重定向查找（仅在活跃名片页未命中后调用） */
  async findPublicSlugRedirectPlatform(
    tx: PlatformTx,
    oldTenantSlug: string,
    oldStoreSlug: string | null,
  ): Promise<{ readonly newTenantSlug: string; readonly newStoreSlug: string | null } | null> {
    const tSlug = oldTenantSlug.trim().toLowerCase();
    const sSlug = oldStoreSlug ? oldStoreSlug.trim().toLowerCase() : '';
    const [row] = await tx
      .select({
        newTenantSlug: geoAnchorSlugRedirects.newTenantSlug,
        newStoreSlug: geoAnchorSlugRedirects.newStoreSlug,
      })
      .from(geoAnchorSlugRedirects)
      .where(
        and(
          sql`lower(${geoAnchorSlugRedirects.oldTenantSlug}) = ${tSlug}`,
          sql`coalesce(lower(${geoAnchorSlugRedirects.oldStoreSlug}), '') = ${sSlug}`,
        ),
      )
      .limit(1);
    return row ?? null;
  },

  /** 全局 Slug 冲突与防跨租户抢占检测（创建/修改 Slug 时调用） */
  async checkSlugConflictPlatform(
    tx: PlatformTx,
    input: {
      readonly tenantId: TenantId;
      readonly excludeAnchorPageId?: GeoAnchorPageId;
      readonly tenantSlug: string;
      readonly storeSlug: string | null;
    },
  ): Promise<{ readonly conflict: boolean; readonly reason?: 'ACTIVE_SLUG_TAKEN' | 'REDIRECT_RESERVED_BY_OTHER' }> {
    const tSlug = input.tenantSlug.trim().toLowerCase();
    const sSlug = input.storeSlug ? input.storeSlug.trim().toLowerCase() : '';

    const activeConds: SQL[] = [
      sql`lower(${geoAnchorPages.tenantSlug}) = ${tSlug}`,
      sql`coalesce(lower(${geoAnchorPages.storeSlug}), '') = ${sSlug}`,
      isNull(geoAnchorPages.deletedAt),
    ];
    if (input.excludeAnchorPageId) {
      activeConds.push(ne(geoAnchorPages.id, input.excludeAnchorPageId));
    }
    const [activeHit] = await tx
      .select({ id: geoAnchorPages.id })
      .from(geoAnchorPages)
      .where(and(...activeConds))
      .limit(1);
    if (activeHit) return { conflict: true, reason: 'ACTIVE_SLUG_TAKEN' };

    const [redirectHit] = await tx
      .select({ tenantId: geoAnchorSlugRedirects.tenantId })
      .from(geoAnchorSlugRedirects)
      .where(
        and(
          sql`lower(${geoAnchorSlugRedirects.oldTenantSlug}) = ${tSlug}`,
          sql`coalesce(lower(${geoAnchorSlugRedirects.oldStoreSlug}), '') = ${sSlug}`,
          ne(geoAnchorSlugRedirects.tenantId, input.tenantId),
        ),
      )
      .limit(1);
    if (redirectHit) return { conflict: true, reason: 'REDIRECT_RESERVED_BY_OTHER' };
    return { conflict: false };
  },

  /** 公开留资反查：带订阅态拦截停服/强制下线页 */
  async findPublicAnchorRoutingByIdPlatform(
    tx: PlatformTx,
    anchorPageId: GeoAnchorPageId,
  ): Promise<PublicAnchorLeadRoutingProjection | null> {
    const [row] = await tx
      .select({
        id: geoAnchorPages.id,
        tenantId: geoAnchorPages.tenantId,
        storeId: geoAnchorPages.storeId,
        adminForceOffline: geoAnchorPages.adminForceOffline,
        indexState: geoAnchorPages.indexState,
        subscriptionStatus: subscriptions.status,
        publishedSnapshotJson: geoAnchorPages.publishedSnapshotJson,
        conversionConfigJson: geoAnchorPages.conversionConfigJson,
      })
      .from(geoAnchorPages)
      .leftJoin(subscriptions, eq(subscriptions.tenantId, geoAnchorPages.tenantId))
      .where(and(eq(geoAnchorPages.id, anchorPageId), isNull(geoAnchorPages.deletedAt)))
      .limit(1);
    return (row as PublicAnchorLeadRoutingProjection | undefined) ?? null;
  },

  /** 公开 /sitemap.xml 与 /directory 列表（硬上界 50,000） */
  async listIndexableAnchorPagesPlatform(
    tx: PlatformTx,
    filter: {
      readonly city?: string;
      readonly industryCode?: string;
      readonly subIndustryCode?: string;
      readonly offset?: number;
      readonly limit?: number;
    },
  ): Promise<PublicAnchorPageProjection[]> {
    const conds: SQL[] = [
      eq(geoAnchorPages.indexState, 'INDEXABLE'),
      eq(geoAnchorPages.adminForceOffline, false),
      isNull(geoAnchorPages.deletedAt),
    ];
    if (filter.city) conds.push(eq(geoAnchorPages.city, filter.city));
    if (filter.industryCode) conds.push(eq(geoAnchorPages.industryCode, filter.industryCode));
    if (filter.subIndustryCode) conds.push(eq(geoAnchorPages.subIndustryCode, filter.subIndustryCode));
    const safeLimit = Math.min(Math.max(1, filter.limit ?? 50), 50_000);
    const safeOffset = Math.max(0, filter.offset ?? 0);
    const rows = await tx
      .select(PUBLIC_ANCHOR_SELECT)
      .from(geoAnchorPages)
      .where(and(...conds))
      .orderBy(desc(geoAnchorPages.updatedAt))
      .limit(safeLimit)
      .offset(safeOffset);
    return rows as PublicAnchorPageProjection[];
  },

  // ── 管理端托管域治理 ──────────────────────────────────────────────────────────

  async listAnchorPagesForAdminPlatform(
    tx: PlatformTx,
    filter: { readonly indexState?: string; readonly limit?: number; readonly offset?: number },
  ): Promise<AdminGeoAnchorGovernanceRow[]> {
    const conds: SQL[] = [isNull(geoAnchorPages.deletedAt)];
    if (filter.indexState) conds.push(eq(geoAnchorPages.indexState, filter.indexState));
    const rows = await tx
      .select({
        id: geoAnchorPages.id,
        tenantId: geoAnchorPages.tenantId,
        tenantName: tenants.name,
        planCode:subscriptions.planCode,
        storeId: geoAnchorPages.storeId,
        storeName: stores.name,
        tenantSlug: geoAnchorPages.tenantSlug,
        storeSlug: geoAnchorPages.storeSlug,
        city: geoAnchorPages.city,
        industryCode: geoAnchorPages.industryCode,
        indexState: geoAnchorPages.indexState,
        complianceState: geoAnchorPages.complianceState,
        adminForceOffline: geoAnchorPages.adminForceOffline,
        adminOfflineReason: geoAnchorPages.adminOfflineReason,
        crawlerHits30d: geoAnchorPages.crawlerHits30d,
        updatedAt: geoAnchorPages.updatedAt,
      })
      .from(geoAnchorPages)
      .innerJoin(tenants, eq(tenants.id, geoAnchorPages.tenantId))
      .leftJoin(stores, eq(stores.id, geoAnchorPages.storeId))
      .leftJoin(subscriptions,eq(subscriptions.tenantId,geoAnchorPages.tenantId))
      .where(and(...conds))
      .orderBy(desc(geoAnchorPages.updatedAt))
      .limit(Math.min(filter.limit ?? 50, 200))
      .offset(Math.max(0, filter.offset ?? 0));
    return rows as AdminGeoAnchorGovernanceRow[];
  },

  async setAdminForceOfflinePlatform(
    tx: PlatformTx,
    anchorPageId: GeoAnchorPageId,
    offline: boolean,
    reason: string,
  ): Promise<{
    readonly id: GeoAnchorPageId;
    readonly tenantId: TenantId;
    readonly tenantSlug: string;
    readonly storeSlug: string | null;
  } | null> {
    const [row] = await tx
      .update(geoAnchorPages)
      .set({
        adminForceOffline: offline,
        adminOfflineReason: offline ? reason : null,
        indexState: offline ? 'BLOCKED_NOINDEX' : 'PREVIEW_NOINDEX',
        updatedAt: new Date(),
      })
      .where(and(eq(geoAnchorPages.id, anchorPageId), isNull(geoAnchorPages.deletedAt)))
      .returning({
        id: geoAnchorPages.id,
        tenantId: geoAnchorPages.tenantId,
        tenantSlug: geoAnchorPages.tenantSlug,
        storeSlug: geoAnchorPages.storeSlug,
      });
    return (row as { id: GeoAnchorPageId; tenantId: TenantId; tenantSlug: string; storeSlug: string | null } | undefined) ?? null;
  },

  /** 批量更新 30 天滑动窗口爬虫抓取数（单事务分批合并，消除逐页独立事务） */
  async batchUpdateCrawlerHits30dPlatform(
    tx: PlatformTx,
    updates: ReadonlyArray<{ readonly anchorPageId: GeoAnchorPageId; readonly hits30d: number }>,
    now: Date,
  ): Promise<number> {
    if (updates.length === 0) return 0;
    const CHUNK = 200;
    let total = 0;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const slice = updates.slice(i, i + CHUNK);
      const caseParts = slice.map((u) => sql`WHEN ${u.anchorPageId} THEN ${u.hits30d}`);
      const ids = slice.map((u) => u.anchorPageId);
      await tx
        .update(geoAnchorPages)
        .set({
          crawlerHits30d: sql<number>`CASE ${geoAnchorPages.id} ${sql.join(caseParts, sql` `)} ELSE ${geoAnchorPages.crawlerHits30d} END`,
          lastCrawledAt: now,
          updatedAt: now,
        })
        .where(inArray(geoAnchorPages.id, ids));
      total += slice.length;
    }
    return total;
  },

  /** 将近 30 天内无任何新抓取但历史非零的名片页归零（利用同事务前一步 lastCrawledAt=now 零参数更新） */
  async resetStaleCrawlerHits30dPlatform(
    tx: PlatformTx,
    _activePageIds: readonly GeoAnchorPageId[],
    now: Date,
  ): Promise<void> {
    await tx
      .update(geoAnchorPages)
      .set({ crawlerHits30d: 0, updatedAt: now })
      .where(
        and(
          gt(geoAnchorPages.crawlerHits30d, 0),
          isNull(geoAnchorPages.deletedAt),
          sql`(${geoAnchorPages.lastCrawledAt} IS NULL OR ${geoAnchorPages.lastCrawledAt} < ${now})`,
        ),
      );
  },

  /** 批量更新单页 30 天滑动窗口爬虫抓取数（兼容旧调用） */
  async updateCrawlerHits30dPlatform(
    tx: PlatformTx,
    anchorPageId: GeoAnchorPageId,
    hits30d: number,
    now: Date,
  ): Promise<void> {
    await tx
      .update(geoAnchorPages)
      .set({ crawlerHits30d: hits30d, lastCrawledAt: now, updatedAt: now })
      .where(eq(geoAnchorPages.id, anchorPageId));
  },

  /** 生命周期扫表候选租户（按 tenant_id 稳定升序游标分页，彻底消除 200 租户硬截断饿死） */
  async listLifecycleCandidateTenantsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 200,
    afterTenantId?: TenantId,
  ): Promise<TenantId[]> {
    const downgradeConds: SQL[] = [
      isNotNull(geoTenantStates.downgradeGraceDeadlineAt),
      lte(geoTenantStates.downgradeGraceDeadlineAt, now),
    ];
    const anchorConds: SQL[] = [
      eq(geoAnchorPages.indexState, 'INDEXABLE'),
      isNull(geoAnchorPages.deletedAt),
    ];
    if (afterTenantId) {
      downgradeConds.push(gt(geoTenantStates.tenantId, afterTenantId));
      anchorConds.push(gt(geoAnchorPages.tenantId, afterTenantId));
    }
    const [downgradeRows, anchorRows] = await Promise.all([
      tx
        .selectDistinct({ tenantId: geoTenantStates.tenantId })
        .from(geoTenantStates)
        .where(and(...downgradeConds))
        .orderBy(asc(geoTenantStates.tenantId))
        .limit(limit),
      tx
        .selectDistinct({ tenantId: geoAnchorPages.tenantId })
        .from(geoAnchorPages)
        .where(and(...anchorConds))
        .orderBy(asc(geoAnchorPages.tenantId))
        .limit(limit),
    ]);
    const merged = Array.from(
      new Set<TenantId>([
        ...downgradeRows.map((r) => r.tenantId as TenantId),
        ...anchorRows.map((r) => r.tenantId as TenantId),
      ]),
    ).sort();
    return merged.slice(0, limit);
  },

  /** 独立扫描存在滞留 DISPATCHING 孤儿探针的全部租户（覆盖未上线名片页的租户，稳定游标分页） */
  async listStaleDispatchingTenantsPlatform(
    tx: PlatformTx,
    staleCutoff: Date,
    limit = 200,
    afterTenantId?: TenantId,
  ): Promise<TenantId[]> {
    const conds: SQL[] = [
      eq(geoProbeResults.status, 'DISPATCHING'),
      isNull(geoProbeResults.desktopExecutionId),
      lte(geoProbeResults.updatedAt, staleCutoff),
    ];
    if (afterTenantId) {
      conds.push(gt(geoProbeResults.tenantId, afterTenantId));
    }
    const rows = await tx
      .selectDistinct({ tenantId: geoProbeResults.tenantId })
      .from(geoProbeResults)
      .where(and(...conds))
      .orderBy(asc(geoProbeResults.tenantId))
      .limit(limit);
    return rows.map((r) => r.tenantId as TenantId);
  },

  // ── 平台级脱敏信源权重图谱（物理无 tenant_id） ─────────────────────────────────

  /** 933：脱敏只读信源图谱查询（接受 AnyDbTx，供商家侧在 TenantTx 内无冲突读取；强制显式匹配 subIndustryCode） */
  async listSourceAuthorityGraphReadonly(
    tx: AnyDbTx,
    filter: {
      readonly industryCode?: string;
      readonly subIndustryCode?: string;
      readonly engine?: string;
      readonly windowDays?: number;
      readonly limit?: number;
    },
  ): Promise<GeoSourceAuthorityGraphRow[]> {
    const conds: SQL[] = [];
    if (filter.industryCode) conds.push(eq(geoSourceAuthorityGraph.industryCode, filter.industryCode));
    if (filter.subIndustryCode !== undefined) {
      conds.push(eq(geoSourceAuthorityGraph.subIndustryCode, filter.subIndustryCode));
    }
    if (filter.engine) conds.push(eq(geoSourceAuthorityGraph.engine, filter.engine));
    if (filter.windowDays) conds.push(eq(geoSourceAuthorityGraph.windowDays, filter.windowDays));
    return tx
      .select()
      .from(geoSourceAuthorityGraph)
      .where(conds.length > 0 ? and(...conds) : undefined)
      .orderBy(desc(geoSourceAuthorityGraph.weightedRankScore))
      .limit(Math.min(filter.limit ?? 100, 500));
  },

  async listSourceAuthorityGraphPlatform(
    tx: PlatformTx,
    filter: {
      readonly industryCode?: string;
      readonly subIndustryCode?: string;
      readonly engine?: string;
      readonly windowDays?: number;
      readonly limit?: number;
    },
  ): Promise<GeoSourceAuthorityGraphRow[]> {
    return geoPublicRepository.listSourceAuthorityGraphReadonly(tx, filter);
  },

  /** 扫描近 N 天已成功探针结果的脱敏白名单列（按 (created_at, id) 游标分页，过滤已软删租户，严禁投影 tenantId/品牌名/正文） */
  async listAnonymizedProbeCitationsPlatform(
    tx: PlatformTx,
    since: Date,
    limit = 2000,
    cursor?: { readonly createdAt: Date; readonly id: string } | string,
  ): Promise<
    Array<{
      readonly id: string;
      readonly createdAt: Date;
      readonly industryCode: string;
      readonly subIndustryCode: string | null;
      readonly engine: string;
      readonly brandRank: number | null;
      readonly citedDomains: string[];
    }>
  > {
    const conds: SQL[] = [
      eq(geoProbeResults.status, 'SUCCEEDED'),
      gte(geoProbeResults.createdAt, since),
      isNull(tenants.deletedAt),
    ];
    if (typeof cursor === 'string' && cursor) {
      conds.push(gt(geoProbeResults.id, cursor));
    } else if (cursor && typeof cursor === 'object') {
      conds.push(
        sql`(${geoProbeResults.createdAt}, ${geoProbeResults.id}) > (${cursor.createdAt}, ${cursor.id})`,
      );
    }
    const rows = await tx
      .select({
        id: geoProbeResults.id,
        createdAt: geoProbeResults.createdAt,
        industryCode: tenants.industry,
        subIndustryCode: tenants.subIndustry,
        engine: geoProbeResults.engine,
        brandRank: geoProbeResults.brandRank,
        citedDomains: geoProbeResults.citedDomains,
      })
      .from(geoProbeResults)
      .innerJoin(tenants, eq(tenants.id, geoProbeResults.tenantId))
      .where(and(...conds))
      .orderBy(asc(geoProbeResults.createdAt), asc(geoProbeResults.id))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      industryCode: r.industryCode ?? 'general',
      subIndustryCode: r.subIndustryCode ?? null,
      engine: r.engine,
      brandRank: r.brandRank,
      citedDomains: Array.isArray(r.citedDomains) ? r.citedDomains : [],
    }));
  },

  /** 原子覆盖指定窗口的脱敏信源图谱（含 subIndustryCode 两级复合键，按 500 行分片写入） */
  async replaceSourceGraphWindowPlatform(
    tx: PlatformTx,
    windowDays: number,
    entries: ReadonlyArray<{
      readonly industryCode: string;
      readonly subIndustryCode?: string;
      readonly engine: string;
      readonly citedDomain: string;
      readonly contentFormTag: string;
      readonly citationCount: number;
      readonly weightedRankScore: number;
    }>,
    now: Date,
  ): Promise<void> {
    await tx.delete(geoSourceAuthorityGraph).where(eq(geoSourceAuthorityGraph.windowDays, windowDays));
    if (entries.length === 0) return;
    const CHUNK = 500;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const slice = entries.slice(i, i + CHUNK);
      await tx.insert(geoSourceAuthorityGraph).values(
        slice.map((e) => ({
          id: IdFactory.geoSourceAuthorityGraph(),
          industryCode: e.industryCode,
          subIndustryCode: e.subIndustryCode ?? '',
          engine: e.engine,
          citedDomain: e.citedDomain,
          contentFormTag: e.contentFormTag,
          windowDays,
          citationCount: e.citationCount,
          weightedRankScore: e.weightedRankScore,
          lastAggregatedAt: now,
          updatedAt: now,
        })),
      );
    }
  },

  /** 933：扫描到点漏派的 SCHEDULED 错峰排队稿件（供 geo.syndicate-schedule-sweep 每 5 分钟游标补偿 · D-08） */
  async listDueScheduledSyndicateContentsPlatform(
    tx: PlatformTx,
    cutoff: Date,
    limit = 100,
    afterId?: GeoSyndicateContentId,
  ): Promise<
    Array<{
      readonly id: GeoSyndicateContentId;
      readonly tenantId: TenantId;
      readonly scheduleNonce: string;
      readonly scheduledAt: Date;
    }>
  > {
    const conds = [
      eq(geoSyndicateContents.publishStatus, 'SCHEDULED'),
      isNull(geoSyndicateContents.deletedAt),
      isNotNull(geoSyndicateContents.scheduleNonce),
      lte(geoSyndicateContents.scheduledAt, cutoff),
    ];
    if (afterId) conds.push(gt(geoSyndicateContents.id, afterId));
    const rows = await tx
      .select({
        id: geoSyndicateContents.id,
        tenantId: geoSyndicateContents.tenantId,
        scheduleNonce: geoSyndicateContents.scheduleNonce,
        scheduledAt: geoSyndicateContents.scheduledAt,
      })
      .from(geoSyndicateContents)
      .where(and(...conds))
      .orderBy(asc(geoSyndicateContents.id))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id as GeoSyndicateContentId,
      tenantId: r.tenantId as TenantId,
      scheduleNonce: r.scheduleNonce!,
      scheduledAt: r.scheduledAt!,
    }));
  },
};
