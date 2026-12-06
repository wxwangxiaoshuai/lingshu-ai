# 981 供评审的代码设计（Code Design Appendix）

> 返回主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码、未运行测试）

本文按模块给出决定正确性的核心类型签名、抽象契约与关键分支骨架，供方案评审阶段直接核对架构边界、异常分级、DLQ 事务性与优雅停机语义。外围 Zod 样板、DTO 映射与重复 CRUD 已省略。

---

## 1. `@lingshu/shared/src/jobs.ts`（新增 · 队列与任务契约 SSOT）

**审查重点**：
- 队列名是否严格不含 `:`（BullMQ 硬限制）？
- `tenantId` 是否强制显式传递（系统级跨租户任务显式填 `'SYSTEM'`，严禁静默留空）？
- 9 个 Wave 1 守护任务元数据是否收口为单一事实来源，供 `apps/job-worker` 注册 Cron 与 `apps/api` 控制面展示复用？

```ts
// 设计示意：packages/shared/src/jobs.ts
import { z } from 'zod';
import type { ErrorCode } from './errors.js';
import type { TenantId, TraceId } from './ids.js';

export const JOB_QUEUES = {
  SYSTEM_MAINTENANCE: 'system_maintenance',
  ASYNC_WORKLOAD: 'async_workload',
} as const;

export type JobQueueName = (typeof JOB_QUEUES)[keyof typeof JOB_QUEUES];

export const JOB_DLQ_QUEUES = {
  SYSTEM_MAINTENANCE_DLQ: 'system_maintenance_dlq',
  ASYNC_WORKLOAD_DLQ: 'async_workload_dlq',
} as const;

export type JobDlqQueueName = (typeof JOB_DLQ_QUEUES)[keyof typeof JOB_DLQ_QUEUES];

export const JOB_QUEUE_TO_DLQ: Record<JobQueueName, JobDlqQueueName> = {
  system_maintenance: 'system_maintenance_dlq',
  async_workload: 'async_workload_dlq',
};

export const MAINTENANCE_JOB_NAMES = {
  ORDER_TIMEOUT_SWEEP: 'order.timeout-sweep',
  CREDIT_HOLD_EXPIRY: 'credit.hold-expiry',
  CREDIT_BUCKET_EXPIRY: 'credit.bucket-expiry',
  CREDIT_RECONCILIATION: 'credit.reconciliation',
  SUBSCRIPTION_MONTHLY_GRANT: 'subscription.monthly-grant',
  SUBSCRIPTION_CREDIT_CARRYOVER: 'subscription.credit-carryover',
  SUBSCRIPTION_DOWNGRADE_SWITCH: 'subscription.downgrade-switch',
  SUBSCRIPTION_LIFECYCLE_EXPIRY: 'subscription.lifecycle-expiry',
  STORAGE_ORPHAN_SWEEP: 'storage.orphan-sweep',
} as const;

export type MaintenanceJobName =
  (typeof MAINTENANCE_JOB_NAMES)[keyof typeof MAINTENANCE_JOB_NAMES];

export const JobTriggerSourceSchema = z.enum(['schedule', 'manual', 'event', 'dlq_replay']);
export type JobTriggerSource = z.infer<typeof JobTriggerSourceSchema>;

/** 所有进入 BullMQ 的任务必须包裹统一信封，严禁裸塞业务载荷 */
export const JobEnvelopeSchema = z.object({
  traceId: z.string().min(8).max(128),
  tenantId: z.union([z.literal('SYSTEM'), z.string().min(8).max(64)]),
  idempotencyKey: z.string().min(1).max(128),
  triggerSource: JobTriggerSourceSchema,
  triggeredBy: z.string().min(1).max(64).optional(),
  enqueuedAt: z.string().datetime(),
  payload: z.unknown(),
});

export interface JobEnvelope<TPayload = Record<string, unknown>> {
  readonly traceId: TraceId;
  readonly tenantId: TenantId | 'SYSTEM';
  readonly idempotencyKey: string;
  readonly triggerSource: JobTriggerSource;
  readonly triggeredBy?: string;
  readonly enqueuedAt: string;
  readonly payload: TPayload;
}

export interface EnqueueJobOptions {
  readonly delayMs?: number;
  readonly priority?: number;
  readonly attempts?: number;
  readonly backoffDelayMs?: number;
}

export interface JobQueuePort {
  enqueue<TPayload>(
    queueName: JobQueueName,
    jobName: string,
    envelope: Omit<JobEnvelope<TPayload>, 'enqueuedAt'> & { readonly enqueuedAt?: string },
    opts?: EnqueueJobOptions,
  ): Promise<{ readonly jobId: string; readonly queueName: JobQueueName }>;

  upsertScheduler<TPayload>(
    queueName: JobQueueName,
    scheduler: {
      readonly schedulerId: string;
      readonly jobName: string;
      readonly pattern: string;
      readonly tz: string;
      readonly payload: TPayload;
    },
  ): Promise<void>;
}

/** 供 apps/api 管理端控制面消费，不暴露 BullMQ 内部类型 */
export interface JobControlPort {
  listQueueOverviews(): Promise<QueueOverviewDto[]>;
  pauseQueue(queueName: JobQueueName): Promise<void>;
  resumeQueue(queueName: JobQueueName): Promise<void>;
  listSchedulers(): Promise<JobSchedulerDto[]>;
  triggerMaintenanceJob(
    jobName: MaintenanceJobName,
    input: {
      readonly traceId: TraceId;
      readonly triggeredBy: string;
      readonly payload?: Record<string, unknown>;
    },
  ): Promise<{ readonly jobId: string; readonly queueName: JobQueueName }>;
  listJobs(
    queueName: JobQueueName,
    query: { readonly state: JobQueryState; readonly page: number; readonly pageSize: number },
  ): Promise<{ readonly items: JobSummaryDto[]; readonly total: number }>;
  getJobDetail(queueName: JobQueueName, jobId: string): Promise<JobDetailDto | null>;
  retryFailedJob(queueName: JobQueueName, jobId: string): Promise<void>;
  listDlqJobs(query: {
    readonly sourceQueue?: JobQueueName;
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{ readonly items: DlqJobDto[]; readonly total: number }>;
  replayDlqJob(
    dlqQueueName: JobDlqQueueName,
    dlqJobId: string,
    actor: { readonly traceId: TraceId; readonly triggeredBy: string },
  ): Promise<{ readonly replayedJobId: string; readonly targetQueue: JobQueueName }>;
  deleteDlqJob(dlqQueueName: JobDlqQueueName, dlqJobId: string): Promise<void>;
}
```

---

## 2. `@lingshu/redis/src/bullmq/worker-host.ts`（新增 · 重试分级与 DLQ 搬运）

**审查重点**：
- `AppError(retryable: false)` 是否确保**绝不重试**、立即入 DLQ 并抛 `UnrecoverableError`？
- `retryable: true` 或未知错误是否在**最后一次重试失败**时精确写入 DLQ 一次（不会每次重试都重复写 DLQ）？
- `sanitizeJobId` 是否彻底消除 BullMQ 禁止的 `:` 字符且保持碰撞极低？

```ts
// 设计示意：packages/redis/src/bullmq/worker-host.ts
import { UnrecoverableError, Worker, type Job, type Queue } from 'bullmq';
import {
  AppError,
  IdFactory,
  JOB_QUEUE_TO_DLQ,
  JobEnvelopeSchema,
  type JobEnvelope,
  type JobQueueName,
  type Logger,
  type TraceId,
} from '@lingshu/shared';

/**
 * BullMQ 禁止 jobId 含冒号，且历史保留窗口内重复 jobId 会被静默忽略。
 * - 短且纯安全字符（[A-Za-z0-9_-] 且 <= 96）直接复用，便于排障定位；
 * - 含非法字符或超长时使用 safePrefix(48) + '_' + sha256(rawKey).slice(0, 16) 彻底避免截断/转义碰撞。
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
  const rawStack = params.err instanceof Error && params.err.stack ? params.err.stack.split('\n').slice(0, 10) : [];

  await params.dlqQueue.add(
    `dlq.${params.job.name}`,
    {
      sourceQueue: params.sourceQueue,
      sourceJobName: params.job.name,
      sourceJobId: String(params.job.id ?? ''),
      originalEnvelope: params.envelope,
      errorCode: appErr?.code,
      failedReason,
      stacktrace: rawStack,
      retryable: params.retryable,
      attemptsMade: params.job.attemptsMade + 1,
      failedAt: new Date().toISOString(),
    },
    {
      // 保留完整死信现场，不自动清理
      removeOnComplete: false,
      removeOnFail: false,
    },
  );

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
    },
    '任务执行失败并已转入死信队列（DLQ）',
  );
}

/**
 * 统一消费包装器：
 * 1. Cron Scheduler 触发时自动补齐当次 traceId/idempotencyKey 信封；
 * 2. 强制按 AppError.retryable 决定退避重试或立即入 DLQ；
 * 3. 全链路结构化日志记录开始/耗时/异常。
 */
export function buildBullMqProcessor(deps: {
  readonly queueName: JobQueueName;
  readonly handlers: ReadonlyMap<string, JobHandler>;
  readonly dlqQueue: Queue;
  readonly logger: Logger;
}) {
  return async (job: Job): Promise<unknown> => {
    const startedAt = Date.now();
    const envelope = normalizeOrParseEnvelope(job);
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
```

> **DLQ 查询与重放不变量**（`queue-registry.ts`）：
> 1. `listDlqJobs` 统一读取 `dlqQueue.getWaiting(start, end)` 与 `getWaitingCount()`（因无 Worker 消费，DLQ 记录固定处于 `waiting` 态）；
> 2. `replayDlqJob` 强制生成带唯一标识的新幂等键 `replay_${dlqJobId}_${IdFactory.trace()}`，先 `targetQueue.add(...)` 确认写入 Redis 成功后再调用 `dlqJob.remove()`，严禁先删后加；
> 3. `getWorkersCount()` 捕获云 Redis 禁用 `CLIENT LIST` 异常并优雅降级返回 `null`。

---

## 3. `@lingshu/core-domains` 关键下沉与补锁示意

**审查重点**：
- `storage-orphan-sweep.job.ts` 补齐 `DistributedLockPort`（`scope: 'system', resource: 'storage:orphan_sweep'`），与 994/984 保持一致；
- `subscription` 下沉仅携带 `syncTenantEntitlementsInTx` + `TenantEntitlementPort`，不反向依赖 `store`/`team`/`catalog-pricing`。

```ts
// 设计示意：packages/core-domains/src/file/storage-orphan-sweep.job.ts（补齐系统级分布式锁）
export function createStorageOrphanSweepJob(deps: {
  readonly fileStore: FileStore;
  readonly storageRegistry: StorageProviderRegistry;
  readonly lock: DistributedLockPort;
  readonly logger: Logger;
  readonly now?: () => Date;
}): StorageOrphanSweepJob {
  return {
    async runOnce(opts = {}) {
      const traceId = opts.traceId ?? IdFactory.trace();
      const handle = await deps.lock.acquire({
        target: { scope: 'system', resource: 'storage:orphan_sweep' },
        ttlMs: 60_000,
        waitTimeoutMs: 0,
        traceId,
      });
      if (!handle) {
        return { skipped: true, expiredCount: 0, purgedCount: 0, failedCount: 0 };
      }
      try {
        // 既有事务外 deleteObject + 短事务更新状态逻辑不变
        // ...
      } finally {
        await handle.release().catch((err) => {
          deps.logger.warn({ err, traceId }, '孤儿文件清理任务释放系统锁异常');
        });
      }
    },
  };
}
```

---

## 4. `apps/job-worker/src/worker-app.ts`（新增 · 装配与优雅停机骨架）

**审查重点**：
- 启动期强制校验 `DATABASE_URL` / `REDIS_URL`（缺项直接抛出，严禁回退内存实现）；
- `/readyz` 在收到停机信号后立即返回 `503`，同时 `worker.close()` 等待在途任务完成，最后顺序释放 Redis 与 PG 连接池。

```ts
// 设计示意：apps/job-worker/src/worker-app.ts
export interface JobWorkerApp {
  readonly queueRegistry: BullMqQueueRegistry;
  readonly isReady: () => Promise<{ readonly ready: boolean; readonly checks: Record<string, boolean> }>;
  start(): Promise<void>;
  close(): Promise<void>;
}

export async function buildJobWorkerApp(opts: { readonly env: JobWorkerEnv }): Promise<JobWorkerApp> {
  // 1. 强制真实中间件（Fail-Fast）
  //    连接严格隔离：Queue 组共用 1 个非阻塞连接，每个 Worker 独占 1 个独立 purpose:'bullmq' 连接，严禁与 ping() 共用阻塞连接
  const dbPool = createDbPool({ connectionString: opts.env.DATABASE_URL, logger });
  const redisGeneral = createRedisClient({ url: opts.env.REDIS_URL, purpose: 'general', logger });
  const lock = createRedisLock({ redis: redisGeneral.client, logger });
  const queueRegistry = createBullMqQueueRegistry({ redisUrl: opts.env.REDIS_URL, logger });

  // 2. 装配 @lingshu/core-domains 四组守护任务（9 项，全部具备系统级非阻塞分布式锁）
  //    creditJobs (3) / subscriptionLifecycleJobs (4) / orderTimeoutSweepJob (1) / storageOrphanSweepJob (1)
  const maintenanceHandlers = new Map<string, JobHandler>([
    [MAINTENANCE_JOB_NAMES.ORDER_TIMEOUT_SWEEP, (ctx) => orderTimeoutSweepJob.sweepExpiredOrders(ctx.envelope.payload)],
    [MAINTENANCE_JOB_NAMES.CREDIT_HOLD_EXPIRY, (ctx) => creditJobs.holdExpirySweepJob.runOnce({ ...ctx.envelope.payload, traceId: ctx.envelope.traceId })],
    [MAINTENANCE_JOB_NAMES.CREDIT_BUCKET_EXPIRY, (ctx) => creditJobs.bucketExpirySweepJob.runOnce({ ...ctx.envelope.payload, traceId: ctx.envelope.traceId })],
    [MAINTENANCE_JOB_NAMES.CREDIT_RECONCILIATION, (ctx) => creditJobs.reconciliationJob.runOnce({ ...ctx.envelope.payload, traceId: ctx.envelope.traceId })],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_MONTHLY_GRANT, () => subscriptionLifecycleJobs.runMonthlyGrantJob()],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_CREDIT_CARRYOVER, () => subscriptionLifecycleJobs.runCreditCarryoverJob()],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_DOWNGRADE_SWITCH, () => subscriptionLifecycleJobs.runDowngradeSwitchJob()],
    [MAINTENANCE_JOB_NAMES.SUBSCRIPTION_LIFECYCLE_EXPIRY, () => subscriptionLifecycleJobs.runLifecycleExpiryJob()],
    [MAINTENANCE_JOB_NAMES.STORAGE_ORPHAN_SWEEP, (ctx) => storageOrphanSweepJob.runOnce({ ...ctx.envelope.payload, traceId: ctx.envelope.traceId })],
  ]);

  const workerHost = createBullMqWorkerHost({
    redisUrl: opts.env.REDIS_URL, // 内部为每个队列 Worker 独立 createRedisClient({ purpose: 'bullmq' })
    queueRegistry,
    logger,
    workers: [
      { queueName: JOB_QUEUES.SYSTEM_MAINTENANCE, concurrency: opts.env.JOB_MAINTENANCE_CONCURRENCY, handlers: maintenanceHandlers },
      { queueName: JOB_QUEUES.ASYNC_WORKLOAD, concurrency: 4, handlers: new Map() },
    ],
  });

  let shuttingDown = false;

  return {
    queueRegistry,
    async isReady() {
      if (shuttingDown) {
        return { ready: false, checks: { shuttingDown: false } };
      }
      // 仅探活非阻塞连接（PG + redisGeneral + queueRegistry 非阻塞连接），绝不碰 Worker 阻塞连接
      const [pgOk, redisGeneralOk, queueRedisOk] = await Promise.all([
        dbPool.ping(),
        redisGeneral.ping(),
        queueRegistry.ping(),
      ]);
      const workersRunning = workerHost.isRunning();
      return {
        ready: pgOk && redisGeneralOk && queueRedisOk && workersRunning,
        checks: { pg: pgOk, redisGeneral: redisGeneralOk, queueRedis: queueRedisOk, workers: workersRunning },
      };
    },
    async start() {
      if (opts.env.JOB_SCHEDULERS_ENABLED) {
        // 幂等注册 9 个东八区 Cron Job Schedulers
        for (const def of MAINTENANCE_JOB_DEFINITIONS) {
          await queueRegistry.upsertScheduler(JOB_QUEUES.SYSTEM_MAINTENANCE, {
            schedulerId: def.schedulerId,
            jobName: def.jobName,
            pattern: def.defaultCron,
            tz: 'Asia/Shanghai',
            payload: {},
          });
        }
      }
      await workerHost.start();
    },
    async close() {
      shuttingDown = true;
      // 严格停机顺序：停拉新任务并等在途完成（同时释放各 Worker 独占连接） -> 关 Queue -> 关 redisGeneral -> 关 PG
      await workerHost.close();
      await queueRegistry.close();
      await redisGeneral.close();
      await dbPool.close();
    },
  };
}
```
