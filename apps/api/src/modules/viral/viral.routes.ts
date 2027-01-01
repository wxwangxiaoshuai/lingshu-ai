import type { FastifyInstance } from 'fastify';
import {
  ApiResult,
  AppError,
  DecideViralApprovalBodySchema,
  DesktopPreSubmitCheckBodySchema,
  FeedViralTaskBodySchema,
  GenerateViralDraftsBodySchema,
  IdFactory,
  PublishViralTaskBodySchema,
  PutViralMonitorsBodySchema,
  ReconcileViralPublishBodySchema,
  RedisKeys,
  RenderViralDraftBodySchema,
  StoreIdSchema,
  UpdateViralDraftBodySchema,
  ViralApprovalIdSchema,
  ViralDraftIdSchema,
  ViralPublishItemIdSchema,
  ViralRadarItemIdSchema,
  ViralRenderJobIdSchema,
  ViralTaskIdSchema,
  assertPermission,
  type JobQueuePort,
  type StoreId,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import { viralRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { RedisHandle } from '@lingshu/redis';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { DesktopService } from '../desktop/desktop.service.js';
import type { ViralModule } from './viral.module.js';
import { enqueueViralRenderJob, shouldEnqueueRenderJob } from './viral-render-enqueue.js';
import { toViralTaskListItems } from './viral-task-list.helpers.js';

const resolveRouteScopedStoreId = (ctx: TenantContext, rawStore?: string): StoreId | null => {
  const parsed = rawStore ? StoreIdSchema.parse(rawStore) : null;
  if (ctx.role === 'tenant_owner') return parsed;
  if (!ctx.storeId) {
    throw AppError.forbidden('当前账号缺少归属门店，禁止读取或操作跨门店数据');
  }
  if (parsed && parsed !== ctx.storeId) {
    throw AppError.forbidden('无权跨门店访问或操作其他门店资源');
  }
  return ctx.storeId;
};

export interface MerchantViralRoutesDeps {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly guards: AuthGuards;
  readonly viral: ViralModule;
  readonly queuePort?: JobQueuePort;
  readonly getSpendablePoints?: (ctx: TenantContext) => Promise<number>;
  readonly reserveRenderHold?: (
    ctx: TenantContext,
    input: { readonly estimatedPoints: number; readonly quantity?: number; readonly idempotencyKey: string },
  ) => Promise<{ readonly holdId: string | null }>;
  readonly triggerRadarSweep?: (ctx: TenantContext, storeId: StoreId | null) => Promise<void>;
  readonly triggerMetricsCollect?: (
    ctx: TenantContext,
    item: { readonly id: string; readonly storeId: string; readonly accountSlotId: string; readonly platform: string },
  ) => Promise<void>;
}

/** 商家端追爆内容工厂 REST API（前缀 /api/v1/merchant/viral/*，全写路由强制 isWriteAction: true + 跨店/权限守卫） */
export function registerMerchantViralRoutes(app: FastifyInstance, deps: MerchantViralRoutesDeps): void {
  const { guards, viral } = deps;

  app.get('/viral/monitors', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const rawStore = (req.query as Record<string, string | undefined>)?.storeId;
    const storeId = rawStore ? StoreIdSchema.parse(rawStore) : undefined;
    const data = await viral.radarService.listMonitors(req.tenantContext!, storeId);
    return ApiResult.ok(data, req.traceId);
  });

  app.put(
    '/viral/monitors',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const body = PutViralMonitorsBodySchema.parse(req.body);
      const data = await viral.radarService.saveMonitors(req.tenantContext!, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get('/viral/radar', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const q = (req.query as Record<string, string | undefined>) ?? {};
    const storeId = q.storeId ? StoreIdSchema.parse(q.storeId) : undefined;
    const items = await viral.radarService.listRadarItems(req.tenantContext!, {
      storeId,
      includeIgnored: q.includeIgnored === 'true',
    });
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post(
    '/viral/radar/refresh',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      assertPermission(ctx, 'desktop.operate');
      const rawStore = (req.body as { storeId?: string } | undefined)?.storeId;
      const storeId = resolveRouteScopedStoreId(ctx, rawStore);
      const cdKey = RedisKeys.viralRadarManualRefreshCooldown(ctx.tenantId, storeId ?? 'all');
      const ttl = await deps.redis.ttl(cdKey);
      if (ttl > 0) {
        throw AppError.of({
          code: 'VIRAL_RATE_LIMITED',
          httpStatus: 429,
          message: `雷达刷新冷却中，请 ${Math.ceil(ttl / 60)} 分钟后再试`,
        });
      }
      await deps.redis.set(cdKey, '1', 'EX', 1800);
      if (deps.triggerRadarSweep) {
        await deps.triggerRadarSweep(ctx, storeId ?? null);
      }
      return ApiResult.ok({ triggered: true, cooldownSeconds: 1800 }, req.traceId);
    },
  );

  app.post(
    '/viral/radar/:id/ignore',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const radarId = ViralRadarItemIdSchema.parse((req.params as { id: string }).id);
      const data = await viral.radarService.setRadarItemStatus(req.tenantContext!, radarId, 'IGNORED');
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/radar/:id/restore',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const radarId = ViralRadarItemIdSchema.parse((req.params as { id: string }).id);
      const data = await viral.radarService.setRadarItemStatus(req.tenantContext!, radarId, 'NEW');
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/tasks/feed',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const body = FeedViralTaskBodySchema.parse(req.body);
      const data = await viral.draftService.feedAndDeconstruct(req.tenantContext!, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/tasks/:id/deconstruct/retry',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const taskId = ViralTaskIdSchema.parse((req.params as { id: string }).id);
      const rawIdem = req.headers['idempotency-key'];
      const idempotencyKey = typeof rawIdem === 'string' && rawIdem.trim() ? rawIdem.trim() : undefined;
      const task = await viral.draftService.retryDeconstructTask(req.tenantContext!, taskId, { idempotencyKey });
      return ApiResult.ok(task, req.traceId);
    },
  );

  app.get('/viral/tasks', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const rawStore = (req.query as Record<string, string | undefined>)?.storeId;
    const storeId = resolveRouteScopedStoreId(ctx, rawStore);
    const items = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const tasks = await viralRepository.listTasks(tx, ctx.tenantId, storeId);
      const taskIds = tasks.map((task) => task.id as never);
      const [drafts, publishItems] = await Promise.all([
        viralRepository.listDraftsByTaskIds(tx, ctx.tenantId, taskIds),
        viralRepository.listPublishItemsByTaskIds(tx, ctx.tenantId, taskIds),
      ]);
      return toViralTaskListItems(tasks, drafts, publishItems);
    });
    return ApiResult.ok({ items }, req.traceId);
  });

  app.get('/viral/tasks/:id', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const taskId = ViralTaskIdSchema.parse((req.params as { id: string }).id);
    const data = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const task = await viralRepository.findTaskById(tx, ctx.tenantId, taskId);
      if (!task) throw AppError.notFound('追爆任务不存在');
      if (ctx.role !== 'tenant_owner' && task.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权查看其他门店追爆任务');
      }
      const [drafts, publishItems] = await Promise.all([
        viralRepository.listDraftsByTask(tx, ctx.tenantId, taskId),
        viralRepository.listPublishItemsByTask(tx, ctx.tenantId, taskId),
      ]);
      const rawRenderJobs = await viralRepository.listLatestRenderJobsByDraftIds(
        tx,
        ctx.tenantId,
        drafts.map((d) => d.id as never),
      );
      const renderJobs = rawRenderJobs.map((job) => ({
        id: job.id,
        draftId: job.draftId,
        draftVersion: job.draftVersion,
        status: job.status,
        errorMessage: job.errorMessage ?? null,
        createdAt: job.createdAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        finishedAt: job.finishedAt?.toISOString() ?? null,
      }));
      return { task, drafts, publishItems, renderJobs };
    });
    return ApiResult.ok(data, req.traceId);
  });

  app.post(
    '/viral/tasks/:id/generate',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const taskId = ViralTaskIdSchema.parse((req.params as { id: string }).id);
      const body = GenerateViralDraftsBodySchema.parse(req.body);
      const data = await viral.draftService.generateDrafts(req.tenantContext!, taskId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.put(
    '/viral/drafts/:draftId',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const draftId = ViralDraftIdSchema.parse((req.params as { draftId: string }).draftId);
      const body = UpdateViralDraftBodySchema.parse(req.body);
      const data = await viral.draftService.updateDraft(req.tenantContext!, draftId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  /** P0-3 / R2-P1-3 / R2-P1-4：真实成片渲染入口（下沉至 Service 校验撤权、余额与 (tenant_id, idempotency_key) 幂等复用 renderJobId） */
  app.post(
    '/viral/drafts/:draftId/render',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const draftId = ViralDraftIdSchema.parse((req.params as { draftId: string }).draftId);
      const body = RenderViralDraftBodySchema.parse(req.body);
      const { job: jobRow, draft, created } = await viral.draftService.prepareRenderJob(
        ctx,
        draftId,
        body,
        deps.reserveRenderHold,
      );

      // P2-2：QUEUED 状态的幂等重放同样补入队（稳定 deliveryId，队列层去重）
      if (deps.queuePort && shouldEnqueueRenderJob(created, jobRow.status)) {
        await enqueueViralRenderJob(deps.queuePort, ctx, req.traceId, {
          jobId: jobRow.id,
          storeId: jobRow.storeId,
          draftId: jobRow.draftId,
          draftVersion: jobRow.draftVersion,
        });
      }

      return ApiResult.ok(
        {
          queued: true,
          renderJobId: jobRow.id,
          draftId,
          expectedVersion: body.expectedVersion,
          holdId: jobRow.holdId,
        },
        req.traceId,
      );
    },
  );

  app.post(
    '/viral/render-jobs/:jobId/cancel',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const jobId = ViralRenderJobIdSchema.parse((req.params as { jobId: string }).jobId);
      const updated = await viral.draftService.cancelRenderJob(req.tenantContext!, jobId);
      return ApiResult.ok(updated, req.traceId);
    },
  );

  app.post(
    '/viral/tasks/:id/publish',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const taskId = ViralTaskIdSchema.parse((req.params as { id: string }).id);
      const body = PublishViralTaskBodySchema.parse(req.body);
      const data = await viral.publishService.submitOrPublish(req.tenantContext!, taskId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/approvals/:approvalId/decide',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const approvalId = ViralApprovalIdSchema.parse((req.params as { approvalId: string }).approvalId);
      const body = DecideViralApprovalBodySchema.parse(req.body);
      const data = await viral.publishService.decideApproval(req.tenantContext!, {
        approvalId,
        decision: body.decision,
        note: body.note,
      });
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/publish-items/:itemId/reconcile',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const body = ReconcileViralPublishBodySchema.parse(req.body);
      const data = await viral.publishService.reconcilePublishItem(req.tenantContext!, itemId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/publish-items/:itemId/retry',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      assertPermission(ctx, 'desktop.operate');
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const found = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('发布明细不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权重试其他门店发布任务');
        }
        if (item.status !== 'FAILED' || !item.failureConfirmedUnsubmitted) {
          throw AppError.conflict('仅明确确认未发出的失败任务允许一键重试，待核实任务请先人工核实防重发');
        }
        const draft = await viralRepository.findDraftById(tx, ctx.tenantId, item.draftId as never);
        if (!draft) throw AppError.notFound('关联草稿不存在');
        return { item, draft };
      });
      const reqIdemKey = (req.body as { idempotencyKey?: string } | undefined)?.idempotencyKey?.trim();
      const retryIdemKey = reqIdemKey || `retry_${itemId}_${found.item.updatedAt.getTime()}`;
      const res = await viral.publishService.submitOrPublish(ctx, found.item.taskId as never, {
        targets: [
          {
            draftId: found.draft.id as never,
            expectedVersion: found.draft.version,
            contentSnapshotHash: found.draft.contentSnapshotHash,
            accountSlotId: found.item.accountSlotId as never,
          },
        ],
        idempotencyKey: retryIdemKey,
      });
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/viral/publish-items/:itemId/resume',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const updated = await viral.publishService.resumeNeedHumanItem(req.tenantContext!, itemId);
      return ApiResult.ok(updated, req.traceId);
    },
  );

  app.post(
    '/viral/publish-items/:itemId/cancel',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const data = await viral.publishService.cancelScheduledItem(req.tenantContext!, itemId);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post(
    '/viral/publish-items/:itemId/archive-hide',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const data = await viral.publishService.archiveHideItem(req.tenantContext!, itemId);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get('/viral/genes', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const ctx = req.tenantContext!;
    const rawStore = (req.query as Record<string, string | undefined>)?.storeId;
    const storeId = resolveRouteScopedStoreId(ctx, rawStore);
    const items = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      viralRepository.listGenes(tx, ctx.tenantId, storeId),
    );
    return ApiResult.ok({ items }, req.traceId);
  });

  app.post(
    '/viral/genes/from-task/:taskId',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate', isWriteAction: true })] },
    async (req) => {
      const taskId = ViralTaskIdSchema.parse((req.params as { taskId: string }).taskId);
      const body = (req.body as { name?: string; scope?: 'BRAND_SHARED' | 'STORE_ONLY' } | undefined) ?? {};
      const data = await viral.roiService.promoteTaskToGene(req.tenantContext!, taskId, body);
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.get('/viral/roi/summary', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const rawStore = (req.query as Record<string, string | undefined>)?.storeId;
    const storeId = rawStore ? StoreIdSchema.parse(rawStore) : undefined;
    const data = await viral.roiService.getRoiOverview(req.tenantContext!, storeId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/viral/roi/works', { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] }, async (req) => {
    const rawStore = (req.query as Record<string, string | undefined>)?.storeId;
    const storeId = rawStore ? StoreIdSchema.parse(rawStore) : undefined;
    const data = await viral.roiService.getRoiOverview(req.tenantContext!, storeId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get(
    '/viral/roi/works/:itemId/trend',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.generate' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const snapshots = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const item = await viralRepository.findPublishItemById(tx, ctx.tenantId, itemId);
        if (!item) throw AppError.notFound('作品不存在');
        if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
          throw AppError.forbidden('无权查看其他门店作品趋势');
        }
        return viralRepository.listMetricsSnapshots(tx, ctx.tenantId, itemId);
      });
      return ApiResult.ok({ items: snapshots }, req.traceId);
    },
  );

  app.post(
    '/viral/roi/works/:itemId/refresh',
    { preHandler: [guards.requireMerchantAuth({ permission: 'content.publish', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      assertPermission(ctx, 'desktop.operate');
      const itemId = ViralPublishItemIdSchema.parse((req.params as { itemId: string }).itemId);
      const item = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        viralRepository.findPublishItemById(tx, ctx.tenantId, itemId),
      );
      if (!item) throw AppError.notFound('作品不存在');
      if (ctx.role !== 'tenant_owner' && item.storeId !== ctx.storeId) {
        throw AppError.forbidden('无权刷新其他门店作品互动数据');
      }
      const cdKey = RedisKeys.viralMetricsManualCooldown(ctx.tenantId, item.accountSlotId, item.id);
      const ttl = await deps.redis.ttl(cdKey);
      if (ttl > 0) {
        throw AppError.of({
          code: 'VIRAL_RATE_LIMITED',
          httpStatus: 429,
          message: `互动数据手动刷新冷却中，请 ${Math.ceil(ttl / 60)} 分钟后再试`,
        });
      }
      await deps.redis.set(cdKey, '1', 'EX', 7200);
      if (deps.triggerMetricsCollect) {
        await deps.triggerMetricsCollect(ctx, {
          id: item.id,
          storeId: item.storeId,
          accountSlotId: item.accountSlotId,
          platform: item.platform,
        });
      }
      return ApiResult.ok({ queued: true, cooldownSeconds: 7200 }, req.traceId);
    },
  );
}

/**
 * P0-5：桌面执行端专用设备凭证鉴权路由（挂载于 /api/v1/public，严禁使用商家 Session 守卫）
 */
export function registerPublicDesktopViralRoutes(
  app: FastifyInstance,
  deps: {
    readonly desktopService: DesktopService;
    readonly viral: ViralModule;
  },
): void {
  app.post('/api/v1/public/desktop/viral/pre-submit-check', async (req) => {
    const authed = await deps.desktopService.authenticateDeviceHeader(req.headers.authorization);
    const body = DesktopPreSubmitCheckBodySchema.parse(req.body);
    const data = await deps.viral.publishService.preSubmitCheck(authed.tenantId as TenantId, body);
    return ApiResult.ok(data, req.traceId);
  });
}
