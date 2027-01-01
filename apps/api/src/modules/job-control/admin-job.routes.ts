import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  BatchReplayDlqBodySchema,
  JobDlqQueueNameSchema,
  JobQueueNameSchema,
  ListDlqJobsQuerySchema,
  ListJobsQuerySchema,
  MaintenanceJobNameSchema,
  PagedResult,
  TriggerMaintenanceJobBodySchema,
  type DlqBatchReplayItemDto,
  type JobControlPort,
  type JobDlqQueueName,
  type JobQueueName,
  type MaintenanceJobName,
} from '@lingshu/shared';
import { auditRepository, withPlatformAdminTransaction, type LingShuDb } from '@lingshu/db';
import { PLATFORM_TENANT_ID, type Logger, type TraceId, type UserId } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';

function parseQueueNameOr404(raw: unknown): JobQueueName {
  const parsed = JobQueueNameSchema.safeParse(raw);
  if (!parsed.success) {
    throw AppError.of({
      code: 'JOB_QUEUE_NOT_FOUND',
      httpStatus: 404,
      message: `未注册的业务队列: ${String(raw)}`,
    });
  }
  return parsed.data;
}

function parseDlqQueueNameOr404(raw: unknown): JobDlqQueueName {
  const parsed = JobDlqQueueNameSchema.safeParse(raw);
  if (!parsed.success) {
    throw AppError.of({
      code: 'JOB_QUEUE_NOT_FOUND',
      httpStatus: 404,
      message: `未注册的死信队列: ${String(raw)}`,
    });
  }
  return parsed.data;
}

function parseMaintenanceJobNameOr404(raw: unknown): MaintenanceJobName {
  const parsed = MaintenanceJobNameSchema.safeParse(raw);
  if (!parsed.success) {
    throw AppError.of({
      code: 'JOB_SCHEDULER_NOT_FOUND',
      httpStatus: 404,
      message: `未注册的周期守护任务: ${String(raw)}`,
    });
  }
  return parsed.data;
}

const JobIdParamSchema = z.object({
  jobId: z.string().trim().min(1).max(128),
});

/**
 * 管理端「任务与队列」后端控制面路由（挂在 /api/v1/admin 下，共 12 个端点）：
 * - 全部路径参数强制白名单校验，严禁在 Redis 凭空创建未登记队列；
 * - 严格按 admin.jobs.read / admin.jobs.manage RBAC 拦截，商家 Token 恒返回 403。
 */
export function registerAdminJobRoutes(
  app: FastifyInstance,
  deps: {
    readonly jobControl: JobControlPort;
    readonly guards: AuthGuards;
    readonly db?: LingShuDb;
    readonly logger?: Logger;
  },
): void {
  const readGuard = [deps.guards.requireAdminAuth({ permission: 'admin.jobs.read' })];
  const manageGuard = [deps.guards.requireAdminAuth({ permission: 'admin.jobs.manage' })];

  app.get('/jobs/queues', { preHandler: readGuard }, async (req) => {
    const overviews = await deps.jobControl.listQueueOverviews();
    return ApiResult.ok(overviews, req.traceId);
  });

  app.post('/jobs/queues/:queueName/pause', { preHandler: manageGuard }, async (req) => {
    const queueName = parseQueueNameOr404((req.params as { queueName?: string }).queueName);
    await deps.jobControl.pauseQueue(queueName);
    await appendJobAudit(deps, req, 'admin.jobs.queue.paused', queueName, { queueName });
    return ApiResult.ok({ queueName, paused: true }, req.traceId);
  });

  app.post('/jobs/queues/:queueName/resume', { preHandler: manageGuard }, async (req) => {
    const queueName = parseQueueNameOr404((req.params as { queueName?: string }).queueName);
    await deps.jobControl.resumeQueue(queueName);
    await appendJobAudit(deps, req, 'admin.jobs.queue.resumed', queueName, { queueName });
    return ApiResult.ok({ queueName, paused: false }, req.traceId);
  });

  app.get('/jobs/schedulers', { preHandler: readGuard }, async (req) => {
    const schedulers = await deps.jobControl.listSchedulers();
    return ApiResult.ok(schedulers, req.traceId);
  });

  app.post('/jobs/schedulers/:jobName/trigger', { preHandler: manageGuard }, async (req) => {
    const jobName = parseMaintenanceJobNameOr404((req.params as { jobName?: string }).jobName);
    const body = TriggerMaintenanceJobBodySchema.parse(req.body ?? {});
    const triggered = await deps.jobControl.triggerMaintenanceJob(jobName, {
      traceId: req.traceId,
      triggeredBy: req.tenantContext!.userId,
      payload: body,
    });
    await appendJobAudit(deps, req, 'admin.jobs.scheduler.triggered', jobName, {
      jobName,
      jobId: triggered.jobId,
      queueName: triggered.queueName,
    });
    return ApiResult.ok(
      {
        jobId: triggered.jobId,
        queueName: triggered.queueName,
        jobName,
        traceId: req.traceId,
      },
      req.traceId,
    );
  });

  app.get('/jobs/queues/:queueName/jobs', { preHandler: readGuard }, async (req) => {
    const queueName = parseQueueNameOr404((req.params as { queueName?: string }).queueName);
    const query = ListJobsQuerySchema.parse(req.query);
    const { items, total } = await deps.jobControl.listJobs(queueName, query);
    return ApiResult.ok(
      PagedResult.of(items, { page: query.page, pageSize: query.pageSize, total }),
      req.traceId,
    );
  });

  app.get('/jobs/queues/:queueName/jobs/:jobId', { preHandler: readGuard }, async (req) => {
    const params = req.params as { queueName?: string; jobId?: string };
    const queueName = parseQueueNameOr404(params.queueName);
    const { jobId } = JobIdParamSchema.parse({ jobId: params.jobId });
    const detail = await deps.jobControl.getJobDetail(queueName, jobId);
    if (!detail) {
      throw AppError.of({
        code: 'JOB_NOT_FOUND',
        httpStatus: 404,
        message: `任务不存在: ${jobId}`,
      });
    }
    return ApiResult.ok(detail, req.traceId);
  });

  app.post('/jobs/queues/:queueName/jobs/:jobId/retry', { preHandler: manageGuard }, async (req) => {
    const params = req.params as { queueName?: string; jobId?: string };
    const queueName = parseQueueNameOr404(params.queueName);
    const { jobId } = JobIdParamSchema.parse({ jobId: params.jobId });
    await deps.jobControl.retryFailedJob(queueName, jobId);
    await appendJobAudit(deps, req, 'admin.jobs.job.retried', jobId, { queueName, jobId });
    return ApiResult.ok({ queueName, jobId, retried: true }, req.traceId);
  });

  app.get('/jobs/dlq', { preHandler: readGuard }, async (req) => {
    const query = ListDlqJobsQuerySchema.parse(req.query);
    const { items, total } = await deps.jobControl.listDlqJobs(query);
    return ApiResult.ok(
      PagedResult.of(items, { page: query.page, pageSize: query.pageSize, total }),
      req.traceId,
    );
  });

  app.post('/jobs/dlq/:dlqQueueName/:jobId/replay', { preHandler: manageGuard }, async (req) => {
    const params = req.params as { dlqQueueName?: string; jobId?: string };
    const dlqQueueName = parseDlqQueueNameOr404(params.dlqQueueName);
    const { jobId } = JobIdParamSchema.parse({ jobId: params.jobId });
    const replayed = await deps.jobControl.replayDlqJob(dlqQueueName, jobId, {
      traceId: req.traceId,
      triggeredBy: req.tenantContext!.userId,
    });
    await appendJobAudit(deps, req, 'admin.jobs.dlq.replayed', jobId, { queueName: dlqQueueName, succeeded: 1, failed: 0 });
    return ApiResult.ok(
      {
        dlqJobId: jobId,
        replayedJobId: replayed.replayedJobId,
        targetQueue: replayed.targetQueue,
        traceId: req.traceId,
      },
      req.traceId,
    );
  });

  app.post('/jobs/dlq/:dlqQueueName/replay-batch', { preHandler: manageGuard }, async (req) => {
    const dlqQueueName = parseDlqQueueNameOr404(
      (req.params as { dlqQueueName?: string }).dlqQueueName,
    );
    const body = BatchReplayDlqBodySchema.parse(req.body);
    const items: DlqBatchReplayItemDto[] = [];
    let succeeded = 0;
    let failed = 0;

    for (const jobId of body.jobIds) {
      try {
        const res = await deps.jobControl.replayDlqJob(dlqQueueName, jobId, {
          traceId: req.traceId,
          triggeredBy: req.tenantContext!.userId,
        });
        succeeded += 1;
        items.push({
          jobId,
          ok: true,
          replayedJobId: res.replayedJobId,
          targetQueue: res.targetQueue,
        });
      } catch (err) {
        failed += 1;
        items.push({
          jobId,
          ok: false,
          error: err instanceof Error ? err.message : '重放失败',
        });
      }
    }

    await appendJobAudit(deps, req, 'admin.jobs.dlq.replayed', dlqQueueName, {
      queueName: dlqQueueName,
      succeeded,
      failed,
    });
    return ApiResult.ok(
      {
        total: body.jobIds.length,
        succeeded,
        failed,
        items,
      },
      req.traceId,
    );
  });

  app.delete('/jobs/dlq/:dlqQueueName/:jobId', { preHandler: manageGuard }, async (req) => {
    const params = req.params as { dlqQueueName?: string; jobId?: string };
    const dlqQueueName = parseDlqQueueNameOr404(params.dlqQueueName);
    const { jobId } = JobIdParamSchema.parse({ jobId: params.jobId });
    await deps.jobControl.deleteDlqJob(dlqQueueName, jobId);
    await appendJobAudit(deps, req, 'admin.jobs.dlq.deleted', jobId, { queueName: dlqQueueName, jobId });
    return ApiResult.ok({ dlqQueueName, jobId, deleted: true }, req.traceId);
  });
}

async function appendJobAudit(
  deps: { readonly db?: LingShuDb; readonly logger?: Logger },
  req: { readonly traceId: string; readonly ip: string; readonly tenantContext?: { readonly userId: string } },
  action: string,
  targetId: string,
  afterSnapshot: Record<string, unknown>,
): Promise<void> {
  const actorUserId = req.tenantContext?.userId;
  if (!deps.db || !actorUserId) return;
  try {
    await withPlatformAdminTransaction(deps.db, (tx) =>
      auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: actorUserId as UserId,
        action,
        targetType: 'queue',
        targetId,
        traceId: req.traceId as TraceId,
        clientIp: req.ip,
        afterSnapshot,
      }),
    );
  } catch (err) {
    deps.logger?.error({ err, traceId: req.traceId, action, targetId }, '队列操作已生效，但审计写入失败');
    throw err;
  }
}
