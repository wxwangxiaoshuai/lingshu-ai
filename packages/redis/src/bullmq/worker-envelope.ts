import type { Job } from 'bullmq';
import {
  AppError,
  buildFreshDeliveryId,
  IdFactory,
  JobEnvelopeSchema,
  type JobEnvelope,
  type TenantId,
  type TraceId,
} from '@lingshu/shared';

/** 仅 Cron 模板允许补信封；缺 deliveryId 的旧业务任务必须 Fail-Fast，禁止回退成 schedule */
export function normalizeOrParseEnvelope(job: Job): JobEnvelope<Record<string, unknown>> {
  const parsed = JobEnvelopeSchema.safeParse(job.data);
  if (parsed.success) return parsed.data as JobEnvelope<Record<string, unknown>>;

  const raw = (job.data ?? {}) as { readonly __scheduled?: boolean; readonly payload?: unknown };
  if (raw.__scheduled === true) {
    return {
      traceId: IdFactory.trace(),
      tenantId: 'SYSTEM',
      idempotencyKey: `sched_${job.name}_${String(job.id ?? IdFactory.trace())}`.slice(0, 128),
      deliveryId: buildFreshDeliveryId(),
      triggerSource: 'schedule',
      enqueuedAt: new Date(job.timestamp || Date.now()).toISOString(),
      payload: raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {},
    };
  }

  throw AppError.of({
    code: 'JOB_ENVELOPE_INVALID',
    httpStatus: 422,
    message: '任务信封缺少新身份字段，拒绝按旧规则消费',
    retryable: false,
  });
}

/** 坏信封入 DLQ 时仍须满足 JobEnvelopeSchema，能读则读，否则填 invalid_ 占位 */
export function buildDegradedEnvelope(job: Job): JobEnvelope<Record<string, unknown>> {
  const raw = (job.data ?? {}) as Record<string, unknown>;
  const fallbackId = `invalid_${String(job.id ?? IdFactory.trace())}`.slice(0, 128);
  const traceId =
    typeof raw.traceId === 'string' && raw.traceId.length >= 8 ? raw.traceId.slice(0, 128) : fallbackId.padEnd(8, '0');
  const tenantId =
    raw.tenantId === 'SYSTEM' || (typeof raw.tenantId === 'string' && raw.tenantId.length >= 8 && raw.tenantId.length <= 64)
      ? (raw.tenantId as TenantId | 'SYSTEM')
      : 'SYSTEM';
  return {
    traceId: traceId as TraceId,
    tenantId,
    idempotencyKey:
      typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.trim()
        ? raw.idempotencyKey.slice(0, 128)
        : fallbackId,
    deliveryId:
      typeof raw.deliveryId === 'string' && raw.deliveryId.trim() ? raw.deliveryId.slice(0, 128) : fallbackId,
    triggerSource: 'event',
    enqueuedAt: new Date(job.timestamp || Date.now()).toISOString(),
    payload: raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {},
  };
}
