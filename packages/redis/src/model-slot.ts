import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type Logger, type ModelResourcePool, type TenantId } from '@lingshu/shared';
import { acquireLease, checkAdmission, type LockHandle } from './lease.js';
import { elapsedClock, leaseDriver } from './lease-driver.js';

interface Admission {
  tenantId: TenantId;
  pool: ModelResourcePool;
  minute: string;
  limit: number;
  rpm: number;
  tpm: number;
  tokens: number;
  ttlMs: number;
  maxDurationMs?: number;
  persistentJobId?: string;
}

function limited() {
  return AppError.of({ code: 'MODEL_RATE_LIMITED', httpStatus: 429, retryable: true,
    message: '当前并发请求数已达上限，请稍后再试' });
}

/** 异步任务由 PG 唯一插入者准入，进程退出时保留名额。 */
export async function acquireModelSlot(redis: Redis, input: Admission, logger: Logger): Promise<LockHandle | void> {
  const { tenantId, pool, minute, limit, rpm, tpm, tokens, ttlMs, persistentJobId } = input;
  if (![limit, rpm, tpm, tokens, ttlMs].every(n => Number.isSafeInteger(n) && n > 0) || ttlMs > 2147483647) {
    throw AppError.validation({ limits: ['模型限流参数无效'] });
  }
  const resource = {
    key: RedisKeys.modelRuntimeConcurrency(tenantId, pool), limit,
    window: { rpm, tpm, tokens, durable: !!persistentJobId,
      rpmKey: RedisKeys.modelRuntimeRpm(tenantId, pool, minute),
      tpmKey: RedisKeys.modelRuntimeTpm(tenantId, pool, minute) },
  };
  if (!persistentJobId) {
    const lease = await acquireLease(redis, resource, {
      ttlMs, autoRenew: true, maxDurationMs: input.maxDurationMs ?? ttlMs,
    }, logger);
    if (!lease) throw limited();
    return lease;
  }
  const elapsed = elapsedClock();
  const driver = leaseDriver(redis, resource, persistentJobId, elapsed);
  try {
    await driver.sample(1000);
    const result = await driver.issue('take', '', '', elapsed() + ttlMs, 1000);
    checkAdmission(result);
    if (!result) throw limited();
  } finally {
    driver.close();
  }
}
