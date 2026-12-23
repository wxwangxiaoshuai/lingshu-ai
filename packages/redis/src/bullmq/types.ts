import { createHash } from 'node:crypto';
import type { Queue } from 'bullmq';
import type {
  JobControlPort,
  JobDlqQueueName,
  JobEnvelope,
  JobQueueName,
  JobQueuePort,
  Logger,
} from '@lingshu/shared';

/** BullMQ Redis 键统一前缀（所有队列/调度器/DLQ 键均归属此命名空间） */
export const BULLMQ_DEFAULT_PREFIX = 'ls:bullmq';

/** 各业务队列默认锁定超时（毫秒） */
export const BULLMQ_QUEUE_LOCK_DURATION_MS: Record<JobQueueName, number> = {
  system_maintenance: 120_000,
  async_workload: 300_000,
  viral_media_render: 600_000,
  wecom_realtime: 120_000,
  wecom_welcome: 60_000,
};

/**
 * BullMQ 禁止 jobId 含冒号 `:`，且历史保留窗口内重复 jobId 会被静默忽略。
 * - 短且纯安全字符（`[A-Za-z0-9_-]` 且长度 <= 96）直接复用，便于排障定位；
 * - 含非法字符或超长时采用 `safePrefix(48) + '_' + sha256(rawKey).slice(0, 16)` 彻底避免截断或转义碰撞。
 */
export function sanitizeBullMqJobId(rawKey: string): string {
  if (/^[A-Za-z0-9_-]{1,96}$/.test(rawKey)) {
    return rawKey;
  }
  const safePrefix = rawKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'job';
  const digest = createHash('sha256').update(rawKey).digest('hex').slice(0, 16);
  return `${safePrefix}_${digest}`;
}

export interface JobHandlerContext<TPayload = Record<string, unknown>> {
  readonly jobId: string;
  readonly jobName: string;
  readonly queueName: JobQueueName;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly envelope: JobEnvelope<TPayload>;
  readonly logger: Logger;
}

export type JobHandler<TPayload = Record<string, unknown>> = (
  ctx: JobHandlerContext<TPayload>,
) => Promise<unknown>;

export interface CreateBullMqQueueRegistryOptions {
  readonly redisUrl: string;
  readonly logger: Logger;
  /** 仅允许用于集成测试隔离，必须以 `ls:bullmq` 开头，默认 `ls:bullmq` */
  readonly prefix?: string;
  readonly defaultAttempts?: number;
  readonly defaultBackoffDelayMs?: number;
}

export interface BullMqQueueRegistry extends JobQueuePort, JobControlPort {
  readonly prefix: string;
  getQueue(queueName: JobQueueName): Queue;
  getDlqQueue(dlqQueueName: JobDlqQueueName): Queue;
  /** 仅探活 Queue 组共用的非阻塞 Redis 连接，绝不触碰 Worker 阻塞连接 */
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export interface BullMqWorkerSpec {
  readonly queueName: JobQueueName;
  readonly concurrency: number;
  readonly lockDurationMs?: number;
  readonly handlers: ReadonlyMap<string, JobHandler>;
}

export interface CreateBullMqWorkerHostOptions {
  readonly redisUrl: string;
  readonly queueRegistry: BullMqQueueRegistry;
  readonly logger: Logger;
  readonly workers: readonly BullMqWorkerSpec[];
}

export interface BullMqWorkerHost {
  start(): Promise<void>;
  isRunning(): boolean;
  close(): Promise<void>;
}
