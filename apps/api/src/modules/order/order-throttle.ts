import type { RedisHandle } from '@lingshu/redis';
import { RedisKeys, type OrderId, type TenantId } from '@lingshu/shared';

/** 商家端主动查单节流端口（默认按 orderId 施加 5 秒窗口，防恶意刷外部渠道配额） */
export interface OrderSyncThrottlePort {
  /** 返回 true 表示放行执行查单；返回 false 表示命中节流窗口 */
  tryAcquire(tenantId: TenantId, orderId: OrderId, windowMs: number): Promise<boolean>;
}

export function createRedisOrderSyncThrottle(redis: RedisHandle['client']): OrderSyncThrottlePort {
  return {
    async tryAcquire(tenantId, orderId, windowMs) {
      if (windowMs <= 0) return true;
      const key = RedisKeys.tenant(tenantId, 'order_sync_cd', orderId);
      const res = await redis.set(key, '1', 'PX', windowMs, 'NX');
      return res === 'OK';
    },
  };
}

export function createInMemoryOrderSyncThrottle(): OrderSyncThrottlePort {
  const expiries = new Map<string, number>();
  return {
    async tryAcquire(tenantId, orderId, windowMs) {
      if (windowMs <= 0) return true;
      const key = RedisKeys.tenant(tenantId, 'order_sync_cd', orderId);
      const now = Date.now();
      const exp = expiries.get(key);
      if (exp && exp > now) return false;
      expiries.set(key, now + windowMs);
      return true;
    },
  };
}
