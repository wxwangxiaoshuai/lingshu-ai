import type { Redis } from 'ioredis';
import {
  AppError,
  ASYNC_WORKLOAD_JOB_NAMES,
  IdFactory,
  JOB_QUEUES,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type JobQueuePort,
  type KbChildChunkId,
  type KbCleanupDeletedJobPayload,
  type KbDocumentId,
  type KbId,
  type KbReindexBillingOwner,
  type KbReindexJobId,
  type KbReindexJobPayload,
  type Logger,
  type TenantContext,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import {
  auditRepository,
  kbDocumentRepository,
  kbRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type KbReindexJobRow,
  type LingShuDb,
} from '@lingshu/db';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';
import { acquireKbIngestSlot, type KbIngestSlotLease } from './kb-ingest-concurrency.js';

export interface KbReindexServiceDeps {
  readonly db: LingShuDb;
  readonly redis: Redis;
  readonly modelRuntime: ModelRuntimeClient;
  readonly jobQueue: JobQueuePort;
  readonly logger: Logger;
}

/** 解析 Re-index 目标向量模型：具体模型键直连，默认占位键走系统路由 Profile */
function resolveReindexEmbeddingTarget(targetModelKey: string) {
  if (targetModelKey && targetModelKey !== 'embedding.default') {
    return { mode: 'model' as const, modelKey: targetModelKey };
  }
  return { mode: 'profile' as const, profileKey: SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING };
}

export type KbReindexService = ReturnType<typeof createKbReindexService>;

function isReindexActiveConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown; constraint?: unknown } };
  const code = rec.code ?? rec.cause?.code;
  const constraint = rec.constraint ?? rec.cause?.constraint;
  return code === '23505' && constraint === 'uq_kb_reindex_jobs_active';
}

/**
 * 知识库 Embedding 模型/维度升级平滑 Re-index 服务（决策 D1/D6）：
 * 1. 同库部分唯一索引防并发重入
 * 2. 后台分批重建 targetIndexVersion 向量（平台级升级免扣租户积分）
 * 3. 收尾 catch-up 补扫增量新子块 + FOR UPDATE 原子翻切 active_index_version
 */
export function createKbReindexService(deps: KbReindexServiceDeps) {
  return {
    async triggerReindexAdmin(input: {
      readonly traceId: TraceId;
      readonly actorId: UserId;
      readonly kbId: KbId;
      readonly targetModelKey: string;
      readonly targetDimensions: number;
      readonly billingOwner: KbReindexBillingOwner;
    }): Promise<KbReindexJobRow> {
      const kb = await withPlatformAdminTransaction(deps.db, (tx) => kbRepository.findByIdPlatform(tx, input.kbId));
      if (!kb) {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '目标知识库不存在' });
      }
      const targetTenantId = kb.tenantId as TenantId;
      const targetIndexVersion = kb.activeIndexVersion + 1;

      let job: KbReindexJobRow;
      try {
        job = await withTenantTransaction(deps.db, targetTenantId, (tx) =>
          kbRepository.createReindexJob(tx, targetTenantId, {
            id: IdFactory.kbReindexJob(),
            kbId: input.kbId,
            fromIndexVersion: kb.activeIndexVersion,
            targetIndexVersion,
            fromModelKey: kb.embeddingModelKey,
            targetModelKey: input.targetModelKey,
            targetDimensions: input.targetDimensions,
            billingOwner: input.billingOwner,
            triggeredBy: input.actorId,
          }),
        );
      } catch (err) {
        if (isReindexActiveConflict(err)) {
          throw AppError.of({
            code: 'KB_REINDEX_IN_PROGRESS',
            httpStatus: 409,
            message: '该知识库已有正在执行中的向量重建任务，请等待完成后再试',
          });
        }
        throw err;
      }

      // 记录平台管理员触发 Re-index 审计留痕（FR-13 / TECH_DESIGN §2.1.3）
      await withPlatformAdminTransaction(deps.db, (tx) =>
        auditRepository.append(tx, {
          tenantId: targetTenantId,
          actorUserId: input.actorId,
          action: 'kb.admin.trigger_reindex',
          targetType: 'knowledge_base',
          targetId: input.kbId,
          traceId: input.traceId,
          afterSnapshot: {
            reindexJobId: job.id,
            fromIndexVersion: kb.activeIndexVersion,
            targetIndexVersion,
            fromModelKey: kb.embeddingModelKey,
            targetModelKey: input.targetModelKey,
            targetDimensions: input.targetDimensions,
            billingOwner: input.billingOwner,
          },
        }),
      );

      const payload: KbReindexJobPayload = {
        tenantId: targetTenantId,
        kbId: input.kbId,
        reindexJobId: job.id as KbReindexJobId,
      };
      await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_REINDEX, {
        traceId: input.traceId,
        tenantId: targetTenantId,
        idempotencyKey: `kb_reindex:${job.id}`,
        triggerSource: 'manual',
        triggeredBy: input.actorId,
        payload,
      });

      return job;
    },

    async listReindexJobsAdmin(kbId: KbId): Promise<KbReindexJobRow[]> {
      const kb = await withPlatformAdminTransaction(deps.db, (tx) => kbRepository.findByIdPlatform(tx, kbId));
      if (!kb) {
        throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '目标知识库不存在' });
      }
      const targetTenantId = kb.tenantId as TenantId;
      return withTenantTransaction(deps.db, targetTenantId, (tx) =>
        kbRepository.listReindexJobs(tx, targetTenantId, kbId),
      );
    },

    async executeReindexJob(
      traceId: TraceId,
      payload: KbReindexJobPayload,
      options?: { entitlements?: TenantContext['entitlements'] },
    ): Promise<void> {
      const { tenantId, kbId, reindexJobId } = payload;
      const job = await withTenantTransaction(deps.db, tenantId, (tx) =>
        kbRepository.findReindexJobById(tx, tenantId, reindexJobId),
      );
      if (!job || job.status === 'COMPLETED' || job.status === 'FAILED') return;

      // 租户级 Re-index 纳入 kb_ingest 并发池，防止大库重建挤占租户正常入库资源（FR-09 / FR-13）
      let lease: KbIngestSlotLease | undefined;
      if (tenantId !== PLATFORM_TENANT_ID) {
        const slotCtx: TenantContext = {
          traceId,
          tenantId,
          userId: job.triggeredBy as UserId,
          role: 'platform_admin',
          entitlements: options?.entitlements,
        };
        lease = await acquireKbIngestSlot(deps.redis, slotCtx, `kb_reindex:${reindexJobId}`);
      }

      try {
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          kbRepository.updateReindexJob(tx, tenantId, reindexJobId, {
            status: 'RUNNING',
            startedAt: new Date(),
          }),
        );

        // 平台级模型升级免扣租户积分：使用 PLATFORM_TENANT_ID（COST_ONLY 模式）调用 Embedding
        const embedCtx: TenantContext = {
          traceId,
          tenantId: job.billingOwner === 'PLATFORM' ? PLATFORM_TENANT_ID : tenantId,
          userId: job.triggeredBy as UserId,
          role: 'platform_admin',
        };

        let processed = job.processedChunks;
        try {
          // 1) 分批拉取尚未生成 targetIndexVersion 向量的子块并向量化
          const processBatchLoop = async () => {
            while (true) {
              const batch = await withTenantTransaction(deps.db, tenantId, (tx) =>
                kbDocumentRepository.listMissingVectorChildrenBatch(tx, tenantId, kbId, job.targetIndexVersion, 64),
              );
              if (batch.length === 0) break;

              const embRes = await deps.modelRuntime.embedding.embedBatch(embedCtx, {
                target: resolveReindexEmbeddingTarget(job.targetModelKey),
                idempotencyKey: `kb_reindex:${reindexJobId}:batch:${processed}:${batch[0]!.id}`,
                texts: batch.map((c) => c.content),
                dimensions: job.targetDimensions,
              });

            await withTenantTransaction(deps.db, tenantId, async (tx) => {
              await kbDocumentRepository.insertChunkVectors(
                tx,
                tenantId,
                batch.map((c, idx) => ({
                  id: IdFactory.kbChunkVector(),
                  kbId,
                  documentId: c.documentId as KbDocumentId,
                  childChunkId: c.id as KbChildChunkId,
                  docVersion: c.docVersion,
                  indexVersion: job.targetIndexVersion,
                  embeddingModelKey: job.targetModelKey,
                  embeddingDimensions: job.targetDimensions,
                  embedding: embRes.vectors[idx]!,
                })),
              );
              processed += batch.length;
              await kbRepository.updateReindexJob(tx, tenantId, reindexJobId, {
                processedChunks: processed,
                totalChunks: Math.max(processed, job.totalChunks),
              });
            });
          }
        };

        await processBatchLoop();

        // 2) 收尾 catch-up 与 FOR UPDATE 原子翻切（最多 2 轮差集补扫防并发入库遗漏）
        let switched = false;
        for (let round = 0; round < 3; round++) {
          const needsMore = await withTenantTransaction(deps.db, tenantId, async (tx) => {
            const lockedKb = await kbRepository.findByIdForUpdate(tx, tenantId, kbId);
            if (!lockedKb) {
              throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库已被删除' });
            }
            const remaining = await kbDocumentRepository.listMissingVectorChildrenBatch(
              tx,
              tenantId,
              kbId,
              job.targetIndexVersion,
              1,
            );
            if (remaining.length > 0) return true;

            await kbRepository.update(tx, tenantId, kbId, {
              activeIndexVersion: job.targetIndexVersion,
              embeddingModelKey: job.targetModelKey,
              embeddingDimensions: job.targetDimensions,
            });
            await kbRepository.updateReindexJob(tx, tenantId, reindexJobId, {
              status: 'COMPLETED',
              processedChunks: processed,
              totalChunks: processed,
              completedAt: new Date(),
            });
            return false;
          });

          if (!needsMore) {
            switched = true;
            break;
          }
          await processBatchLoop();
        }

        if (!switched) {
          throw AppError.internal('Re-index 收尾并发增量持续涌入，请稍后重试');
        }

        // 3) 投递异步清理旧索引版本向量
        const cleanupPayload: KbCleanupDeletedJobPayload = {
          tenantId,
          kbId,
          obsoleteIndexVersionBelow: job.targetIndexVersion,
        };
        await deps.jobQueue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD, ASYNC_WORKLOAD_JOB_NAMES.KB_CLEANUP_DELETED, {
          traceId,
          tenantId,
          idempotencyKey: `kb_cleanup_idx:${kbId}:below_${job.targetIndexVersion}`,
          triggerSource: 'event',
          payload: cleanupPayload,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 240) : '向量重建失败';
        await withTenantTransaction(deps.db, tenantId, (tx) =>
          kbRepository.updateReindexJob(tx, tenantId, reindexJobId, {
            status: 'FAILED',
            errorMessage: msg,
            completedAt: new Date(),
          }),
        );
        deps.logger.error({ traceId, tenantId, kbId, reindexJobId, err }, '知识库 Re-index 执行失败（旧版零中断）');
        throw err;
      }
      } finally {
        await lease?.release();
      }
    },
  };
}
