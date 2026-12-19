import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import {
  AppError,
  IdFactory,
  JOB_DLQ_QUEUE_VALUES,
  JOB_DLQ_TO_QUEUE,
  JOB_QUEUE_DESCRIPTIONS,
  JOB_QUEUE_TO_DLQ,
  JOB_QUEUE_VALUES,
  JobEnvelopeSchema,
  MAINTENANCE_JOB_DEFINITIONS,
  buildFreshDeliveryId,
  type DlqJobDto,
  type DlqJobPayload,
  type EnqueueJobOptions,
  type JobDlqQueueName,
  type JobEnvelope,
  type JobQueueName,
  type JobSchedulerDto,
  type MaintenanceJobName,
  type QueueOverviewDto,
} from '@lingshu/shared';
import { createRedisClient } from '../client.js';
import {
  normalizeBullMqState,
  toDlqJobDto,
  toJobDetailDto,
  toJobSummaryDto,
} from './mappers.js';
import { buildBullMqJobId, fingerprintJobPayload } from './job-id.js';
import {
  BULLMQ_DEFAULT_PREFIX,
  type BullMqQueueRegistry,
  type CreateBullMqQueueRegistryOptions,
} from './types.js';

const MAINTENANCE_DEF_MAP = new Map(
  MAINTENANCE_JOB_DEFINITIONS.map((def) => [def.jobName, def] as const),
);

/**
 * 灵枢 AI BullMQ 队列注册表与控制面适配器：
 * - 所有 Queue 实例共用 1 条非阻塞 `purpose: 'bullmq'` Redis 连接，绝不与 Worker 阻塞连接混用；
 * - 统一实现 JobQueuePort（入队/调度注册）与 JobControlPort（运维观测/启停/重放/清理）。
 */
export function createBullMqQueueRegistry(
  opts: CreateBullMqQueueRegistryOptions,
): BullMqQueueRegistry {
  const prefix = opts.prefix ?? BULLMQ_DEFAULT_PREFIX;
  if (!prefix.startsWith(BULLMQ_DEFAULT_PREFIX)) {
    throw new Error(`BullMQ prefix 必须以 ${BULLMQ_DEFAULT_PREFIX} 开头，收到: ${prefix}`);
  }

  const defaultAttempts = opts.defaultAttempts ?? 3;
  const defaultBackoffDelayMs = opts.defaultBackoffDelayMs ?? 2_000;
  const redisHandle = createRedisClient({
    url: opts.redisUrl,
    purpose: 'bullmq',
    logger: opts.logger,
  });

  const queues = new Map<JobQueueName, Queue>();
  const dlqQueues = new Map<JobDlqQueueName, Queue>();

  for (const queueName of JOB_QUEUE_VALUES) {
    queues.set(
      queueName,
      new Queue(queueName, {
        connection: redisHandle.client,
        prefix,
        defaultJobOptions: {
          attempts: defaultAttempts,
          backoff: { type: 'exponential', delay: defaultBackoffDelayMs },
          removeOnComplete: { count: 500, age: 86_400 },
          removeOnFail: { count: 500, age: 604_800 },
        },
      }),
    );
  }

  for (const dlqQueueName of JOB_DLQ_QUEUE_VALUES) {
    dlqQueues.set(
      dlqQueueName,
      new Queue(dlqQueueName, {
        connection: redisHandle.client,
        prefix,
        defaultJobOptions: {
          removeOnComplete: false,
          removeOnFail: false,
        },
      }),
    );
  }

  function getQueue(queueName: JobQueueName): Queue {
    const queue = queues.get(queueName);
    if (!queue) {
      throw AppError.of({
        code: 'JOB_QUEUE_NOT_FOUND',
        httpStatus: 404,
        message: `未注册的业务队列: ${queueName}`,
      });
    }
    return queue;
  }

  function getDlqQueue(dlqQueueName: JobDlqQueueName): Queue {
    const queue = dlqQueues.get(dlqQueueName);
    if (!queue) {
      throw AppError.of({
        code: 'JOB_QUEUE_NOT_FOUND',
        httpStatus: 404,
        message: `未注册的死信队列: ${dlqQueueName}`,
      });
    }
    return queue;
  }

  function assertSameDelivery(
    existingData: unknown,
    businessKey: string,
    fingerprint: string,
    jobName: string,
  ): void {
    const existingEnvelope = JobEnvelopeSchema.parse(existingData);
    const existingFingerprint = fingerprintJobPayload(
      jobName,
      existingEnvelope.idempotencyKey,
      existingEnvelope.payload,
    );
    if (existingEnvelope.idempotencyKey !== businessKey || existingFingerprint !== fingerprint) {
      throw AppError.conflict('同一投递身份对应了不同的业务身份或关键参数', 'JOB_DELIVERY_CONFLICT');
    }
  }

  async function enqueue<TPayload>(
    queueName: JobQueueName,
    jobName: string,
    rawEnvelope: Omit<JobEnvelope<TPayload>, 'enqueuedAt'> & { readonly enqueuedAt?: string },
    enqueueOpts?: EnqueueJobOptions,
  ): Promise<{ readonly jobId: string; readonly queueName: JobQueueName; readonly deduplicated: boolean }> {
    const envelopeWithTs = {
      ...rawEnvelope,
      enqueuedAt: rawEnvelope.enqueuedAt ?? new Date().toISOString(),
    };
    const parsed = JobEnvelopeSchema.safeParse(envelopeWithTs);
    if (!parsed.success) {
      throw AppError.validation(
        { envelope: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) },
        '异步任务信封校验失败，必须包含 traceId / tenantId / idempotencyKey / deliveryId',
      );
    }

    const queue = getQueue(queueName);
    const businessKey = parsed.data.idempotencyKey;
    const fingerprint = fingerprintJobPayload(jobName, businessKey, parsed.data.payload);
    const jobId = buildBullMqJobId({
      tenantId: parsed.data.tenantId,
      jobName,
      deliveryId: parsed.data.deliveryId,
    });
    const existing = await queue.getJob(jobId);
    if (existing) {
      assertSameDelivery(existing.data, businessKey, fingerprint, jobName);
      opts.logger.info(
        {
          traceId: parsed.data.traceId,
          tenantId: parsed.data.tenantId,
          jobName,
          idempotencyKey: businessKey,
          deliveryId: parsed.data.deliveryId,
          deduplicated: true,
        },
        '异步任务投递命中同一投递身份，未新增队列记录',
      );
      return { jobId, queueName, deduplicated: true };
    }

    const backoffDelay = enqueueOpts?.backoffDelayMs ?? defaultBackoffDelayMs;
    // 同一链路可在同一毫秒发起多次投递，单独标记本次写入以识别赢家。
    const enqueueAttemptId = randomUUID();
    await queue.add(jobName, { ...parsed.data, enqueueAttemptId }, {
      jobId,
      delay: enqueueOpts?.delayMs,
      priority: enqueueOpts?.priority,
      attempts: enqueueOpts?.attempts ?? defaultAttempts,
      backoff: { type: 'exponential', delay: backoffDelay },
    });
    // 并发 add 可能撞上已有任务；BullMQ 会静默返回旧记录，必须事后按信封再比对一次
    const stored = await queue.getJob(jobId);
    if (stored) {
      assertSameDelivery(stored.data, businessKey, fingerprint, jobName);
      if (stored.data.enqueueAttemptId !== enqueueAttemptId) {
        return { jobId, queueName, deduplicated: true };
      }
    }
    opts.logger.info(
      {
        traceId: parsed.data.traceId,
        tenantId: parsed.data.tenantId,
        jobName,
        idempotencyKey: businessKey,
        deliveryId: parsed.data.deliveryId,
        deduplicated: false,
      },
      '异步任务已入队',
    );
    return { jobId, queueName, deduplicated: false };
  }

  async function safeWorkersCount(queue: Queue, queueName: JobQueueName): Promise<number | null> {
    try {
      return await queue.getWorkersCount();
    } catch (err) {
      opts.logger.warn({ err, queueName }, '获取队列 Worker 数量失败，已降级为 null');
      return null;
    }
  }

  return {
    prefix,
    getQueue,
    getDlqQueue,
    enqueue,

    async upsertScheduler(queueName, scheduler) {
      const queue = getQueue(queueName);
      await queue.upsertJobScheduler(
        scheduler.schedulerId,
        { pattern: scheduler.pattern, tz: scheduler.tz },
        {
          name: scheduler.jobName,
          data: { __scheduled: true, payload: scheduler.payload },
        },
      );
    },

    async listQueueOverviews(): Promise<QueueOverviewDto[]> {
      const result: QueueOverviewDto[] = [];
      for (const queueName of JOB_QUEUE_VALUES) {
        const queue = getQueue(queueName);
        const dlqQueueName = JOB_QUEUE_TO_DLQ[queueName];
        const dlqQueue = getDlqQueue(dlqQueueName);
        const [paused, counts, dlqCount, workerCount] = await Promise.all([
          queue.isPaused(),
          queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'),
          dlqQueue.getWaitingCount(),
          safeWorkersCount(queue, queueName),
        ]);
        result.push({
          queueName,
          dlqQueueName,
          description: JOB_QUEUE_DESCRIPTIONS[queueName],
          paused,
          counts: {
            waiting: counts.waiting ?? 0,
            active: counts.active ?? 0,
            delayed: counts.delayed ?? 0,
            completed: counts.completed ?? 0,
            failed: counts.failed ?? 0,
            dlq: dlqCount,
          },
          workerCount,
        });
      }
      return result;
    },

    async pauseQueue(queueName) {
      await getQueue(queueName).pause();
    },

    async resumeQueue(queueName) {
      await getQueue(queueName).resume();
    },

    async listSchedulers(): Promise<JobSchedulerDto[]> {
      const items: JobSchedulerDto[] = [];
      for (const queueName of JOB_QUEUE_VALUES) {
        const schedulers = await getQueue(queueName).getJobSchedulers(0, 200, true);
        for (const s of schedulers) {
          const def = MAINTENANCE_DEF_MAP.get(s.name as MaintenanceJobName);
          items.push({
            schedulerId: s.key,
            jobName: s.name,
            queueName,
            description: def?.description ?? s.name,
            pattern: s.pattern ?? '',
            tz: s.tz ?? 'Asia/Shanghai',
            nextRunAt: typeof s.next === 'number' ? new Date(s.next).toISOString() : null,
            iterationCount: s.iterationCount ?? 0,
          });
        }
      }
      return items;
    },

    async triggerMaintenanceJob(jobName, input) {
      const def = MAINTENANCE_DEF_MAP.get(jobName);
      if (!def) {
        throw AppError.of({
          code: 'JOB_SCHEDULER_NOT_FOUND',
          httpStatus: 404,
          message: `未注册的周期守护任务: ${jobName}`,
        });
      }
      // 每次手动触发都是新投递，避免历史保留窗口内同 jobId 被 BullMQ 静默忽略
      const unique = IdFactory.trace();
      return enqueue(def.queueName, jobName, {
        traceId: input.traceId,
        tenantId: 'SYSTEM',
        idempotencyKey: `manual:${jobName}:${unique}`.slice(0, 128),
        deliveryId: buildFreshDeliveryId(),
        triggerSource: 'manual',
        triggeredBy: input.triggeredBy,
        payload: input.payload ?? {},
      });
    },

    async listJobs(queueName, query) {
      const queue = getQueue(queueName);
      const start = (query.page - 1) * query.pageSize;
      const end = start + query.pageSize - 1;
      const [jobs, total] = await Promise.all([
        queue.getJobs([query.state], start, end, true),
        queue.getJobCountByTypes(query.state),
      ]);
      return {
        items: jobs.map((job) => toJobSummaryDto(queueName, job, query.state)),
        total,
      };
    },

    async getJobDetail(queueName, jobId) {
      const job = await getQueue(queueName).getJob(jobId);
      if (!job) return null;
      const rawState = await job.getState();
      return toJobDetailDto(queueName, job, normalizeBullMqState(rawState));
    },

    async retryFailedJob(queueName, jobId) {
      const job = await getQueue(queueName).getJob(jobId);
      if (!job) {
        throw AppError.of({ code: 'JOB_NOT_FOUND', httpStatus: 404, message: `任务不存在: ${jobId}` });
      }
      const state = await job.getState();
      if (state !== 'failed') {
        throw AppError.conflict(`仅 failed 状态任务支持重试，当前状态: ${state}`);
      }
      await job.retry('failed');
    },

    async listDlqJobs(query) {
      const targetDlqs: JobDlqQueueName[] = query.sourceQueue
        ? [JOB_QUEUE_TO_DLQ[query.sourceQueue]]
        : [...JOB_DLQ_QUEUE_VALUES];

      if (targetDlqs.length === 1) {
        const dlqName = targetDlqs[0]!;
        const dlqQueue = getDlqQueue(dlqName);
        const start = (query.page - 1) * query.pageSize;
        const end = start + query.pageSize - 1;
        // DLQ 无 Worker 消费，任务固定停留在 waiting 态
        const [jobs, total] = await Promise.all([
          dlqQueue.getWaiting(start, end),
          dlqQueue.getWaitingCount(),
        ]);
        return { items: jobs.map((job) => toDlqJobDto(dlqName, job)), total };
      }

      const allItems: DlqJobDto[] = [];
      let total = 0;
      for (const dlqName of targetDlqs) {
        const dlqQueue = getDlqQueue(dlqName);
        const [count, jobs] = await Promise.all([
          dlqQueue.getWaitingCount(),
          dlqQueue.getWaiting(0, 199),
        ]);
        total += count;
        for (const job of jobs) {
          allItems.push(toDlqJobDto(dlqName, job));
        }
      }
      allItems.sort((a, b) => (b.failedAt ?? '').localeCompare(a.failedAt ?? ''));
      const start = (query.page - 1) * query.pageSize;
      return { items: allItems.slice(start, start + query.pageSize), total };
    },

    async replayDlqJob(dlqQueueName, dlqJobId, actor) {
      const dlqQueue = getDlqQueue(dlqQueueName);
      const dlqJob = await dlqQueue.getJob(dlqJobId);
      if (!dlqJob) {
        throw AppError.of({
          code: 'JOB_NOT_FOUND',
          httpStatus: 404,
          message: `死信任务不存在: ${dlqJobId}`,
        });
      }

      const payload = dlqJob.data as Partial<DlqJobPayload> | null | undefined;
      if (payload?.errorCode === 'JOB_ENVELOPE_INVALID') {
        throw AppError.of({
          code: 'JOB_DLQ_REPLAY_FAILED',
          httpStatus: 422,
          message: `坏信封死信禁止重放: ${dlqJobId}`,
        });
      }
      const parsedOriginal = JobEnvelopeSchema.safeParse(payload?.originalEnvelope);
      if (
        !payload ||
        typeof payload.sourceJobName !== 'string' ||
        payload.sourceJobName.trim().length === 0 ||
        !parsedOriginal.success
      ) {
        throw AppError.of({
          code: 'JOB_DLQ_REPLAY_FAILED',
          httpStatus: 422,
          message: `死信任务载荷损坏，无法安全重放: ${dlqJobId}`,
        });
      }

      const targetQueue = payload.sourceQueue ?? JOB_DLQ_TO_QUEUE[dlqQueueName];
      const originalEnvelope = parsedOriginal.data as JobEnvelope<unknown>;

      // 严格先向目标队列入队成功，再移除 DLQ 记录，防止重放失败导致现场丢失
      let enqueued: { readonly jobId: string; readonly queueName: JobQueueName };
      try {
        enqueued = await enqueue(targetQueue, payload.sourceJobName, {
          traceId: actor.traceId,
          tenantId: originalEnvelope.tenantId,
          idempotencyKey: originalEnvelope.idempotencyKey,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'dlq_replay',
          triggeredBy: actor.triggeredBy,
          payload: originalEnvelope.payload,
        });
      } catch (err) {
        throw AppError.of({
          code: 'JOB_DLQ_REPLAY_FAILED',
          httpStatus: 500,
          message: `死信任务重放投递目标队列失败: ${dlqJobId}`,
          retryable: true,
          detail: err,
        });
      }

      try {
        await dlqJob.remove();
      } catch (err) {
        opts.logger.warn(
          { err, dlqQueueName, dlqJobId, replayedJobId: enqueued.jobId },
          'DLQ 重放已入队成功，但移除原死信记录失败',
        );
      }

      return { replayedJobId: enqueued.jobId, targetQueue };
    },

    async deleteDlqJob(dlqQueueName, dlqJobId) {
      const dlqJob = await getDlqQueue(dlqQueueName).getJob(dlqJobId);
      if (!dlqJob) {
        throw AppError.of({
          code: 'JOB_NOT_FOUND',
          httpStatus: 404,
          message: `死信任务不存在: ${dlqJobId}`,
        });
      }
      await dlqJob.remove();
    },

    async ping() {
      return redisHandle.ping();
    },

    async close() {
      await Promise.all([
        ...[...queues.values()].map((q) => q.close()),
        ...[...dlqQueues.values()].map((q) => q.close()),
      ]);
      await redisHandle.close();
    },
  };
}
