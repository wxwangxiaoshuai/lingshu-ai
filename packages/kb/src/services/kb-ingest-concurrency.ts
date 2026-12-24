import { acquireSlot, type LeaseGuard } from '@lingshu/redis';
import type { Redis } from 'ioredis';
import { AppError, type PlanCode, type TenantContext } from '@lingshu/shared';

/** 知识库入库版本锁与并发槽共享最大时长上限：4 小时（对齐大批量带图 QA_SET 限流重试预算） */
export const KB_INGEST_MAX_DURATION_MS = 14_400_000;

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
  readonly guard: LeaseGuard;
  readonly limit: number;
  release(): Promise<void>;
}

/**
 * 基于共享租约槽的租户入库并发控制。成员使用本次 jobId，
 * 避免同一文档版本的重叠执行互相覆盖槽位。
 */
export async function acquireKbIngestSlot(
  redis: Redis,
  ctx: TenantContext,
  memberId: string,
  leaseTtlMs = 10 * 60_000,
): Promise<KbIngestSlotLease> {
  const limit = resolveKbIngestConcurrencyLimit(ctx);
  const guard = await acquireSlot(redis, {
    pool: 'kb', tenantId: ctx.tenantId, task: memberId, limit, traceId: ctx.traceId,
    ttlMs: leaseTtlMs, maxDurationMs: KB_INGEST_MAX_DURATION_MS, autoRenew: true,
  });
  if (!guard) throw new KbIngestConcurrencyLimitedError(ctx.tenantId, limit);
  return { limit, guard, async release() { await guard.release(); } };
}

/** 写库前确认版本锁仍持有；失权必须可重试，禁止把处理中文档打进不可恢复终态 */
export async function assertKbIngestLease(lock: LeaseGuard, slot?: LeaseGuard): Promise<void> {
  try {
    // 版本锁与并发名额相互独立，任一失效都不得继续付费调用或翻切索引。
    await Promise.all([lock.checkpoint('remote'), slot?.checkpoint('remote')]);
    if (lock.checkLocal() !== 'active' || (slot && slot.checkLocal() !== 'active')) {
      throw AppError.conflict('知识库执行权待确认');
    }
  } catch {
    throw AppError.of({
      code: 'RESOURCE_CONFLICT',
      httpStatus: 409,
      retryable: true,
      message: '知识库入库执行权已失效，将自动重试',
    });
  }
}
