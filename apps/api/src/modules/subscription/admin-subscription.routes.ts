import {
  RecoverEntitlementsSchema,
  AdminManualActivateBodySchema,
  AdminManualExtendBodySchema,
  CancelRefundPlanSchema,
  CreateScheduledRefundPlanSchema,
  RefundConfirmationSchema,
  RefundQuoteRequestSchema,
  ReplayRefundPlanSchema,
  ApiResult,
  AppError,
  TenantIdSchema,
} from '@lingshu/shared';
import type { RefundPlanService } from '@lingshu/core-domains/subscription';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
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
 * 平台管理端订阅运维、退款策略、线下开通/延期路由（挂载在 /api/v1/admin 前缀下）
 */
export function registerAdminSubscriptionRoutes(
  app: FastifyInstance,
  deps: {
    readonly entitlementSync: EntitlementSyncService;
    readonly refundService: SubscriptionRefundService;
    readonly refundPlanService?: RefundPlanService;
    readonly manualService: SubscriptionManualService;
    readonly guards: AuthGuards;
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
    const body = parseOrThrow(RefundQuoteRequestSchema, req.body);
    const data = await deps.refundService.quoteRefund(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/refunds', { preHandler: [orderManage] }, async (req) => {
    const body = parseOrThrow(RefundConfirmationSchema, req.body);
    const data = await deps.refundService.confirmRefund(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/refunds/:recordId/recover-entitlements', { preHandler: [orderManage] }, async req => {
    const body = parseOrThrow(RecoverEntitlementsSchema, req.body);
    const { recordId } = req.params as { recordId: string };
    if (body.recordId !== recordId) throw AppError.conflict('退款记录不匹配');
    const result = await deps.refundService.recoverEntitlements(req.tenantContext!, body);
    return ApiResult.ok(result, req.traceId);
  });

  if (deps.refundPlanService) {
    const planSvc = deps.refundPlanService;
    app.get('/subscriptions/:tenantId/orders/:orderId/segments', { preHandler: [orderManage] }, async (req) => {
      const params = req.params as { tenantId: string; orderId: string };
      const tenantId = parseOrThrow(TenantIdSchema, params.tenantId);
      const data = await planSvc.listOrderSegments(tenantId, params.orderId);
      return ApiResult.ok(data, req.traceId);
    });

    app.post('/subscriptions/refund-plans/scheduled', { preHandler: [orderManage] }, async (req) => {
      const body = parseOrThrow(CreateScheduledRefundPlanSchema, req.body);
      const data = await planSvc.createScheduledRefundPlan(req.tenantContext!, body);
      return ApiResult.ok(data, req.traceId);
    });

    app.get('/subscriptions/refund-plans/:planId', { preHandler: [orderManage] }, async (req) => {
      const { planId } = req.params as { planId: string };
      const query = req.query as { tenantId?: string };
      const tenantId = parseOrThrow(TenantIdSchema, query.tenantId);
      const data = await planSvc.getRefundPlan(tenantId, planId);
      return ApiResult.ok(data, req.traceId);
    });

    app.post('/subscriptions/refund-plans/:planId/cancel', { preHandler: [orderManage] }, async (req) => {
      const { planId } = req.params as { planId: string };
      const body = parseOrThrow(CancelRefundPlanSchema, req.body);
      const data = await planSvc.cancelRefundPlan(body.tenantId, planId, body);
      return ApiResult.ok(data, req.traceId);
    });

    app.post('/subscriptions/refund-plans/:planId/replay', { preHandler: [orderManage] }, async (req) => {
      const { planId } = req.params as { planId: string };
      const body = parseOrThrow(ReplayRefundPlanSchema, req.body);
      // P0-2：回放时刻一律取服务端 PG 时钟，接口不接受客户端 asOf
      const data = await planSvc.replayScheduledRefundPlan(body.tenantId, planId);
      return ApiResult.ok(data, req.traceId);
    });
  }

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
}
