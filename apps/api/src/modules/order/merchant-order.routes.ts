import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  OrderFulfillmentStatusSchema,
  OrderIdSchema,
  OrderPaymentStatusSchema,
  PageQuerySchema,
  PaymentChannelCodeSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { OrderService } from '@lingshu/core-domains/order';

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

const ListMerchantOrdersQuerySchema = PageQuerySchema.extend({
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

const InitiateMerchantPayBodySchema = z.object({
  channelCode: PaymentChannelCodeSchema,
  idempotencyKey: z.string().trim().min(4).max(128),
  channelParams: z.record(z.unknown()).optional(),
});

const CloseMerchantOrderBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(200).optional(),
  })
  .optional();

/** 商家端订单路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantOrderRoutes(
  app: FastifyInstance,
  deps: { readonly orderService: OrderService; readonly guards: AuthGuards },
): void {
  app.get(
    '/orders',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'billing.view' })] },
    async (req) => {
      const query = ListMerchantOrdersQuerySchema.parse(req.query);
      const res = await deps.orderService.listMerchantOrders(req.tenantContext!, {
        page: query.page,
        pageSize: query.pageSize,
        bizDomain: query.bizDomain,
        bizType: query.bizType,
        paymentStatus: query.paymentStatus,
        fulfillmentStatus: query.fulfillmentStatus,
        createdFrom: query.createdFrom,
        createdTo: query.createdTo,
      });
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.get(
    '/orders/:orderId',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'billing.view' })] },
    async (req) => {
      const { orderId: rawOrderId } = req.params as { orderId: string };
      const orderId = OrderIdSchema.parse(rawOrderId);
      const detail = await deps.orderService.getMerchantOrderDetail(req.tenantContext!, orderId);
      return ApiResult.ok(detail, req.traceId);
    },
  );

  // P1-1：允许欠费只读租户（FROZEN_READONLY）发起支付续费解冻，但仍拦截平台风控冻结（isFrozen=true）
  app.post(
    '/orders/:orderId/pay',
    {
      preHandler: [
        deps.guards.requireMerchantAuth({
          permission: 'billing.manage',
          isWriteAction: true,
          allowFrozenReadonly: true,
        }),
      ],
    },
    async (req) => {
      const { orderId: rawOrderId } = req.params as { orderId: string };
      const orderId = OrderIdSchema.parse(rawOrderId);
      const body = InitiateMerchantPayBodySchema.parse(req.body);
      const res = await deps.orderService.initiatePayment(req.tenantContext!, {
        orderId,
        channelCode: body.channelCode,
        idempotencyKey: body.idempotencyKey,
        channelParams: body.channelParams,
      });
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/orders/:orderId/sync-status',
    {
      preHandler: [
        deps.guards.requireMerchantAuth({
          permission: 'billing.view',
          isWriteAction: true,
          allowFrozenReadonly: true,
        }),
      ],
    },
    async (req) => {
      const { orderId: rawOrderId } = req.params as { orderId: string };
      const orderId = OrderIdSchema.parse(rawOrderId);
      const res = await deps.orderService.syncOrderStatus(req.tenantContext!, orderId);
      return ApiResult.ok(res, req.traceId);
    },
  );

  app.post(
    '/orders/:orderId/close',
    {
      preHandler: [
        deps.guards.requireMerchantAuth({
          permission: 'billing.manage',
          isWriteAction: true,
          allowFrozenReadonly: true,
        }),
      ],
    },
    async (req) => {
      const { orderId: rawOrderId } = req.params as { orderId: string };
      const orderId = OrderIdSchema.parse(rawOrderId);
      const body = CloseMerchantOrderBodySchema.parse(req.body);
      const res = await deps.orderService.closeOrder(req.tenantContext!, orderId, body?.reason);
      return ApiResult.ok(res, req.traceId);
    },
  );
}
