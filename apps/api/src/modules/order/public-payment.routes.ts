import type { FastifyInstance } from 'fastify';
import { ApiResult, AppError } from '@lingshu/shared';
import type { ApiEnv } from '../../config/env.js';
import type { PaymentChannelRegistry } from '@lingshu/core-domains/infra/payment';
import type { OrderService } from '@lingshu/core-domains/order';
import type { RefundService } from '@lingshu/core-domains/order';

/**
 * 公开支付与退款异步回调路由（挂入 prefix: /api/v1/public）：
 * 1. 独立子作用域注册 raw-body parser，精确保留原始 JSON 报文供微信 v3 RSA-SHA256 验签，不污染其他公开路由；
 * 2. /mock-notify 与 /mock-refund-notify 仅在 NODE_ENV !== 'production' 且存在 mock 渠道时挂载，生产物理 404。
 */
export function registerPublicPaymentRoutes(
  app: FastifyInstance,
  deps: {
    readonly orderService: OrderService;
    readonly refundService: RefundService;
    readonly channelRegistry: PaymentChannelRegistry;
    readonly env: ApiEnv;
  },
): void {
  void app.register(async (paymentApp) => {
    paymentApp.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
      done(null, typeof body === 'string' ? body : body.toString('utf8'));
    });

    paymentApp.post('/payments/:channel/notify', async (req, reply) => {
      const { channel } = req.params as { channel: string };
      const rawBody = typeof req.body === 'string' ? req.body : '';
      try {
        await deps.orderService.handlePayCallback(channel, rawBody, req.headers, req.traceId);
        return reply.status(200).send({ code: 'SUCCESS', message: '成功' });
      } catch (err) {
        const status = err instanceof AppError ? err.httpStatus : 500;
        const message = err instanceof AppError ? err.message : '支付回调处理失败';
        req.log.error({ err, channel, traceId: req.traceId, status }, '支付异步回调处理失败');
        return reply.status(status).send({ code: 'FAIL', message });
      }
    });

    paymentApp.post('/payments/:channel/refund-notify', async (req, reply) => {
      const { channel } = req.params as { channel: string };
      const rawBody = typeof req.body === 'string' ? req.body : '';
      try {
        await deps.refundService.handleRefundCallback(channel, rawBody, req.headers, req.traceId);
        return reply.status(200).send({ code: 'SUCCESS', message: '成功' });
      } catch (err) {
        const status = err instanceof AppError ? err.httpStatus : 500;
        const message = err instanceof AppError ? err.message : '退款回调处理失败';
        req.log.error({ err, channel, traceId: req.traceId, status }, '退款异步回调处理失败');
        return reply.status(status).send({ code: 'FAIL', message });
      }
    });

    // 双重物理门禁：生产环境或无 mock 渠道时物理不挂载，访问返回 404
    if (deps.env.NODE_ENV !== 'production' && deps.channelRegistry.hasAnyMockChannel()) {
      paymentApp.post('/payments/:channel/mock-notify', async (req) => {
        const { channel } = req.params as { channel: string };
        const rawBody = typeof req.body === 'string' ? req.body : '';
        const res = await deps.orderService.handleMockPayCallback(channel, rawBody, req.traceId);
        return ApiResult.ok(res, req.traceId);
      });

      paymentApp.post('/payments/:channel/mock-refund-notify', async (req) => {
        const { channel } = req.params as { channel: string };
        const rawBody = typeof req.body === 'string' ? req.body : '';
        const res = await deps.refundService.handleMockRefundCallback(channel, rawBody, req.traceId);
        return ApiResult.ok(res, req.traceId);
      });
    }
  });
}
