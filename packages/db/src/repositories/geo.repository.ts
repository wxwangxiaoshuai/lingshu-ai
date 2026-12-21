import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  IdFactory,
  type GeoAnchorPageId,
  type GeoComplianceState,
  type GeoIndexState,
  type GeoKeywordId,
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
      })
      .returning();
    return row!;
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
    },
  ): Promise<GeoPoiAuditRow> {
    const now = new Date();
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
        resolvedAt: input.auditStatus === 'CONSISTENT' ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [geoPoiAudits.tenantId, geoPoiAudits.storeId, geoPoiAudits.platform],
        set: {
          auditStatus: input.auditStatus,
          diffItemsJson: input.diffItemsJson,
          fixCopyPack: input.fixCopyPack,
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
