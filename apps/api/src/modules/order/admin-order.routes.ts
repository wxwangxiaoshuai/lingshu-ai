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
import type { OrderService } from '@lingshu/core-domains/order';
import type { RefundService } from '@lingshu/core-domains/order';

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

const OptionalDateFromQuerySchema = z.preprocess(
  (v) => (v === '' || v === undefined ? undefined : v),
  z.coerce.date().optional(),
);

/** 纯日期 YYYY-MM-DD 自动补齐当日 23:59:59.999Z 闭区间上界（CR-04） */
const OptionalDateToQuerySchema = z.preprocess((v) => {
  if (v === '' || v === undefined) return undefined;
  if (typeof v === 'string' && DATE_ONLY_RE.test(v.trim())) {
    return `${v.trim()}T23:59:59.999Z`;
  }
  return v;
}, z.coerce.date().optional());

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
  createdFrom: OptionalDateFromQuerySchema,
  createdTo: OptionalDateToQuerySchema,
}).superRefine((val, ctx) => {
  if (val.createdFrom && val.createdTo && val.createdFrom.getTime() > val.createdTo.getTime()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['createdFrom'],
      message: '开始时间不能晚于结束时间',
    });
  }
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

const AdjustOrderPriceBodySchema = z.object({
  payableAmountMicros: z
    .number()
    .int('应付金额必须为整数微元')
    .min(0, '应付金额不能为负数')
    .refine((v) => v % 10_000 === 0, '应付金额须精确到分（¥0.01 的整数倍）'),
  reason: z.string().trim().min(2, '改价原因需为 2~500 字').max(500, '改价原因需为 2~500 字'),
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
    anyPermissions: ['admin.overview.read', 'admin.tenants.manage', 'admin.orders.manage'],
  });
  const writeGuard = deps.guards.requireAdminAuth({
    anyPermissions: ['admin.orders.manage', 'admin.tenants.manage'],
  });
  const billingAdjustGuard = deps.guards.requireAdminAuth({
    permission: 'admin.billing.adjust',
  });

  app.patch('/orders/:orderId/price', { preHandler: [billingAdjustGuard] }, async (req) => {
    const { orderId: rawOrderId } = req.params as { orderId: string };
    const orderId = OrderIdSchema.parse(rawOrderId);
    const body = AdjustOrderPriceBodySchema.parse(req.body);
    const res = await deps.orderService.adjustOrderPrice(req.tenantContext!, orderId, body);
    return ApiResult.ok(res, req.traceId);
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
      createdFrom: query.createdFrom,
      createdTo: query.createdTo,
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
