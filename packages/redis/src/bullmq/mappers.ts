import type { Job } from 'bullmq';
import {
  JobEnvelopeSchema,
  type DlqJobDto,
  type DlqJobPayload,
  type JobDetailDto,
  type JobDlqQueueName,
  type JobEnvelope,
  type JobQueryState,
  type JobQueueName,
  type JobSummaryDto,
} from '@lingshu/shared';

function toIsoOrNull(ms?: number): string | null {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function extractJobEnvelope(data: unknown): JobEnvelope<unknown> | null {
  const parsed = JobEnvelopeSchema.safeParse(data);
  if (!parsed.success) return null;
  return parsed.data as JobEnvelope<unknown>;
}

export function toJobSummaryDto(
  queueName: JobQueueName,
  job: Job,
  state: JobQueryState,
): JobSummaryDto {
  const envelope = extractJobEnvelope(job.data);
  return {
    jobId: String(job.id ?? ''),
    queueName,
    jobName: job.name,
    state,
    traceId: envelope?.traceId ?? null,
    tenantId: envelope?.tenantId ?? null,
    idempotencyKey: envelope?.idempotencyKey ?? null,
    triggerSource: envelope?.triggerSource ?? null,
    attemptsMade: job.attemptsMade,
    maxAttempts: job.opts.attempts ?? 3,
    failedReason: job.failedReason ?? null,
    timestamp: toIsoOrNull(job.timestamp),
    processedOn: toIsoOrNull(job.processedOn),
    finishedOn: toIsoOrNull(job.finishedOn),
  };
}

export function toJobDetailDto(
  queueName: JobQueueName,
  job: Job,
  state: JobQueryState,
): JobDetailDto {
  const summary = toJobSummaryDto(queueName, job, state);
  return {
    ...summary,
    envelope: extractJobEnvelope(job.data),
    returnvalue: job.returnvalue ?? null,
    stacktrace: Array.isArray(job.stacktrace) ? job.stacktrace.slice(0, 10) : [],
  };
}

export function normalizeBullMqState(rawState: string): JobQueryState {
  if (
    rawState === 'waiting' ||
    rawState === 'active' ||
    rawState === 'delayed' ||
    rawState === 'completed' ||
    rawState === 'failed'
  ) {
    return rawState;
  }
  return 'waiting';
}

export function toDlqJobDto(dlqQueueName: JobDlqQueueName, job: Job): DlqJobDto {
  const data = job.data as DlqJobPayload;
  return {
    dlqJobId: String(job.id ?? ''),
    dlqQueueName,
    sourceQueue: data.sourceQueue,
    sourceJobName: data.sourceJobName,
    sourceJobId: data.sourceJobId,
    originalEnvelope: data.originalEnvelope,
    errorCode: data.errorCode,
    failedReason: data.failedReason,
    stacktrace: Array.isArray(data.stacktrace) ? data.stacktrace : [],
    retryable: Boolean(data.retryable),
    attemptsMade: Number(data.attemptsMade ?? 0),
    failedAt: data.failedAt,
  };
}
