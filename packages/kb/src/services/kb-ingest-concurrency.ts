import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type PlanCode, type TenantContext } from '@lingshu/shared';

const PLAN_KB_INGEST_CONCURRENCY: Record<PlanCode, number> = {
  TRIAL: 1,
  LITE: 2,
  PRO: 5,
  ENTERPRISE: 10,
};

/** 解析租户当前生效的知识库入库并发上限（优先企业版 entitlements 覆写） */
export function resolveKbIngestConcurrencyLimit(ctx: TenantContext): number {
  const override = ctx.entitlements?.kbIngestConcurrency;
  if (typeof override === 'number' && Number.isInteger(override) && override > 0) {
    return override;
  }
  const plan = ctx.entitlements?.planCode ?? 'TRIAL';
  return PLAN_KB_INGEST_CONCURRENCY[plan] ?? 1;
}

/** 租户入库并发超限错误（Worker 捕获后延迟重入 BullMQ，不浪费重试次数） */
export class KbIngestConcurrencyLimitedError extends AppError {
  constructor(tenantId: string, limit: number) {
    super({
      code: 'MODEL_RATE_LIMITED',
      httpStatus: 429,
      retryable: true,
      message: `租户 ${tenantId} 知识库入库并发已达上限（${limit}），将自动延迟重试`,
    });
    this.name = 'KbIngestConcurrencyLimitedError';
  }
}

export interface KbIngestSlotLease {
  readonly limit: number;
  release(): Promise<void>;
}

/**
 * 基于 Redis ZSET 的租户入库并发槽（成员为 jobId，score 为过期时间戳）：
 * 先清理已过期死槽，再检查当前活跃数；确保 Worker 异常崩溃后不遗留永久死槽
 */
export async function acquireKbIngestSlot(
  redis: Redis,
  ctx: TenantContext,
  memberId: string,
  leaseTtlMs = 10 * 60_000,
): Promise<KbIngestSlotLease> {
  const limit = resolveKbIngestConcurrencyLimit(ctx);
  const key = RedisKeys.kbIngestConcurrency(ctx.tenantId);
  const now = Date.now();
  const expiresAt = now + leaseTtlMs;

  const lua = `
    redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
    local current = redis.call('ZCARD', KEYS[1])
    if current >= tonumber(ARGV[2]) and not redis.call('ZSCORE', KEYS[1], ARGV[3]) then
      return 0
    end
    redis.call('ZADD', KEYS[1], ARGV[4], ARGV[3])
    redis.call('PEXPIRE', KEYS[1], ARGV[5])
    return 1
  `;

  const acquired = await redis.eval(
    lua,
    1,
    key,
    String(now),
    String(limit),
    memberId,
    String(expiresAt),
    String(leaseTtlMs + 60_000),
  );

  if (Number(acquired) !== 1) {
    throw new KbIngestConcurrencyLimitedError(ctx.tenantId, limit);
  }

  return {
    limit,
    async release() {
      await redis.zrem(key, memberId).catch(() => undefined);
    },
  };
}
