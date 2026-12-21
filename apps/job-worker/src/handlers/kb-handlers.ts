import {
  AppError,
  ASYNC_WORKLOAD_JOB_NAMES,
  JOB_QUEUES,
  buildFreshDeliveryId,
  buildKbIngestBusinessKey,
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
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  cleanupStaleVectors,
  KbIngestConcurrencyLimitedError,
  loadReplayableIngestPayload,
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
        if (payload.tenantId !== ctx.envelope.tenantId) {
          throw AppError.of({
            code: 'JOB_TENANT_MISMATCH',
            httpStatus: 409,
            message: '任务信封租户与载荷租户不一致',
            retryable: false,
          });
        }
        await deps.kbIngestPipeline.executeIngestJob(tenantCtx, payload, {
          envelope: ctx.envelope,
          jobId: ctx.jobId,
        });
        // 976 知识库文档发布成功后，对商家租户异步入队 GEO 活页保鲜检查
        if (payload.tenantId !== PLATFORM_TENANT_ID) {
          const idempotencyKey = `geo_freshness_kb_${payload.tenantId}_${payload.documentId}_${payload.targetVersion}`;
          await deps.jobQueue
            .enqueue(
              JOB_QUEUES.ASYNC_WORKLOAD,
              ASYNC_WORKLOAD_JOB_NAMES.GEO_ANCHOR_FRESHNESS_CHECK,
              {
                tenantId: payload.tenantId,
                traceId: ctx.envelope.traceId,
                idempotencyKey,
                deliveryId: buildFreshDeliveryId(),
                triggerSource: 'event',
                payload: {
                  tenantId: payload.tenantId,
                  source: 'kb_ingest',
                  changedFields: { lastKbDocumentId: payload.documentId, lastKbUpdatedAt: new Date().toISOString() },
                },
              },
            )
            .catch((err) => {
              ctx.logger.warn(
                { err, tenantId: payload.tenantId, documentId: payload.documentId },
                '知识库入库后入队 GEO 活页保鲜失败（不阻断入库主流程）',
              );
            });
        }
        return { ok: true, documentId: payload.documentId };
      } catch (err) {
        // 并发槽满时延迟重入队列，不浪费失败重试次数
        if (err instanceof KbIngestConcurrencyLimitedError) {
          const current = await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
            kbDocumentRepository.findDocumentById(tx, payload.tenantId, payload.documentId),
          );
          // 已发布文档不得被满槽/抢锁失败打回排队，也不得再投延迟任务
          if (!current || current.activeVersion >= payload.targetVersion || current.status === 'READY') {
            return { deferred: false, documentId: payload.documentId };
          }
          // 处理中文档保持原状态，但仍延迟再投；否则崩溃后锁未释放时任务会被当成成功结束
          if (current.status !== 'PARSING' && current.status !== 'MODERATION' && current.status !== 'EMBEDDING') {
            await withTenantTransaction(deps.db, payload.tenantId, (tx) =>
              kbDocumentRepository.markQueuedIfStillQueued(tx, payload.tenantId, payload.documentId, payload.targetVersion),
            );
          }
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT,
            {
              traceId: ctx.envelope.traceId,
              tenantId: ctx.envelope.tenantId,
              idempotencyKey: ctx.envelope.idempotencyKey,
              deliveryId: buildFreshDeliveryId(),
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
          jobId: ctx.jobId,
        });
        return { ok: true, reindexJobId: payload.reindexJobId };
      } catch (err) {
        if (err instanceof KbIngestConcurrencyLimitedError) {
          await deps.jobQueue.enqueue(
            JOB_QUEUES.ASYNC_WORKLOAD,
            ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX,
            {
              traceId: ctx.envelope.traceId,
              tenantId: ctx.envelope.tenantId,
              idempotencyKey: ctx.envelope.idempotencyKey,
              deliveryId: buildFreshDeliveryId(),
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
          const replayable = await loadReplayableIngestPayload(
            deps.db,
            doc.tenantId as TenantId,
            doc.id as KbIngestJobPayload['documentId'],
            targetVersion,
          );
          await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_INGEST_DOCUMENT, {
            traceId: ctx.envelope.traceId,
            tenantId: doc.tenantId as TenantId,
            idempotencyKey: buildKbIngestBusinessKey(doc.id, targetVersion),
            deliveryId: buildFreshDeliveryId(),
            triggerSource: 'schedule',
            payload: replayable,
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
