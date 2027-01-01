import {activeStore,assertGeoResource,assertGeoResources,scopedPages,scopedContent} from './geo-scope.js';
import {listGeoIndustryPlaybookCatalog, renderPublicAnchorHtml} from '@lingshu/core-domains/geo';
import {ApiResult} from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import {
  AppError,
  assertPermission,
  BatchDispatchGeoSyndicateBodySchema,
  BatchGenerateGeoSyndicateBodySchema,
  CreateGeoKeywordBodySchema,
  EliminateGeoKeywordBodySchema,
  GenerateGeoSyndicateBodySchema,
  GeoAnchorPageIdSchema,
  GeoColdStartDiagnoseBodySchema,
  GeoKeywordIdSchema,
  GeoReportQuerySchema,
  GeoPublishVersionSchema,
  GeoPoiAuditIdSchema,
  GeoProbeResultIdSchema,
  GeoSyndicateChannelMetricsQuerySchema,
  GeoSyndicateContentIdSchema,
  PublishGeoSyndicateBodySchema,
  RedisKeys,
  RetainGeoDowngradeStoreBodySchema,
  RunGeoPoiAuditBodySchema,
  RunGeoProbeBodySchema,
  SubmitGeoBacklinkBodySchema,
  UpdateGeoAnchorSettingsBodySchema,
  UpdateGeoKeywordBodySchema,
  UpdateGeoSyndicateVariantBodySchema,
  UpsertGeoAnchorPageBodySchema,
  type DesktopSlotId,
  type GeoKeywordId,
  type StoreId,
} from '@lingshu/shared';
import type {
  createGeoAnchorService,
  createGeoProbeService,
  createGeoSyndicateService,
} from '@lingshu/core-domains/geo';
import type { createMapPoiRadarService } from '@lingshu/core-domains/map-radar';
import type { RedisHandle } from '@lingshu/redis';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import { registerMerchantGeoSyndicateStreamRoute } from './merchant-geo-syndicate-stream.routes.js';

type RedisClient = RedisHandle['client'];

export interface MerchantGeoRoutesDeps {
  readonly guards: AuthGuards;
  readonly publicBaseUrl?: string;
  readonly redis: RedisClient;
  readonly probeService: ReturnType<typeof createGeoProbeService>;
  readonly anchorService: ReturnType<typeof createGeoAnchorService>;
  readonly syndicateService: ReturnType<typeof createGeoSyndicateService>;
  readonly mapPoiRadarService?: ReturnType<typeof createMapPoiRadarService>;
  readonly profileReader?: import('@lingshu/core-domains/geo').GeoBusinessProfileReaderPort;
  readonly getPublicationCode?:(tenantId:import('@lingshu/shared').TenantId,id:string)=>Promise<{downloadUrl:string;expiresAtIso:string}|null>;
  readonly sendRefreshVerifyMedia?: (tenantId: import('@lingshu/shared').TenantId, executionId: string) => Promise<void>;
}

/**
 * 商家端 GEO 三明治获客 API 路由（/api/v1/merchant/geo/*，强制 TenantContext + RBAC）
 */
export function registerMerchantGeoRoutes(app: FastifyInstance, deps: MerchantGeoRoutesDeps): void {
  const { guards } = deps;
  registerMerchantGeoSyndicateStreamRoute(app, deps);

  app.get('/geo/overview', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const ctx=req.tenantContext!;
    const query=GeoReportQuerySchema.parse(req.query);
    const profile=await deps.profileReader?.readStoreProfile(ctx.tenantId,ctx.storeId??query.storeId??null);
    const data={...await deps.syndicateService.getOverview(ctx,query),profileReady:Boolean(profile?.storeName&&profile.city&&profile.mainBusiness)};
    return ApiResult.ok({ data },req.traceId);
  });

  app.post(
    '/geo/diagnosis/cold-start',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const body = GeoColdStartDiagnoseBodySchema.parse(req.body ?? {});
      const data = await deps.probeService.coldStartDiagnose(req.tenantContext!, {...body,storeId:activeStore(req.tenantContext!,body.storeId)});
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.get('/geo/keywords', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const data = await deps.probeService.listKeywords(req.tenantContext!);
    return ApiResult.ok({ data },req.traceId);
  });

  app.post('/geo/keywords', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const body = CreateGeoKeywordBodySchema.parse(req.body);
    const data = await deps.probeService.createKeyword(req.tenantContext!, {...body,storeId:activeStore(req.tenantContext!,body.storeId)});
    return ApiResult.ok({ data },req.traceId);
  });

  app.patch('/geo/keywords/:id', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const keywordId = GeoKeywordIdSchema.parse((req.params as { id: string }).id);
    await assertGeoResource(deps,req.tenantContext!,"term",keywordId);
    const body = UpdateGeoKeywordBodySchema.parse(req.body);
    const data = await deps.probeService.updateKeyword(req.tenantContext!, keywordId, body);
    return ApiResult.ok({ data },req.traceId);
  });

  app.post(
    '/geo/keywords/:id/eliminate',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const keywordId = GeoKeywordIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"term",keywordId);
      const body = EliminateGeoKeywordBodySchema.parse(req.body ?? {});
      const data = await deps.probeService.eliminateKeyword(
        req.tenantContext!,
        keywordId,
        body.replacementKeyword
          ? { keyword: body.replacementKeyword, category: body.replacementCategory }
          : undefined,
      );
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.post('/geo/probes/run', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const body = RunGeoProbeBodySchema.parse(req.body);
    if (body.probeMode === 'DESKTOP_REAL') {
      // 桌面端真探针按权限包统一校验 desktop.operate，禁止硬编码角色名
      assertPermission(req.tenantContext!, 'desktop.operate');
    }
    const data = await deps.probeService.triggerProbe(req.tenantContext!, body);
    return ApiResult.ok({ data },req.traceId);
  });

  app.get(
    '/geo/probes/results/:id/evidence',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const resultId = GeoProbeResultIdSchema.parse((req.params as { id: string }).id);
      const data = await deps.probeService.getProbeEvidence(req.tenantContext!, resultId);
      await assertGeoResource(deps,req.tenantContext!,"term",data.keywordId);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.get('/geo/anchor-pages', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const data = scopedPages(req.tenantContext!,await deps.anchorService.listAnchorPages(req.tenantContext!));
    const pipe = deps.redis.pipeline();
    for (const page of data) pipe.hmget(RedisKeys.geoConversionTotals(req.tenantContext!.tenantId, page.id), 'WECOM_QR_OPEN', 'PHONE_CALL_CLICK');
    const counts = await pipe.exec();
    return ApiResult.ok({ data: data.map((page, i) => {
      const result = counts?.[i];
      if (result?.[0]) throw result[0];
      const row = result?.[1];
      const path = [page.tenantSlug, page.storeSlug].filter(Boolean).join('/');
      return { ...page, publicUrl: deps.publicBaseUrl ? new URL('/' + path, deps.publicBaseUrl).href : null,
        qrOpens: Array.isArray(row) ? Number(row[0]) : null,
        phoneClicks: Array.isArray(row) ? Number(row[1]) : null };
    }) },req.traceId);
  });

  app.post('/geo/anchor-pages/preview',{preHandler:[guards.requireMerchantAuth({permission:'lead.view'})]},async req=>{
    const body=UpsertGeoAnchorPageBodySchema.parse(req.body);
    const data=renderPublicAnchorHtml({...body,storeSlug:body.storeSlug??null,anchorPageId:'',leadApiUrl:'',snapshot:body.draftSnapshot,
      publicBaseUrl:deps.publicBaseUrl??'',robotsMeta:'noindex,nofollow',isTrialPreview:true});
    return ApiResult.ok({data},req.traceId);
  });
  app.post('/geo/anchor-pages', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const body = UpsertGeoAnchorPageBodySchema.parse(req.body);
    const data = await deps.anchorService.upsertAnchorPage(req.tenantContext!, {...body,storeId:activeStore(req.tenantContext!,body.storeId)});
    return ApiResult.ok({ data },req.traceId);
  });

  app.post(
    '/geo/anchor-pages/:id/publish',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const anchorPageId = GeoAnchorPageIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"page",anchorPageId);
      const data = await deps.anchorService.publishAnchorPage(req.tenantContext!, anchorPageId, GeoPublishVersionSchema.parse(req.body ?? {}).expectedSnapshotVersion);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.patch(
    '/geo/anchor-pages/:id/settings',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const anchorPageId = GeoAnchorPageIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"page",anchorPageId);
      const body = UpdateGeoAnchorSettingsBodySchema.parse(req.body);
      const data = await deps.anchorService.updateAnchorSettings(
        req.tenantContext!,
        anchorPageId,
        body.autoRefreshOnCompliancePass,
      );
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.get('/geo/syndicate', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const data = await scopedContent(deps,req.tenantContext!);
    return ApiResult.ok({ data },req.traceId);
  });

  app.post('/geo/syndicate/generate', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const body = GenerateGeoSyndicateBodySchema.parse(req.body);
    await assertGeoResource(deps,req.tenantContext!,"term",body.keywordId);
    const data = await deps.syndicateService.generateDraft(req.tenantContext!, body);
    return ApiResult.ok({ data },req.traceId);
  });

  app.post(
    '/geo/syndicate/:id/publish',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const contentId = GeoSyndicateContentIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"content",contentId);
      const body = PublishGeoSyndicateBodySchema.parse(req.body ?? {});
      const data = await deps.syndicateService.publishSyndicateContent(req.tenantContext!, contentId, body);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.post(
    '/geo/syndicate/:id/backlink',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const contentId = GeoSyndicateContentIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"content",contentId);
      const body = SubmitGeoBacklinkBodySchema.parse(req.body);
      const data = await deps.syndicateService.submitBacklink(req.tenantContext!, contentId, body.publishedUrl);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  // ── 933 扩展路由：行业方案目录、一稿多态批生成/精修/重绘/批派发/取消错峰/7渠道矩阵 ──

  app.get('/geo/industry-playbooks', { preHandler: [guards.requireMerchantAuth()] }, async (req) => {
    return ApiResult.ok({ data: listGeoIndustryPlaybookCatalog() }, req.traceId);
  });

  app.post(
    '/geo/syndicate/batch-generate',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const body = BatchGenerateGeoSyndicateBodySchema.parse(req.body ?? {});
      const keywordIds = (body.keywordIds ?? (body.keywordId ? [body.keywordId] : [])) as GeoKeywordId[];
      await assertGeoResources(deps, req.tenantContext!, 'term', keywordIds);
      const data = await deps.syndicateService.batchGenerateVariants(req.tenantContext!, {
        keywordIds,
        channels: body.channels,
        storeId: activeStore(req.tenantContext!, body.storeId ?? undefined),
        mediaFileIds: body.mediaFileIds,
        softAttributionCode: body.softAttributionCode,
        competitorCitationContext: body.competitorCitationContext,
        idempotencyKey: body.idempotencyKey,
      });
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.patch(
    '/geo/syndicate/:id',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const contentId = GeoSyndicateContentIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps, req.tenantContext!, 'content', contentId);
      const body = UpdateGeoSyndicateVariantBodySchema.parse(req.body ?? {});
      const data = await deps.syndicateService.updateVariant(req.tenantContext!, contentId, body);
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.post(
    '/geo/syndicate/:id/regenerate-infocards',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const contentId = GeoSyndicateContentIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps, req.tenantContext!, 'content', contentId);
      const data = await deps.syndicateService.regenerateInfoCards(req.tenantContext!, contentId);
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.post(
    '/geo/syndicate/batch-dispatch',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const body = BatchDispatchGeoSyndicateBodySchema.parse(req.body ?? {});
      // 混合批次在任何单项生效前统一拒绝。
      if (req.tenantContext!.role === 'store_operator' &&
        body.items.some(({ publishMode }) => publishMode === 'AUTO_PUBLISH' || publishMode === 'WECHAT_MASS_SEND')) {
        throw AppError.forbidden('门店运营仅可保存草稿，正式发布需由老板或店长审批');
      }
      await assertGeoResources(
        deps,
        req.tenantContext!,
        'content',
        body.items.map((item) => item.contentId),
      );
      const data = await deps.syndicateService.batchDispatch(req.tenantContext!, {
        items: body.items.map((item) => ({
          contentId: item.contentId,
          publishMode: item.publishMode,
          targetSlotId: item.targetSlotId as DesktopSlotId | undefined,
          scheduleAt: item.scheduleAt ? new Date(item.scheduleAt) : undefined,
          allowOfflineQueue: item.allowOfflineQueue,
          forceOverDailyLimit: item.forceOverDailyLimit,
        })),
        idempotencyKey: body.idempotencyKey,
      });
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.post(
    '/geo/syndicate/:id/cancel-schedule',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const contentId = GeoSyndicateContentIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps, req.tenantContext!, 'content', contentId);
      const data = await deps.syndicateService.cancelSchedule(req.tenantContext!, contentId);
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.get(
    '/geo/syndicate/channel-metrics',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const q = GeoSyndicateChannelMetricsQuerySchema.parse(req.query ?? {});
      const data = await deps.syndicateService.getChannelMetrics(req.tenantContext!, {
        storeId: activeStore(req.tenantContext!, q.storeId),
        windowDays: q.windowDays as 7 | 30 | 90,
      });
      return ApiResult.ok({ data }, req.traceId);
    },
  );

  app.get('/geo/poi-audits', { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] }, async (req) => {
    const q = (req.query ?? {}) as { storeId?: string };
    const data = await deps.syndicateService.listPoiAudits(req.tenantContext!, activeStore(req.tenantContext!,q.storeId as StoreId | undefined));
    return ApiResult.ok({ data },req.traceId);
  });

  app.post('/geo/poi-audits/run', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const body = RunGeoPoiAuditBodySchema.parse(req.body ?? {});
    const requestedStoreId = activeStore(req.tenantContext!, body.storeId);
    const profile = deps.profileReader
      ? await deps.profileReader.readStoreProfile(req.tenantContext!.tenantId, requestedStoreId ?? null)
      : null;
    const storeId = requestedStoreId ?? profile?.storeId;
    if (!storeId || !profile?.storeName) {
      throw new AppError({ code: 'VALIDATION_FAILED', httpStatus: 400, message: '请先完善门店资料' });
    }
    // 923 升级：优先委托至真实官方地图底座（TRIAL 2 次免费首探与正式版月度配额统一由 map_quota_ledgers 管控）
    if (deps.mapPoiRadarService) {
      const radarRes = await deps.mapPoiRadarService.runStorePoiAuditAndRadar(req.tenantContext!, {
        storeId,
        storeName: profile.storeName,
        address: profile.address,
        triggerSource: 'GEO_PANEL',
      });
      if (radarRes.kind === 'NEEDS_STORE_ADDRESS') {
        throw new AppError({ code: 'VALIDATION_FAILED', httpStatus: 400, message: radarRes.message });
      }
      return ApiResult.ok({ data: radarRes.audits, snapshot: radarRes.snapshot }, req.traceId);
    }
    const data = await deps.syndicateService.runPoiAudits(req.tenantContext!, {
      storeId,
      storeName: profile?.storeName ?? '品牌主门店',
      address: profile?.address,
      platforms: body.platforms,
    });
    return ApiResult.ok({ data }, req.traceId);
  });

  app.post(
    '/geo/poi-audits/:id/resolve',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const auditId = GeoPoiAuditIdSchema.parse((req.params as { id: string }).id);
      await assertGeoResource(deps,req.tenantContext!,"audit",auditId);
      const data = await deps.syndicateService.resolvePoiAudit(req.tenantContext!, auditId);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.post(
    '/geo/downgrade/retain-store',
    { preHandler: [guards.requireMerchantAuth({ permission: 'store.manage' })] },
    async (req) => {
      if (req.tenantContext!.role !== 'tenant_owner') {
        throw new AppError({ code: 'AUTH_FORBIDDEN', httpStatus: 403, message: '仅企业主理人可指定降级保留门店' });
      }
      const body = RetainGeoDowngradeStoreBodySchema.parse(req.body);
      const data = await deps.anchorService.retainStoreOnDowngrade(req.tenantContext!, body.storeId);
      return ApiResult.ok({ data },req.traceId);
    },
  );

  app.get('/geo/publication-code/:id',{preHandler:[guards.requireMerchantAuth({permission:'content.publish'})]},async(req,reply)=>{
    const id=(req.params as {id:string}).id,ctx=req.tenantContext!;
    await assertGeoResource(deps,ctx,'execution',id);
    reply.header('Cache-Control','private, no-store');
    return ApiResult.ok({data:await deps.getPublicationCode?.(ctx.tenantId,id)??null},req.traceId);
  });
  /** A2UI DIRECT_API: desktop.refresh_verify_media（15s Redis 节流防刷） */
  app.post(
    '/desktop/executions/:id/refresh-verify-media',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const executionId = (req.params as { id: string }).id;
      await assertGeoResource(deps,req.tenantContext!,"execution",executionId);
      const throttleKey = RedisKeys.desktopRefreshVerifyThrottle(req.tenantContext!.tenantId, executionId);
      const ok = await deps.redis.set(throttleKey, '1', 'EX', 15, 'NX');
      if (!ok) {
        throw new AppError({
          code: 'GEO_RATE_LIMITED',
          httpStatus: 429,
          message: '二维码刷新过于频繁，请 15 秒后再试',
        });
      }
      if (deps.sendRefreshVerifyMedia) {
        await deps.sendRefreshVerifyMedia(req.tenantContext!.tenantId, executionId);
      }
      return ApiResult.ok({data:{requested:true}},req.traceId);
    },
  );
}
