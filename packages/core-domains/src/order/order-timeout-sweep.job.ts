import type { DistributedLockPort } from '@lingshu/redis';
import { IdFactory, type Logger } from '@lingshu/shared';
import type { OrderService } from './order.service.js';
import type { OrderStorePort } from './order.store.js';

export interface SweepExpiredOrdersResult {
  readonly scanned: number;
  readonly closed: number;
  readonly compensatedPaid: number;
  readonly failed: number;
}

export interface OrderTimeoutSweepJob {
  sweepExpiredOrders(opts?: { readonly batchSize?: number; readonly now?: Date }): Promise<SweepExpiredOrdersResult>;
}

/**
 * 超时未支付订单自动关单后台任务：
 * 无状态设计，通过系统级分布式锁 ls:sys:lock:order:timeout_sweep 防多实例重扫，
 * 逐笔调用 orderService.closeExpiredOrder（事务外关渠道单遇已付转补单 + 短事务置 CLOSED）。
 */
export function createOrderTimeoutSweepJob(deps: {
  readonly orderStore: OrderStorePort;
  readonly orderService: OrderService;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
}): OrderTimeoutSweepJob {
  return {
    async sweepExpiredOrders(opts = {}): Promise<SweepExpiredOrdersResult> {
      const traceId = IdFactory.trace();
      const handle = await deps.lock.acquire({
        target: { scope: 'system', resource: 'order:timeout_sweep' },
        ttlMs: 60_000,
        maxDurationMs: 900_000,
        autoRenew: true,
        waitTimeoutMs: 0,
        traceId,
      });
      if (!handle) {
        return { scanned: 0, closed: 0, compensatedPaid: 0, failed: 0 };
      }

      const batchSize = opts.batchSize ?? 50;
      const now = opts.now ?? new Date();
      let closed = 0;
      let compensatedPaid = 0;
      let failed = 0;

      try {
        const expiredKeys = await deps.orderStore.findExpiredUnpaidOrderKeys(now, batchSize);
        for (const key of expiredKeys) {
          await handle.checkpoint('remote');
          try {
            const outcome = await deps.orderService.closeExpiredOrder(key.tenantId, key.orderId, traceId);
            if (outcome === 'closed') closed += 1;
            else if (outcome === 'compensated_paid') compensatedPaid += 1;
          } catch (err) {
            failed += 1;
            deps.logger.warn(
              { err, traceId, tenantId: key.tenantId, orderId: key.orderId },
              '超时自动关单处理单笔订单失败，已跳过继续处理后续批次',
            );
          }
        }
        deps.logger.info(
          { traceId, scanned: expiredKeys.length, closed, compensatedPaid, failed },
          '超时未支付订单自动关单批次扫描完成',
        );
        return { scanned: expiredKeys.length, closed, compensatedPaid, failed };
      } finally {
        await handle.release().catch((err) => {
          deps.logger.warn({ err, traceId }, '超时关单任务释放系统锁异常');
        });
      }
    },
  };
}
