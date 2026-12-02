import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  OrderFulfillmentStatusSchema,
  OrderIdSchema,
  OrderPaymentStatusSchema,
  PageQuerySchema,
  PaymentTransactionIdSchema,
  RefundOrderIdSchema,
  TenantIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { OrderService } from './order.service.js';
import type { RefundService } from './refund.service.js';

const ListAdminOrdersQuerySchema = PageQuerySchema.extend({
  tenantId: z.preprocess((v) => (v === '' ? undefined : v), TenantIdSchema.optional()),
  orderId: z.preprocess((v) => (v === '' ? undefined : v), OrderIdSchema.optional()),
  outTradeNo: z.string().trim().min(1).max(64).optional(),
  bizDomain: z.string().trim().min(1).max(64).optional(),
  bizType: z.string().trim().min(1).max(64).optional(),
  paymentStatus: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    OrderPaymentStatusSchema.optional(),
  ),
  fulfillmentStatus: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    OrderFulfillmentStatusSchema.optional(),
  ),
  hasDuplicatePaid: z
    .enum(['true', 'false', 'all'])
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
});

const RetryFulfillmentBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .optional();

const ResolveConflictBodySchema = z.object({
  resolutionNote: z.string().trim().min(2, '处置说明需为 2~500 字').max(500, '处置说明需为 2~500 字'),
});

const CreateRefundBodySchema = z.object({
  paymentTransactionId: PaymentTransactionIdSchema.optional(),
  amountMicros: z.number().int().positive(),
  reason: z.string().trim().min(2, '退款原因需为 2~200 字').max(200, '退款原因需为 2~200 字'),
  idempotencyKey: z.string().trim().min(4).max(128),
});

/** 平台管理端订单与退款治理路由（挂入 prefix: /api/v1/admin） */
export function registerAdminOrderRoutes(
  app: FastifyInstance,
  deps: {
    readonly orderService: OrderService;
    readonly refundService: RefundService;
    readonly guards: AuthGuards;
  },
): void {
  const readGuard = deps.guards.requireAdminAuth({
    anyPermissions: ['admin.overview.read', 'admin.tenants.manage'],
  });
  const writeGuard = deps.guards.requireAdminAuth({
    anyPermissions: ['admin.orders.manage', 'admin.tenants.manage'],
  });

  app.get('/orders', { preHandler: [readGuard] }, async (req) => {
    const query = ListAdminOrdersQuerySchema.parse(req.query);
    const res = await deps.orderService.listAdminOrders({
      page: query.page,
      pageSize: query.pageSize,
      tenantId: query.tenantId,
      orderId: query.orderId,
      outTradeNo: query.outTradeNo,
      bizDomain: query.bizDomain,
      bizType: query.bizType,
      paymentStatus: query.paymentStatus,
      fulfillmentStatus: query.fulfillmentStatus,
      hasDuplicatePaid: query.hasDuplicatePaid,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.get('/orders/:orderId', { preHandler: [readGuard] }, async (req) => {
    const { orderId: rawOrderId } = req.params as { orderId: string };
    const orderId = OrderIdSchema.parse(rawOrderId);
    const detail = await deps.orderService.getAdminOrderDetail(orderId);
    return ApiResult.ok(detail, req.traceId);
  });

  app.post('/orders/:orderId/retry-fulfillment', { preHandler: [writeGuard] }, async (req) => {
    const { orderId: rawOrderId } = req.params as { orderId: string };
    const orderId = OrderIdSchema.parse(rawOrderId);
    const body = RetryFulfillmentBodySchema.parse(req.body);
    const res = await deps.orderService.retryFulfillment(req.tenantContext!, orderId, body?.reason);
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/orders/:orderId/resolve-conflict', { preHandler: [writeGuard] }, async (req) => {
    const { orderId: rawOrderId } = req.params as { orderId: string };
    const orderId = OrderIdSchema.parse(rawOrderId);
    const body = ResolveConflictBodySchema.parse(req.body);
    const res = await deps.orderService.resolveConflict(req.tenantContext!, orderId, body.resolutionNote);
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/orders/:orderId/refunds', { preHandler: [writeGuard] }, async (req) => {
    const { orderId: rawOrderId } = req.params as { orderId: string };
    const orderId = OrderIdSchema.parse(rawOrderId);
    const body = CreateRefundBodySchema.parse(req.body);
    const res = await deps.refundService.createRefund(req.tenantContext!, {
      orderId,
      paymentTransactionId: body.paymentTransactionId,
      amountMicros: body.amountMicros,
      reason: body.reason,
      idempotencyKey: body.idempotencyKey,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post(
    '/orders/:orderId/refunds/:refundId/sync-status',
    { preHandler: [writeGuard] },
    async (req) => {
      const { orderId: rawOrderId, refundId: rawRefundId } = req.params as {
        orderId: string;
        refundId: string;
      };
      const orderId = OrderIdSchema.parse(rawOrderId);
      const refundId = RefundOrderIdSchema.parse(rawRefundId);
      const res = await deps.refundService.syncRefundStatus(req.tenantContext!, orderId, refundId);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
