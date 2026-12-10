import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type TenantId } from '@lingshu/shared';
import { isConnectorAuthRequiredError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 30_000;
const WINDOW_SECONDS = 60;
const FAILURE_THRESHOLD = 5;
const OPEN_SECONDS = 30;

export function clampConnectorTimeoutMs(timeoutMs?: number): number {
  if (!timeoutMs || !Number.isFinite(timeoutMs)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Math.trunc(timeoutMs)));
}

export interface ResilienceExecutor {
  execute<T>(input: {
    readonly tenantId: TenantId;
    readonly connectorId: string;
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly fn: (combinedSignal: AbortSignal) => Promise<T>;
  }): Promise<T>;
}

/**
 * 基于 Redis 滑窗的外部连接器熔断与超时执行器（BR-10）：
 * - 60 秒滑窗内失败达 5 次触发 30 秒熔断（CONNECTOR_CIRCUIT_OPEN）；
 * - 401 授权挂起异常不计入熔断故障计数；
 * - 全进程无状态，所有熔断状态外置 Redis。
 */
export function createResilienceExecutor(redis: Redis): ResilienceExecutor {
  return {
    async execute<T>(input: {
      readonly tenantId: TenantId;
      readonly connectorId: string;
      readonly timeoutMs?: number;
      readonly signal?: AbortSignal;
      readonly fn: (combinedSignal: AbortSignal) => Promise<T>;
    }): Promise<T> {
      const cbKey = RedisKeys.capabilityCircuitBreaker(input.tenantId, input.connectorId);
      const openKey = `${cbKey}:open`;
      const isOpen = await redis.get(openKey);
      if (isOpen) {
        throw AppError.of({
          code: 'CONNECTOR_CIRCUIT_OPEN',
          httpStatus: 503,
          message: '外部连接器连续异常已触发熔断保护，请 30 秒后重试',
          retryable: true,
        });
      }

      const timeoutMs = clampConnectorTimeoutMs(input.timeoutMs);
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = input.signal
        ? AbortSignal.any([input.signal, timeoutSignal])
        : timeoutSignal;

      try {
        const result = await input.fn(combinedSignal);
        // 调用成功后清零失败计数
        await redis.del(cbKey).catch(() => undefined);
        return result;
      } catch (err) {
        // 授权挂起与用户主动中止不触发熔断
        if (isConnectorAuthRequiredError(err) || input.signal?.aborted) {
          throw err;
        }
        const failCount = await redis.incr(cbKey);
        if (failCount === 1) {
          await redis.expire(cbKey, WINDOW_SECONDS);
        }
        if (failCount >= FAILURE_THRESHOLD) {
          await redis.set(openKey, '1', 'EX', OPEN_SECONDS);
          await redis.del(cbKey);
        }
        throw err;
      }
    },
  };
}
