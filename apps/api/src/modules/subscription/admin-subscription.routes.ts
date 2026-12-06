import {
  AdminManualActivateBodySchema,
  AdminManualExtendBodySchema,
  AdminRunSubscriptionJobBodySchema,
  AdminSubscriptionRefundCreateBodySchema,
  AdminSubscriptionRefundPreviewBodySchema,
  ApiResult,
  AppError,
  TenantIdSchema,
} from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { ApiEnv } from '../../config/env.js';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionLifecycleJobs } from './subscription-lifecycle.jobs.js';
import type { SubscriptionManualService } from './subscription-manual.service.js';
import type { SubscriptionRefundService } from './subscription-refund.service.js';

function parseOrThrow<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, input: unknown): T {
  const res = schema.safeParse(input);
  if (res.success) return res.data;
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of res.error.issues) {
    const key = issue.path.join('.') || 'body';
    fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
  }
  throw AppError.validation(fieldErrors);
}

/**
 * 平台管理端订阅运维、退款策略、线下开通/延期与守护任务触发路由（挂载在 /api/v1/admin 前缀下）
 */
export function registerAdminSubscriptionRoutes(
  app: FastifyInstance,
  deps: {
    readonly entitlementSync: EntitlementSyncService;
    readonly refundService: SubscriptionRefundService;
    readonly manualService: SubscriptionManualService;
    readonly lifecycleJobs: SubscriptionLifecycleJobs;
    readonly guards: AuthGuards;
    readonly env: ApiEnv;
  },
): void {
  const tenantManage = deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' });
  const orderManage = deps.guards.requireAdminAuth({ permission: 'admin.orders.manage' });
  const billingAdjust = deps.guards.requireAdminAuth({ permission: 'admin.billing.adjust' });

  app.get('/subscriptions/:tenantId', { preHandler: [tenantManage] }, async (req) => {
    const params = req.params as { tenantId: string };
    const tenantId = parseOrThrow(TenantIdSchema, params.tenantId);
    const data = await deps.entitlementSync.getAdminSubscriptionDetailView(tenantId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/refunds/preview', { preHandler: [orderManage] }, async (req) => {
    const body = parseOrThrow(AdminSubscriptionRefundPreviewBodySchema, req.body);
    const data = await deps.refundService.previewRefund(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/refunds', { preHandler: [orderManage] }, async (req) => {
    const body = parseOrThrow(AdminSubscriptionRefundCreateBodySchema, req.body);
    const data = await deps.refundService.createRefund(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/:tenantId/manual-activate', { preHandler: [billingAdjust] }, async (req) => {
    const params = req.params as { tenantId: string };
    const tenantId = parseOrThrow(TenantIdSchema, params.tenantId);
    const body = parseOrThrow(AdminManualActivateBodySchema, req.body);
    const data = await deps.manualService.manualActivate(req.tenantContext!, tenantId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/:tenantId/manual-extend', { preHandler: [billingAdjust] }, async (req) => {
    const params = req.params as { tenantId: string };
    const tenantId = parseOrThrow(TenantIdSchema, params.tenantId);
    const body = parseOrThrow(AdminManualExtendBodySchema, req.body);
    const data = await deps.manualService.manualExtend(req.tenantContext!, tenantId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/jobs/run', { preHandler: [billingAdjust] }, async (req) => {
    const body = parseOrThrow(AdminRunSubscriptionJobBodySchema, req.body);
    if (body.now && deps.env.NODE_ENV !== 'test') {
      throw AppError.forbidden('仅测试环境允许覆盖守护任务模拟时间 now');
    }
    const effectiveNow = body.now ? new Date(body.now) : new Date();
    if (body.job === 'monthly_grant') {
      const data = await deps.lifecycleJobs.runMonthlyGrantJob(effectiveNow);
      return ApiResult.ok(data, req.traceId);
    }
    if (body.job === 'credit_carryover') {
      const data = await deps.lifecycleJobs.runCreditCarryoverJob(effectiveNow);
      return ApiResult.ok(data, req.traceId);
    }
    if (body.job === 'downgrade_switch') {
      const data = await deps.lifecycleJobs.runDowngradeSwitchJob(effectiveNow);
      return ApiResult.ok(data, req.traceId);
    }
    const data = await deps.lifecycleJobs.runLifecycleExpiryJob(effectiveNow);
    return ApiResult.ok(data, req.traceId);
  });
}
