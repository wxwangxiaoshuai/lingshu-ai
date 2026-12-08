import {
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  type JobQueuePort,
  type KbCleanupDeletedJobPayload,
  type KbIngestJobPayload,
  type KbReindexJobPayload,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import {
  kbDocumentRepository,
  kbSearchRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  KbIngestConcurrencyLimitedError,
  type KbIngestPipeline,
  type KbReindexService,
} from '@lingshu/kb';
import type { JobHandler } from '@lingshu/redis';

/** 构造知识库异步与周期维护处理器（kb.ingest-document / kb.reindex / kb.cleanup-deleted / kb.search-log-purge） */
export function createKbWorkerHandlers(deps: {
  readonly db: LingShuDb;
  readonly jobQueue: JobQueuePort;
  readonly kbIngestPipeline: KbIngestPipeline;
  readonly kbReindexService: KbReindexService;
}): {
  readonly ingestDocument: JobHandler;
  readonly reindex: JobHandler;
  readonly cleanupDeleted: JobHandler;
  readonly searchLogPurge: JobHandler;
} {
  return {
    ingestDocument: async (ctx) => {
      const payload = ctx.envelope.payload as unknown as KbIngestJobPayload;
      if (!payload?.documentId || !payload?.tenantId) return { skipped: true };

      // 查询租户套餐与企业版并发覆写快照，构造权威 TenantContext
      const tenant =
        payload.tenantId === PLATFORM_TENANT_ID
          ? null
          : await withPlatformAdminTransaction(deps.db, (tx) =>
              tenantRepository.findById(tx, payload.tenantId as TenantId),
            );
      const snap = (tenant?.entitlementsSnapshot ?? {}) as Record<string, unknown>;
      const kbIngestConcurrency =
        typeof snap.kbIngestConcurrency === 'number' ? snap.kbIngestConcurrency : undefined;

      const tenantCtx: TenantContext = {
        traceId: ctx.envelope.traceId,
        tenantId: payload.tenantId,
        userId: (ctx.envelope.triggeredBy ?? 'usr_system_kb') as UserId,
        role: payload.tenantId === PLATFORM_TENANT_ID ? 'platform_admin' : 'tenant_owner',
        entitlements: {
          planCode: (snap.planCode as PlanCode | undefined) ?? 'TRIAL',
          ...(kbIngestConcurrency ? { kbIngestConcurrency } : {}),
        },
      };

      try {
        await deps.kbIngestPipeline.executeIngestJob(tenantCtx, payload);
        return { ok: true, documentId: payload.documentId };
      } catch (err) {
        // 并发槽满时延迟重入队列，不浪费失败重试次数
        if (err instanceof KbIngestConcurrencyLimitedError) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
            {
              traceId: ctx.envelope.traceId,
              tenantId: payload.tenantId,
              idempotencyKey: `${ctx.envelope.idempotencyKey}:delay:${Date.now()}`,
              triggerSource: 'event',
              triggeredBy: ctx.envelope.triggeredBy,
              payload,
            },
            { delayMs: 5_000 },
          );
          return { deferred: true, documentId: payload.documentId };
        }
        throw err;
      }
    },

    reindex: async (ctx) => {
      const payload = ctx.envelope.payload as unknown as KbReindexJobPayload;
      if (!payload?.reindexJobId || !payload?.tenantId) return { skipped: true };

      const tenant =
        payload.tenantId === PLATFORM_TENANT_ID
          ? null
          : await withPlatformAdminTransaction(deps.db, (tx) =>
              tenantRepository.findById(tx, payload.tenantId as TenantId),
            );
      const snap = (tenant?.entitlementsSnapshot ?? {}) as Record<string, unknown>;
      const kbIngestConcurrency =
        typeof snap.kbIngestConcurrency === 'number' ? snap.kbIngestConcurrency : undefined;

      try {
        await deps.kbReindexService.executeReindexJob(ctx.envelope.traceId, payload, {
          entitlements: {
            planCode: (snap.planCode as PlanCode | undefined) ?? 'TRIAL',
            ...(kbIngestConcurrency ? { kbIngestConcurrency } : {}),
          },
        });
        return { ok: true, reindexJobId: payload.reindexJobId };
      } catch (err) {
        if (err instanceof KbIngestConcurrencyLimitedError) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX,
            {
              traceId: ctx.envelope.traceId,
              tenantId: payload.tenantId,
              idempotencyKey: `${ctx.envelope.idempotencyKey}:delay:${Date.now()}`,
              triggerSource: 'event',
              triggeredBy: ctx.envelope.triggeredBy,
              payload,
            },
            { delayMs: 5_000 },
          );
          return { deferred: true, reindexJobId: payload.reindexJobId };
        }
        throw err;
      }
    },

    cleanupDeleted: async (ctx) => {
      const payload = ctx.envelope.payload as unknown as KbCleanupDeletedJobPayload;
      if (!payload?.kbId || !payload?.tenantId) return { skipped: true };
      await withTenantTransaction(deps.db, payload.tenantId, async (tx) => {
        if (payload.obsoleteIndexVersionBelow !== undefined) {
          await kbDocumentRepository.deleteObsoleteIndexVectors(
            tx,
            payload.tenantId,
            payload.kbId,
            payload.obsoleteIndexVersionBelow,
          );
        } else {
          await kbDocumentRepository.deleteVectorsByKb(tx, payload.tenantId, payload.kbId);
        }
      });
      return { ok: true, kbId: payload.kbId };
    },

    searchLogPurge: async (ctx) => {
      const raw = (ctx.envelope.payload ?? {}) as { batchSize?: number };
      const batchSize = Math.min(5000, Math.max(100, raw.batchSize ?? 5000));
      const cutoff = new Date(Date.now() - KB_CONSTANTS.SEARCH_LOG_RETENTION_DAYS * 86_400_000);
      let totalDeleted = 0;
      // 最多循环 20 批防长事务占锁
      for (let round = 0; round < 20; round++) {
        const deleted = await withPlatformAdminTransaction(deps.db, (tx) =>
          kbSearchRepository.purgeExpiredSearchLogsPlatform(tx, cutoff, batchSize),
        );
        totalDeleted += deleted;
        if (deleted < batchSize) break;
      }
      return { totalDeleted, cutoff: cutoff.toISOString() };
    },
  };
}
