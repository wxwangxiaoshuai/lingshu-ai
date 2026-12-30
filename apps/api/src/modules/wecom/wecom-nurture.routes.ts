import type { FastifyInstance } from 'fastify';
import { getWecomPlanEntitlements } from '@lingshu/billing';
import {
  findAssetPreviewsByIds,
  storeRepository,
  wecomConnectionRepository,
  wecomNurtureRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  ApiResult,
  AppError,
  ApplyScrmFeedbackBodySchema,
  assertWecomTenantConfigPermission,
  DraftScrmMomentsBodySchema,
  DraftScrmWakeupBodySchema,
  ListScrmFeedbackInsightsQuerySchema,
  StoreIdSchema,
  TriggerScrmContactSyncBodySchema,
  UpdateScrmMomentsBodySchema,
  UpdateScrmNurtureAutomationBodySchema,
  UpdateScrmWakeupBodySchema,
  WecomCampaignStatusSchema,
  WecomFeedbackInsightIdSchema,
  WecomMomentsTaskIdSchema,
  WecomNurtureApproveBodySchema,
  WecomWakeupCampaignIdSchema,
  type PlanCode,
  type StorageProviderCode,
  type TenantContext,
  type WecomAssetPreviewDto,
} from '@lingshu/shared';
import type {
  createWecomContactSyncService,
  createWecomFeedbackService,
  createWecomMomentsService,
  createWecomWakeupService,
} from '@lingshu/core-domains/wecom';
import { formatYearMonthInShanghai } from '@lingshu/core-domains/wecom';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface WecomNurtureRoutesDeps {
  readonly db: LingShuDb;
  readonly guards: AuthGuards;
  readonly contactSyncService: ReturnType<typeof createWecomContactSyncService>;
  readonly wakeupService: ReturnType<typeof createWecomWakeupService>;
  readonly momentsService: ReturnType<typeof createWecomMomentsService>;
  readonly feedbackService: ReturnType<typeof createWecomFeedbackService>;
  readonly getTenantPlanCode: (ctx: TenantContext) => Promise<PlanCode>;
  readonly signShortStorageUrl?: (input: {
    readonly providerCode?: StorageProviderCode;
    readonly storageKey: string;
    readonly expiresInSeconds: number;
  }) => Promise<string>;
  readonly syncNurtureRoutines?: (
    ctx: TenantContext,
    input: {
      readonly autoWakeupEnabled?: boolean;
      readonly autoMomentsEnabled?: boolean;
      readonly scope: 'TENANT' | 'STORE';
      readonly storeId: import('@lingshu/shared').StoreId | null;
    },
  ) => Promise<void>;
}

/** 商家端「私域养熟与复盘」REST API（挂在 /api/v1/merchant 下，前缀 /scrm/*） */
export function registerWecomNurtureRoutes(app: FastifyInstance, deps: WecomNurtureRoutesDeps): void {
  const { guards } = deps;

  /** 批量解析实拍素材缩略图签名 URL（单次查库 + 显式 tenantId 过滤，零 N+1） */
  async function resolveAssetPreviewsMap(
    ctx: TenantContext,
    assetIds: readonly string[],
  ): Promise<Record<string, WecomAssetPreviewDto>> {
    const uniqueIds = [...new Set(assetIds.filter(Boolean))];
    if (uniqueIds.length === 0) return {};
    const storeScope = ctx.role !== 'tenant_owner' ? ctx.storeId ?? null : null;
    const rows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      findAssetPreviewsByIds(tx, ctx.tenantId, uniqueIds, storeScope),
    );
    const entries = await Promise.all(
      rows.map(async (r) => {
        let thumbUrl: string | null = null;
        if (deps.signShortStorageUrl) {
          try {
            thumbUrl = await deps.signShortStorageUrl({
              providerCode: r.providerCode,
              storageKey: r.storageKey,
              expiresInSeconds: 900,
            });
          } catch {
            thumbUrl = null;
          }
        }
        return [r.assetId, { assetId: r.assetId, title: r.title, thumbUrl }] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  app.post(
    '/scrm/contacts/sync',
    { preHandler: [guards.requireMerchantAuth({ permission: 'connector.manage' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = TriggerScrmContactSyncBodySchema.parse(req.body ?? {});
      const run = await deps.contactSyncService.triggerSync(ctx, {
        triggerSource: 'MANUAL',
        filterTagIds: body.filterTagIds,
      });
      return ApiResult.ok(run, ctx.traceId);
    },
  );

  app.get(
    '/scrm/contacts/sync/latest',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const run = await deps.contactSyncService.getLatestSyncRun(ctx);
      return ApiResult.ok(run, ctx.traceId);
    },
  );

  app.get(
    '/scrm/nurture/overview',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const planCode = await deps.getTenantPlanCode(ctx);
      const ent = getWecomPlanEntitlements(planCode);
      if (!ent.allowRealBinding) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '体验版暂不支持真实养熟与复盘，请升级套餐后开启。',
          action: 'UPGRADE_PLAN',
        });
      }
      const monthKey = formatYearMonthInShanghai(new Date());
      const [scan, dbStats] = await Promise.all([
        deps.wakeupService.scanSilentOpportunities(ctx, { storeId: ctx.role === 'tenant_owner' ? undefined : ctx.storeId }),
        withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
          const [conn, wakeupUsed, momentsUsed, activeStores] = await Promise.all([
            wecomConnectionRepository.findBoundByTenant(tx, ctx.tenantId),
            wecomNurtureRepository.countMonthlyWakeupQuotaUsed(tx, ctx.tenantId, monthKey),
            wecomNurtureRepository.countMonthlyMomentsQuotaUsed(tx, ctx.tenantId, monthKey),
            storeRepository.listActiveByTenant(tx, ctx.tenantId),
          ]);
          return { conn, wakeupUsed, momentsUsed, activeStoreCount: activeStores.length };
        }),
      ]);
      return ApiResult.ok(
        {
          planCode,
          entitlements: ent,
          activeStoreCount: dbStats.activeStoreCount,
          silentEligibleCount: scan.eligible.length,
          silentSkippedCount: scan.totalSkipped,
          wakeupQuota: { used: dbStats.wakeupUsed, limit: ent.monthlyWakeupCampaignLimit },
          momentsQuota: { used: dbStats.momentsUsed, limit: ent.monthlyMomentsTaskLimit },
          autoWakeupEnabled: dbStats.conn?.autoWakeupEnabled ?? false,
          autoMomentsEnabled: dbStats.conn?.autoMomentsEnabled ?? false,
          lastContactSyncAt: dbStats.conn?.lastContactSyncAt?.toISOString() ?? null,
        },
        ctx.traceId,
      );
    },
  );

  app.get(
    '/scrm/wakeup/campaigns',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const requestedStoreId = q.storeId ? StoreIdSchema.parse(q.storeId) : undefined;
      if (ctx.role !== 'tenant_owner' && ctx.storeId && requestedStoreId && requestedStoreId !== ctx.storeId) {
        throw AppError.forbidden('无权查看其他门店的沉默唤醒方案');
      }
      const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : requestedStoreId;
      const items = await deps.wakeupService.listCampaigns(ctx, {
        storeId: effectiveStoreId,
        status: q.status ? WecomCampaignStatusSchema.parse(q.status) : undefined,
      });
      return ApiResult.ok({ items }, ctx.traceId);
    },
  );

  app.post(
    '/scrm/wakeup/campaigns/draft',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = DraftScrmWakeupBodySchema.parse(req.body ?? {});
      if (ctx.role !== 'tenant_owner' && ctx.storeId && body.storeId && body.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权为其他门店起草沉默唤醒方案');
      }
      const campaign = await deps.wakeupService.draftCampaign(ctx, {
        ...body,
        storeId: ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : body.storeId,
      });
      return ApiResult.ok(campaign, ctx.traceId);
    },
  );

  app.get(
    '/scrm/wakeup/campaigns/:id',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomWakeupCampaignIdSchema.parse((req.params as { id: string }).id);
      const detail = await deps.wakeupService.getCampaignDetail(ctx, id);
      const assetIds = detail.campaign.groupsJson.flatMap((g) => g.assetIds ?? []);
      const assetPreviews = await resolveAssetPreviewsMap(ctx, assetIds);
      return ApiResult.ok({ ...detail, assetPreviews }, ctx.traceId);
    },
  );

  app.patch(
    '/scrm/wakeup/campaigns/:id',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomWakeupCampaignIdSchema.parse((req.params as { id: string }).id);
      const body = UpdateScrmWakeupBodySchema.parse(req.body ?? {});
      const updated = await deps.wakeupService.updateCampaignDraft(ctx, id, body);
      return ApiResult.ok(updated, ctx.traceId);
    },
  );

  app.post(
    '/scrm/wakeup/campaigns/:id/approve',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomWakeupCampaignIdSchema.parse((req.params as { id: string }).id);
      const body = WecomNurtureApproveBodySchema.parse(req.body ?? {});
      const result = await deps.wakeupService.decideCampaign(ctx, id, body);
      return ApiResult.ok(result, ctx.traceId);
    },
  );

  app.post(
    '/scrm/wakeup/campaigns/:id/nudge',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomWakeupCampaignIdSchema.parse((req.params as { id: string }).id);
      const result = await deps.wakeupService.nudgeUnconfirmedStaff(ctx, id);
      return ApiResult.ok(result, ctx.traceId);
    },
  );

  app.get(
    '/scrm/moments/tasks',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const q = (req.query ?? {}) as Record<string, string | undefined>;
      const requestedStoreId = q.storeId ? StoreIdSchema.parse(q.storeId) : undefined;
      if (ctx.role !== 'tenant_owner' && ctx.storeId && requestedStoreId && requestedStoreId !== ctx.storeId) {
        throw AppError.forbidden('无权查看其他门店的朋友圈任务');
      }
      const effectiveStoreId = ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : requestedStoreId;
      const items = await deps.momentsService.listTasks(ctx, {
        storeId: effectiveStoreId,
        status: q.status ? WecomCampaignStatusSchema.parse(q.status) : undefined,
      });
      const assetIds = items.flatMap((m) => m.assetIdsJson ?? []);
      const assetPreviews = await resolveAssetPreviewsMap(ctx, assetIds);
      return ApiResult.ok({ items, assetPreviews }, ctx.traceId);
    },
  );

  app.post(
    '/scrm/moments/tasks/draft',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = DraftScrmMomentsBodySchema.parse(req.body ?? {});
      if (ctx.role !== 'tenant_owner' && ctx.storeId && body.storeId && body.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权为其他门店起草朋友圈任务');
      }
      const items = await deps.momentsService.draftMoments(ctx, {
        ...body,
        storeId: ctx.role !== 'tenant_owner' && ctx.storeId ? ctx.storeId : body.storeId,
      });
      return ApiResult.ok({ items }, ctx.traceId);
    },
  );

  app.patch(
    '/scrm/moments/tasks/:id',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomMomentsTaskIdSchema.parse((req.params as { id: string }).id);
      const body = UpdateScrmMomentsBodySchema.parse(req.body ?? {});
      const updated = await deps.momentsService.updateMomentsTask(ctx, id, body);
      return ApiResult.ok(updated, ctx.traceId);
    },
  );

  app.post(
    '/scrm/moments/tasks/:id/approve',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomMomentsTaskIdSchema.parse((req.params as { id: string }).id);
      const body = WecomNurtureApproveBodySchema.parse(req.body ?? {});
      const result = await deps.momentsService.decideMomentsTask(ctx, id, body);
      return ApiResult.ok(result, ctx.traceId);
    },
  );

  app.post(
    '/scrm/moments/tasks/:id/nudge',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomMomentsTaskIdSchema.parse((req.params as { id: string }).id);
      const result = await deps.momentsService.nudgeUnpublishedStaff(ctx, id);
      return ApiResult.ok(result, ctx.traceId);
    },
  );

  /** P1-02 / P1-4D / P2-4A：复用 assertWecomTenantConfigPermission({ role, activeStoreCount })，单店 store_manager 以 scope:'STORE' 建 946 Routine */
  app.put(
    '/scrm/nurture/automation',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = UpdateScrmNurtureAutomationBodySchema.parse(req.body ?? {});
      const planCode = await deps.getTenantPlanCode(ctx);
      const ent = getWecomPlanEntitlements(planCode);
      if ((body.autoWakeupEnabled && !ent.allowAutoWakeupRoutine) || (body.autoMomentsEnabled && !ent.allowAutoMomentsSchedule)) {
        throw AppError.of({
          code: 'WECOM_PLAN_REQUIRED',
          httpStatus: 403,
          message: '自动沉默巡检与朋友圈周排期需全能增长小队及以上套餐。',
          action: 'UPGRADE_PLAN',
        });
      }
      const { activeStores } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const stores = await storeRepository.listActiveByTenant(tx, ctx.tenantId);
        assertWecomTenantConfigPermission({ role: ctx.role, activeStoreCount: stores.length });
        const conn = await wecomConnectionRepository.findActiveByTenant(tx, ctx.tenantId);
        if (!conn) {
          throw AppError.of({ code: 'WECOM_CONNECTION_INACTIVE', httpStatus: 409, message: '请先绑定企业微信连接' });
        }
        await wecomConnectionRepository.updateConnectionFields(tx, ctx.tenantId, conn.id, {
          ...(body.autoWakeupEnabled !== undefined ? { autoWakeupEnabled: body.autoWakeupEnabled } : {}),
          ...(body.autoMomentsEnabled !== undefined ? { autoMomentsEnabled: body.autoMomentsEnabled } : {}),
        } as never);
        return { activeStores: stores };
      });
      const isSingleStoreManager = ctx.role === 'store_manager' && activeStores.length === 1;
      await deps.syncNurtureRoutines?.(ctx, {
        autoWakeupEnabled: body.autoWakeupEnabled,
        autoMomentsEnabled: body.autoMomentsEnabled,
        scope: isSingleStoreManager ? 'STORE' : 'TENANT',
        storeId: isSingleStoreManager ? ((ctx.storeId ?? activeStores[0]?.id ?? null) as import('@lingshu/shared').StoreId | null) : null,
      });
      return ApiResult.ok({ ok: true }, ctx.traceId);
    },
  );

  app.get(
    '/scrm/feedback/insights',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const q = ListScrmFeedbackInsightsQuerySchema.parse(req.query ?? {});
      const data = await deps.feedbackService.listInsights(ctx, {
        windowDays: q.windowDays as 7 | 30,
        status: q.status,
        kind: q.kind,
      });
      return ApiResult.ok(data, ctx.traceId);
    },
  );

  app.get(
    '/scrm/feedback/insights/:id',
    { preHandler: [guards.requireMerchantAuth({ permission: 'lead.view' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomFeedbackInsightIdSchema.parse((req.params as { id: string }).id);
      const item = await deps.feedbackService.getInsightById(ctx, id);
      return ApiResult.ok(item, ctx.traceId);
    },
  );

  app.post(
    '/scrm/feedback/insights/refresh',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const items = await deps.feedbackService.refreshInsights(ctx);
      return ApiResult.ok({ items }, ctx.traceId);
    },
  );

  app.post(
    '/scrm/feedback/insights/:id/apply',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomFeedbackInsightIdSchema.parse((req.params as { id: string }).id);
      const body = ApplyScrmFeedbackBodySchema.parse(req.body ?? {});
      const result = await deps.feedbackService.applyInsightFeedback(ctx, id, body);
      return ApiResult.ok(result, ctx.traceId);
    },
  );

  app.post(
    '/scrm/feedback/insights/:id/ignore',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const id = WecomFeedbackInsightIdSchema.parse((req.params as { id: string }).id);
      const updated = await deps.feedbackService.ignoreInsight(ctx, id);
      return ApiResult.ok(updated, ctx.traceId);
    },
  );
}
