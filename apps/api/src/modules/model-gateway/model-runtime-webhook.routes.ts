import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ASYNC_WORKLOAD_JOB_NAMES,
  ApiResult,
  AppError,
  JOB_QUEUES,
  buildFreshDeliveryId,
  ModelAsyncJobIdSchema,
  type JobQueuePort,
  type TenantId,
} from '@lingshu/shared';
import {
  modelAsyncJobRepository,
  modelProviderRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';

const WebhookParamsSchema = z.object({
  providerCode: z.string().trim().min(1).max(64),
  jobId: ModelAsyncJobIdSchema,
});

const WebhookQuerySchema = z.object({
  token: z.string().trim().min(16).max(256),
});

function verifyCallbackTokenHash(rawToken: string, expectedHashHex: string): boolean {
  const actualHashHex = createHash('sha256').update(rawToken).digest('hex');
  const a = Buffer.from(actualHashHex, 'utf8');
  const b = Buffer.from(expectedHashHex, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

/**
 * 范式 B 异步模型作业零信任 Webhook 唤醒端点（挂入 /api/v1/webhooks）：
 * - BR-04：校验 callbackToken SHA-256 哈希 + providerCode 归属通过后，仅向 ASYNC_WORKLOAD 投递高优查单任务；
 * - 严禁直接依据 Webhook 请求体内容修改作业状态、写入成品 URL 或触发资金结算。
 */
export function registerModelRuntimeWebhookRoutes(
  app: FastifyInstance,
  deps: {
    readonly db: LingShuDb;
    readonly jobQueuePort?: JobQueuePort;
  },
): void {
  app.post('/model-runtime/:providerCode/:jobId', async (req) => {
    const { providerCode, jobId } = WebhookParamsSchema.parse(req.params);
    const parsedQuery = WebhookQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      throw AppError.unauthorized('缺少或无效的回调令牌');
    }

    const found = await withPlatformAdminTransaction(deps.db, async (tx) => {
      const job = await modelAsyncJobRepository.findByIdPlatform(tx, jobId);
      if (!job) return null;
      const provider = job.providerId
        ? await modelProviderRepository.findByIdPlatform(tx, job.providerId as never)
        : null;
      return { job, provider };
    });

    if (!found) {
      throw AppError.unauthorized('回调令牌校验失败');
    }
    if (found.provider && found.provider.providerCode !== providerCode) {
      throw AppError.unauthorized('回调渠道不匹配');
    }
    if (!verifyCallbackTokenHash(parsedQuery.data.token, found.job.callbackTokenHash)) {
      throw AppError.unauthorized('回调令牌校验失败');
    }

    // 937：终态及已记录 lateOutcome 的 TIMEOUT 作业直接 200 短路，防重复回调无意义入队
    const st = found.job.status;
    if (
      st === 'SUCCEEDED' ||
      st === 'FAILED' ||
      st === 'CANCELLED' ||
      (st === 'TIMEOUT' && (!found.job.vendorTaskId || Boolean(found.job.dispatchState?.lateOutcome)))
    ) {
      return ApiResult.ok({ ok: true, jobId, ignored: true }, req.traceId);
    }

    // 仅唤醒一次高优查单（priority=1, delayMs=0, attempts=1），绝不信任请求体
    if (deps.jobQueuePort) {
      await deps.jobQueuePort.enqueue(
        JOB_QUEUES.ASYNC_WORKLOAD,
        ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL,
        {
          traceId: req.traceId,
          tenantId: found.job.tenantId as TenantId,
          idempotencyKey: `webhook:${jobId}`,
          deliveryId: buildFreshDeliveryId(),
          triggerSource: 'event',
          payload: { jobId },
        },
        { delayMs: 0, priority: 1, attempts: 1 },
      );
    }

    return ApiResult.ok({ ok: true, jobId }, req.traceId);
  });
}
