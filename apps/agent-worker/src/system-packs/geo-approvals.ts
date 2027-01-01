import {
  AppError,
  assertPermission,
  GEO_CHANNEL_DAILY_SOFT_LIMITS,
  GEO_SYNDICATE_CHANNEL_LABELS,
  GeoAnchorApprovalSchema,
  GeoAnchorSyncCardPropsSchema,
  GeoBatchSyndicateApprovalSchema,
  GeoContentApprovalSchema,
  GeoMultiSyndicateCardPropsSchema,
  GeoPublishApprovalCardPropsSchema,
  hasPermission,
  IdFactory,
  type DesktopSlotId,
  type GeoSyndicateChannel,
} from '@lingshu/shared';
import { buildPublicAnchorUrl } from '@lingshu/core-domains/geo';
import type { HitlCustomCardBuilder, ToolSpec } from '@lingshu/agent-runtime';
import type { SysGeoPackDeps } from './sys-geo.pack.js';

function stale(): never {
  throw new AppError({
    code: 'RESOURCE_CONFLICT',
    httpStatus: 409,
    message: '版本已变化或当前门店不可访问，请重新核对',
  });
}

function isStoreAccessibleForGeo(ctx: { role: string; storeId?: string }, targetStoreId: string | null): boolean {
  if (ctx.role === 'tenant_owner' && !ctx.storeId) return true;
  return targetStoreId === (ctx.storeId ?? null);
}

export function geoApprovals(deps: SysGeoPackDeps): ToolSpec[] {
  if (!deps.anchorService || !deps.syndicateService) return [];

  const anchor: ToolSpec<typeof GeoAnchorApprovalSchema> = {
    name: 'geo_publish_anchor',
    description: '确认并公开当前门店指定版本的名片，须明确要求上线才可调用',
    parameters: GeoAnchorApprovalSchema,
    minPlanCode: 'LITE',
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    async execute(ctx, args) {
      assertPermission(ctx, 'content.publish');
      const rows = await deps.anchorService!.listAnchorPages(ctx);
      if (!rows.some((row) => row.id === args.anchorPageId && isStoreAccessibleForGeo(ctx, row.storeId))) stale();
      const page = await deps.anchorService!.publishAnchorPage(ctx, args.anchorPageId, args.expectedSnapshotVersion);
      return { anchorPageId: page.id, indexState: page.indexState };
    },
  };

  const content: ToolSpec<typeof GeoContentApprovalSchema> = {
    name: 'geo_publish_content',
    description: '确认当前门店渠道稿件并提交执行。公众号正式群发前必须明确用户意愿。',
    parameters: GeoContentApprovalSchema,
    minPlanCode: 'LITE',
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    async execute(ctx, args) {
      assertPermission(ctx, 'content.publish');
      const item = (await deps.syndicateService!.listSyndicateContents(ctx)).find((i) => i.id === args.contentId);
      if (
        !item ||
        !(await deps.probeService!.listKeywords(ctx)).some(
          (t) => t.id === item.keywordId && isStoreAccessibleForGeo(ctx, t.storeId),
        )
      ) {
        stale();
      }
      const result = await deps.syndicateService!.publishSyndicateContent(ctx, args.contentId, {
        expectedUpdatedAt: args.expectedUpdatedAt,
        publishMode: args.publishMode,
        editedTitle: args.title,
        editedBodyMarkdown: args.summary,
      });
      return { contentId: result.content.id, publishStatus: result.content.publishStatus };
    },
  };

  /** 933：一稿多态多渠道批量派发/存草稿/错峰排队统一 HITL_DECISION 工具 */
  const batchDispatch: ToolSpec<typeof GeoBatchSyndicateApprovalSchema> = {
    name: 'geo_batch_syndicate_dispatch',
    description: '提交一稿多态多渠道分发审批（支持正式发布、存草稿与错峰排队，统一走 HITL_DECISION）',
    parameters: GeoBatchSyndicateApprovalSchema,
    minPlanCode: 'LITE',
    requiredPermission: 'content.publish',
    hitlLevel: 'L2_INLINE_CONFIRM',
    isWriteExternal: true,
    recoveryPolicy: 'MANUAL_RECONCILE',
    actionType: 'geo.batch_syndicate_dispatch',
    async beforeHitlGuard(ctx, rawArgs) {
      const args = GeoBatchSyndicateApprovalSchema.parse(rawArgs);
      const [allContents, allKeywords] = await Promise.all([
        deps.syndicateService!.listSyndicateContents(ctx),
        deps.probeService!.listKeywords(ctx),
      ]);
      const kwById = new Map(allKeywords.map((k) => [k.id, k]));
      const contentById = new Map(allContents.map((c) => [c.id, c]));
      for (const item of args.items) {
        const row = contentById.get(item.contentId);
        const kw = row ? kwById.get(row.keywordId) : undefined;
        if (!row || !kw || !isStoreAccessibleForGeo(ctx, kw.storeId)) stale();
      }
    },
    async execute(ctx, args) {
      assertPermission(ctx, 'content.publish');
      const [allContents, allKeywords] = await Promise.all([
        deps.syndicateService!.listSyndicateContents(ctx),
        deps.probeService!.listKeywords(ctx),
      ]);
      const kwById = new Map(allKeywords.map((k) => [k.id, k]));
      const contentById = new Map(allContents.map((c) => [c.id, c]));
      for (const item of args.items) {
        const row = contentById.get(item.contentId);
        const kw = row ? kwById.get(row.keywordId) : undefined;
        if (!row || !kw || !isStoreAccessibleForGeo(ctx, kw.storeId)) stale();
      }
      return deps.syndicateService!.batchDispatch(ctx, {
        items: args.items.map((item) => ({
          contentId: item.contentId,
          publishMode: item.publishMode,
          targetSlotId: item.targetSlotId as DesktopSlotId | undefined,
          scheduleAt: item.scheduleAt ? new Date(item.scheduleAt) : undefined,
          allowOfflineQueue: item.allowOfflineQueue,
          forceOverDailyLimit: item.forceOverDailyLimit,
        })),
        idempotencyKey: `hitl_batch:${args.batchGroupId}`,
      });
    },
  };

  return [anchor as ToolSpec, content as ToolSpec, batchDispatch as ToolSpec];
}

export function geoBuilders(deps: SysGeoPackDeps) {
  const builders = new Map<string, HitlCustomCardBuilder>();

  builders.set('geo_publish_anchor', async (ctx, input) => {
    const args = GeoAnchorApprovalSchema.parse(input.args);
    const page = (await deps.anchorService?.listAnchorPages(ctx))?.find((p) => p.id === args.anchorPageId);
    if (
      !page ||
      !deps.publicBaseUrl ||
      !isStoreAccessibleForGeo(ctx, page.storeId) ||
      page.snapshotVersion !== args.expectedSnapshotVersion
    ) {
      stale();
    }
    const draft = page.draftSnapshotJson ?? {};
    const prior = page.publishedSnapshotJson ?? {};
    const route = draft._route as { tenantSlug: string; storeSlug: string | null } | undefined;
    const diffFields = Object.entries({
      storeName: '名称',
      mainBusiness: '业务',
      address: '地址',
      businessHours: '营业时间',
      contactPhone: '电话',
      wecomQrUrl: '企业微信',
      leadFormEnabled: '在线预约',
      giftCode: '口令',
    })
      .filter(([key]) => prior[key] !== draft[key])
      .map(([key, fieldLabel]) => {
        const label = (v: unknown) => (key === 'wecomQrUrl' ? (v ? '已配置' : '未配置') : String(v ?? '').slice(0, 400));
        return { fieldLabel, before: label(prior[key]), after: label(draft[key]) };
      });
    const props = GeoAnchorSyncCardPropsSchema.parse({
      approvalId: input.approvalId,
      anchorPageId: page.id,
      storeName: draft.storeName,
      publicUrl: buildPublicAnchorUrl(
        deps.publicBaseUrl,
        route?.tenantSlug ?? page.tenantSlug,
        route ? route.storeSlug : page.storeSlug,
      ),
      canDecide: hasPermission(ctx.role, 'content.publish'),
      diffFields,
      compliancePassed: page.complianceState === 'PASS' && page.factsComplete && !page.adminForceOffline,
    });
    return {
      version: '1.0',
      updateComponents: {
        surfaceId: IdFactory.surface(),
        components: [{ id: 'geo_sync_' + page.id, component: 'geo_anchor_sync_card', props }],
      },
    };
  });

  builders.set('geo_publish_content', async (ctx, input) => {
    const args = GeoContentApprovalSchema.parse(input.args);
    const item = (await deps.syndicateService?.listSyndicateContents(ctx))?.find((i) => i.id === args.contentId);
    if (
      !item ||
      item.updatedAt.toISOString() !== args.expectedUpdatedAt ||
      !(await deps.probeService!.listKeywords(ctx)).some(
        (t) => t.id === item.keywordId && isStoreAccessibleForGeo(ctx, t.storeId),
      )
    ) {
      stale();
    }
    const props = GeoPublishApprovalCardPropsSchema.parse({
      approvalId: input.approvalId,
      contentId: item.id,
      channel: item.channel,
      title: args.title ?? item.title,
      summaryPreview: item.summary,
      bodyMarkdown: args.summary ?? item.bodyMarkdown,
      expectedUpdatedAt: args.expectedUpdatedAt,
      canDecide: hasPermission(ctx.role, 'content.publish'),
      compliancePassed: item.complianceState === 'PASS',
      softAttributionCode: item.softAttributionCode ?? undefined,
    });
    return {
      version: '1.0',
      updateComponents: {
        surfaceId: IdFactory.surface(),
        components: [{ id: 'geo_content_' + item.id, component: 'geo_publish_approval_card', props }],
      },
    };
  });

  /** 933：构造 geo_multi_syndicate 强事务审批卡 */
  builders.set('geo_batch_syndicate_dispatch', async (ctx, input) => {
    const args = GeoBatchSyndicateApprovalSchema.parse(input.args);
    const [allContents, allKeywords] = await Promise.all([
      deps.syndicateService?.listSyndicateContents(ctx) ?? Promise.resolve([]),
      deps.probeService?.listKeywords(ctx) ?? Promise.resolve([]),
    ]);
    const kwMap = new Map(allKeywords.map((k) => [k.id, k]));
    const contentMap = new Map(allContents.map((c) => [c.id, c]));
    const variants = [];
    for (const item of args.items) {
      const row = contentMap.get(item.contentId);
      const kw = row ? kwMap.get(row.keywordId) : undefined;
      if (!row || !kw || !isStoreAccessibleForGeo(ctx, kw.storeId)) stale();
      const channel = row.channel as GeoSyndicateChannel;
      const usage =
        item.targetSlotId && deps.syndicateService
          ? await deps.syndicateService.getSlotDailyUsage(ctx, channel, item.targetSlotId as DesktopSlotId)
          : { todayPublishedCount: 0, dailySoftLimit: GEO_CHANNEL_DAILY_SOFT_LIMITS[channel], overDailyLimit: false };
      variants.push({
        contentId: row.id,
        keywordId: row.keywordId,
        keywordText: kw.keyword ?? '买单意图词',
        channel,
        channelLabel: GEO_SYNDICATE_CHANNEL_LABELS[channel],
        title: row.title,
        summaryPreview: row.summary.slice(0, 400),
        publishMode: item.publishMode,
        complianceState: row.complianceState,
        complianceReasons: [],
        mediaSource: row.mediaSource ?? 'NONE',
        mediaCount: Array.isArray(row.mediaFileIdsJson) ? row.mediaFileIdsJson.length : 0,
        slotId: (item.targetSlotId ?? row.targetSlotId ?? null) as string | null,
        slotLabel: null,
        slotOnline: true,
        todayPublishedCount: usage.todayPublishedCount,
        dailySoftLimit: usage.dailySoftLimit,
        overDailyLimit: usage.overDailyLimit,
        expectedUpdatedAt: row.updatedAt.toISOString(),
      });
    }
    const props = GeoMultiSyndicateCardPropsSchema.parse({
      approvalId: input.approvalId,
      batchGroupId: args.batchGroupId,
      recommendationReason: '基于行业信源权重与渠道适配公式生成一稿多态方案',
      effectiveWeightTier: 'PRIOR_FALLBACK',
      totalChargedPoints: 0,
      variants,
      failedChannels: [],
      canPublishFormal: ctx.role !== 'store_operator',
      canDecide: hasPermission(ctx.role, 'content.publish'),
    });
    return {
      version: '1.0',
      updateComponents: {
        surfaceId: IdFactory.surface(),
        components: [{ id: `geo_multi_${args.batchGroupId}`, component: 'geo_multi_syndicate', props }],
      },
    };
  });

  return builders;
}
