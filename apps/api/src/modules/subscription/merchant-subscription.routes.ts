import {
  ApiResult,
  AppError,
  SubscriptionAddonOrderBodySchema,
  SubscriptionAddonQuoteBodySchema,
  SubscriptionDowngradeBodySchema,
  SubscriptionPurchaseOrderBodySchema,
  SubscriptionPurchaseQuoteBodySchema,
  SubscriptionRenewalOrderBodySchema,
  SubscriptionRenewalQuoteBodySchema,
  SubscriptionUpgradeOrderBodySchema,
  SubscriptionUpgradeQuoteBodySchema,
} from '@lingshu/shared';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { EntitlementSyncService } from './entitlement-sync.service.js';
import type { SubscriptionOrderService } from './subscription-order.service.js';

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
 * 商家端订阅、报价下单与预约降级路由（挂载在 /api/v1/merchant 前缀下）
 */
export function registerMerchantSubscriptionRoutes(
  app: FastifyInstance,
  deps: {
    readonly subscriptionOrderService: SubscriptionOrderService;
    readonly entitlementSync: EntitlementSyncService;
    readonly guards: AuthGuards;
  },
): void {
  const viewAuth = deps.guards.requireMerchantAuth({ permission: 'billing.view', allowFrozenReadonly: true });
  const manageReadAllowFrozen = deps.guards.requireMerchantAuth({
    permission: 'billing.manage',
    allowFrozenReadonly: true,
  });
  const manageWriteAllowFrozen = deps.guards.requireMerchantAuth({
    permission: 'billing.manage',
    isWriteAction: true,
    allowFrozenReadonly: true,
  });
  const manageRead = deps.guards.requireMerchantAuth({ permission: 'billing.manage' });
  const manageWrite = deps.guards.requireMerchantAuth({ permission: 'billing.manage', isWriteAction: true });

  app.get('/subscriptions/current', { preHandler: [viewAuth] }, async (req) => {
    const data = await deps.entitlementSync.getCurrentSubscriptionView(req.tenantContext!.tenantId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/quotes/purchase', { preHandler: [manageReadAllowFrozen] }, async (req) => {
    const body = parseOrThrow(SubscriptionPurchaseQuoteBodySchema, req.body);
    const data = await deps.subscriptionOrderService.previewPurchase(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/orders/purchase', { preHandler: [manageWriteAllowFrozen] }, async (req) => {
    const body = parseOrThrow(SubscriptionPurchaseOrderBodySchema, req.body);
    const data = await deps.subscriptionOrderService.createPurchaseOrder(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/quotes/upgrade', { preHandler: [manageRead] }, async (req) => {
    const body = parseOrThrow(SubscriptionUpgradeQuoteBodySchema, req.body);
    const data = await deps.subscriptionOrderService.previewUpgrade(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/orders/upgrade', { preHandler: [manageWrite] }, async (req) => {
    const body = parseOrThrow(SubscriptionUpgradeOrderBodySchema, req.body);
    const data = await deps.subscriptionOrderService.createUpgradeOrder(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/quotes/addon', { preHandler: [manageRead] }, async (req) => {
    const body = parseOrThrow(SubscriptionAddonQuoteBodySchema, req.body);
    const data = await deps.subscriptionOrderService.previewAddon(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/orders/addon', { preHandler: [manageWrite] }, async (req) => {
    const body = parseOrThrow(SubscriptionAddonOrderBodySchema, req.body);
    const data = await deps.subscriptionOrderService.createAddonOrder(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/quotes/renewal', { preHandler: [manageReadAllowFrozen] }, async (req) => {
    const body = parseOrThrow(SubscriptionRenewalQuoteBodySchema, req.body);
    const data = await deps.subscriptionOrderService.previewRenewal(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/orders/renewal', { preHandler: [manageWriteAllowFrozen] }, async (req) => {
    const body = parseOrThrow(SubscriptionRenewalOrderBodySchema, req.body);
    const data = await deps.subscriptionOrderService.createRenewalOrder(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/subscriptions/downgrade', { preHandler: [manageWrite] }, async (req) => {
    const body = parseOrThrow(SubscriptionDowngradeBodySchema, req.body);
    const data = await deps.subscriptionOrderService.scheduleDowngrade(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/subscriptions/downgrade', { preHandler: [manageWrite] }, async (req) => {
    const data = await deps.subscriptionOrderService.cancelDowngrade(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });
}
