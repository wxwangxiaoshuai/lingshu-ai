import { UnrecoverableError, Worker, type Job, type Queue } from 'bullmq';
import {
  AppError,
  JOB_QUEUE_TO_DLQ,
  type DlqJobPayload,
  type JobEnvelope,
  type JobQueueName,
  type Logger,
} from '@lingshu/shared';
import { createRedisClient, type RedisHandle } from '../client.js';
import { buildDegradedEnvelope, normalizeOrParseEnvelope } from './worker-envelope.js';
import {
  BULLMQ_QUEUE_LOCK_DURATION_MS,
  type BullMqWorkerHost,
  type CreateBullMqWorkerHostOptions,
  type JobHandler,
} from './types.js';

function sanitizeStackLines(err: unknown): string[] {
  if (!(err instanceof Error) || !err.stack) return [];
  return err.stack
    .split('\n')
    .slice(0, 10)
    .map((line) => line.replace(/(Bearer\s+|token=|password=|secret=)[^\s&,'"]+/gi, '$1[REDACTED]'));
}

async function moveToDlq(params: {
  readonly dlqQueue: Queue;
  readonly sourceQueue: JobQueueName;
  readonly job: Job;
  readonly envelope: JobEnvelope<unknown>;
  readonly err: unknown;
  readonly retryable: boolean;
  readonly logger: Logger;
}): Promise<void> {
  const appErr = params.err instanceof AppError ? params.err : null;
  const failedReason =
    params.err instanceof Error ? params.err.message : String(params.err ?? '未知异常');
  const dlqPayload: DlqJobPayload = {
    sourceQueue: params.sourceQueue,
    sourceJobName: params.job.name,
    sourceJobId: String(params.job.id ?? ''),
    originalEnvelope: params.envelope,
    errorCode: appErr?.code,
    failedReason,
    stacktrace: sanitizeStackLines(params.err),
    retryable: params.retryable,
    attemptsMade: params.job.attemptsMade + 1,
    failedAt: new Date().toISOString(),
  };

  await params.dlqQueue.add(`dlq.${params.job.name}`, dlqPayload, {
    removeOnComplete: false,
    removeOnFail: false,
  });

  params.logger.error(
    {
      sourceQueue: params.sourceQueue,
      jobId: params.job.id,
      jobName: params.job.name,
      traceId: params.envelope.traceId,
      tenantId: params.envelope.tenantId,
      idempotencyKey: params.envelope.idempotencyKey,
      errorCode: appErr?.code,
      retryable: params.retryable,
      failedReason,
    },
    '任务执行失败并已转入死信队列（DLQ）',
  );
}

/**
 * 统一消费包装器：
 * 1. 自动规范化或校验 JobEnvelope 并派生带 traceId/tenantId 的子 Logger；
 * 2. AppError(retryable=false) 立即入 DLQ 并抛 UnrecoverableError 终止无效重试；
 * 3. 可重试错误指数退避重试至上限后精确写入 DLQ 一次。
 */
export function buildBullMqProcessor(deps: {
  readonly queueName: JobQueueName;
  readonly handlers: ReadonlyMap<string, JobHandler>;
  readonly dlqQueue: Queue;
  readonly logger: Logger;
}) {
  return async (job: Job): Promise<unknown> => {
    const startedAt = Date.now();
    let envelope: JobEnvelope<Record<string, unknown>>;
    try {
      envelope = normalizeOrParseEnvelope(job);
    } catch (err) {
      const degraded = buildDegradedEnvelope(job);
      await moveToDlq({
        dlqQueue: deps.dlqQueue,
        sourceQueue: deps.queueName,
        job,
        envelope: degraded,
        err,
        retryable: false,
        logger: deps.logger,
      });
      throw new UnrecoverableError(err instanceof Error ? err.message : '任务信封无效');
    }
    const jobLogger = deps.logger.child({
      queueName: deps.queueName,
      jobId: job.id,
      jobName: job.name,
      traceId: envelope.traceId,
      tenantId: envelope.tenantId,
      idempotencyKey: envelope.idempotencyKey,
      triggerSource: envelope.triggerSource,
    });

    const handler = deps.handlers.get(job.name);
    if (!handler) {
      const notFoundErr = AppError.of({
        code: 'JOB_NOT_FOUND',
        httpStatus: 404,
        message: `未注册任务处理器: ${job.name}`,
        retryable: false,
      });
      await moveToDlq({
        dlqQueue: deps.dlqQueue,
        sourceQueue: deps.queueName,
        job,
        envelope,
        err: notFoundErr,
        retryable: false,
        logger: jobLogger,
      });
      throw new UnrecoverableError(notFoundErr.message);
    }

    const maxAttempts = job.opts.attempts ?? 3;
    const currentAttempt = job.attemptsMade + 1;
    jobLogger.info({ attempt: currentAttempt, maxAttempts }, '开始执行异步任务');

    try {
      const result = await handler({
        jobId: String(job.id ?? ''),
        jobName: job.name,
        queueName: deps.queueName,
        attempt: currentAttempt,
        maxAttempts,
        envelope,
        logger: jobLogger,
      });
      jobLogger.info({ durationMs: Date.now() - startedAt }, '异步任务执行成功');
      return result;
    } catch (err) {
      const isNonRetryable = err instanceof AppError && err.retryable === false;
      const isFinalAttempt = currentAttempt >= maxAttempts;

      if (isNonRetryable) {
        await moveToDlq({
          dlqQueue: deps.dlqQueue,
          sourceQueue: deps.queueName,
          job,
          envelope,
          err,
          retryable: false,
          logger: jobLogger,
        });
        throw new UnrecoverableError(err.message);
      }

      if (isFinalAttempt) {
        await moveToDlq({
          dlqQueue: deps.dlqQueue,
          sourceQueue: deps.queueName,
          job,
          envelope,
          err,
          retryable: true,
          logger: jobLogger,
        });
      } else {
        jobLogger.warn(
          { err, attempt: currentAttempt, maxAttempts, durationMs: Date.now() - startedAt },
          '异步任务执行失败，将按指数退避重试',
        );
      }
      throw err;
    }
  };
}

/**
 * 灵枢 AI BullMQ Worker 宿主：
 * 为每个业务队列 Worker 独占 1 个独立的 `purpose: 'bullmq'` Redis 连接，
 * 彻底隔离阻塞消费命令与 Queue 入队 / `/readyz` 健康探针。
 */
export function createBullMqWorkerHost(opts: CreateBullMqWorkerHostOptions): BullMqWorkerHost {
  const entries: Array<{ readonly worker: Worker; readonly redis: RedisHandle }> = [];

  for (const spec of opts.workers) {
    const redis = createRedisClient({
      url: opts.redisUrl,
      purpose: 'bullmq',
      logger: opts.logger,
    });
    const dlqQueue = opts.queueRegistry.getDlqQueue(JOB_QUEUE_TO_DLQ[spec.queueName]);
    const processor = buildBullMqProcessor({
      queueName: spec.queueName,
      handlers: spec.handlers,
      dlqQueue,
      logger: opts.logger,
    });

    const worker = new Worker(spec.queueName, processor, {
      connection: redis.client,
      prefix: opts.queueRegistry.prefix,
      concurrency: spec.concurrency,
      lockDuration: spec.lockDurationMs ?? BULLMQ_QUEUE_LOCK_DURATION_MS[spec.queueName],
      autorun: false,
    });

    worker.on('error', (err) => {
      opts.logger.error({ err, queueName: spec.queueName }, 'BullMQ Worker 运行时异常');
    });

    entries.push({ worker, redis });
  }

  let started = false;
  let closing = false;

  return {
    async start() {
      if (started) return;
      started = true;
      for (const { worker } of entries) {
        // worker.run() 在 Worker 关闭时才 resolve，必须后台触发并等待就绪
        void worker.run().catch((err) => {
          if (!closing) {
            opts.logger.error({ err, queueName: worker.name }, 'BullMQ Worker 主循环异常退出');
          }
        });
      }
      await Promise.all(entries.map(({ worker }) => worker.waitUntilReady()));
    },

    isRunning() {
      if (!started || closing || entries.length === 0) return false;
      return entries.every(({ worker }) => worker.isRunning());
    },

    async close() {
      if (closing) return;
      closing = true;
      // 先停止拉取新任务并等待在途任务完成，再关闭各自独占的 Redis 连接
      await Promise.all(entries.map(({ worker }) => worker.close()));
      await Promise.all(entries.map(({ redis }) => redis.close()));
    },
  };
}
