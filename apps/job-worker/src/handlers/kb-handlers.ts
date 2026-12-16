import {
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  KB_CONSTANTS,
  PLATFORM_TENANT_ID,
  type JobQueuePort,
  type KbId,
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
  kbRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  cleanupStaleVectors,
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
  readonly vectorSweep: JobHandler;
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
      await cleanupStaleVectors(deps.db, payload.tenantId, payload.kbId);
      return { ok: true, kbId: payload.kbId };
    },

    vectorSweep: async (ctx) => {
      const targets = await withPlatformAdminTransaction(deps.db, tx => kbRepository.listStaleVectorsPlatform(tx));
      // 四路并发限制数据库连接占用，单库失败不影响其他库清理。
      const failures: unknown[] = [];
      for (let i = 0; i < targets.length; i += 4) {
        const batch = targets.slice(i, i + 4);
        const results = await Promise.allSettled(batch.map(row =>
          cleanupStaleVectors(deps.db, row.tenantId as TenantId, row.kbId as KbId)));
        for (const result of results) {
          if (result.status === 'rejected') failures.push(result.reason);
        }
      }
      // 952 AC-30：同步补投超时仍处于 QUEUED 的漏投文档，稳定幂等键防并发重复入库
      const staleQueued = await withPlatformAdminTransaction(deps.db, tx =>
        kbDocumentRepository.listStaleQueuedDocumentsPlatform(tx, new Date(Date.now() - 120_000), 100));
      let requeued = 0;
      for (const doc of staleQueued) {
        // 仅 FILE/IMAGE 依赖存储文件；PLAIN_TEXT/QA_SET 无 storageFileId 也必须补投
        const needsFile = doc.sourceType === 'FILE' || doc.sourceType === 'IMAGE';
        if (needsFile && !doc.storageFileId) continue;
        // 与上传/入库入队一致，目标版本取 latestVersion
        const targetVersion = doc.latestVersion;
        try {
          await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
            traceId: ctx.envelope.traceId,
            tenantId: doc.tenantId as TenantId,
            idempotencyKey: `kb_ingest:${doc.id}:v${targetVersion}`,
            triggerSource: 'schedule',
            payload: {
              tenantId: doc.tenantId,
              kbId: doc.kbId,
              documentId: doc.id,
              targetVersion,
              sourceType: doc.sourceType,
              storageFileId: doc.storageFileId,
            } as KbIngestJobPayload,
          });
          requeued += 1;
        } catch (err) {
          failures.push(err);
        }
      }
      const resettled = await deps.kbIngestPipeline.resettleReadyHolds();
      if (failures.length) throw new AggregateError(failures, '知识库残留向量补清或漏投补扫失败');
      return { scanned: targets.length, requeued, resettled: resettled.settled };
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
