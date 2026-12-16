import {
  kbDocumentRepository,
  kbRepository,
  withTenantTransaction,
  type KbReindexJobRow,
  type LingShuDb,
} from '@lingshu/db';
import { AppError, type KbReindexJobPayload } from '@lingshu/shared';

/** 返回是否还需补向量。版本切换与重建完成必须同事务提交。 */
export async function switchReadyKbIndex(
  db: LingShuDb,
  { tenantId, kbId, reindexJobId }: KbReindexJobPayload,
  job: KbReindexJobRow,
  processed: number,
): Promise<boolean> {
  return withTenantTransaction(db, tenantId, async (tx) => {
    const kb = await kbRepository.findByIdForUpdate(tx, tenantId, kbId);
    if (!kb) {
      throw AppError.of({ code: 'KB_NOT_FOUND', httpStatus: 404, message: '知识库已被删除' });
    }
    if (kb.activeIndexVersion !== job.fromIndexVersion) {
      const current = await kbRepository.findReindexJobById(tx, tenantId, reindexJobId);
      if (current?.status === 'COMPLETED') return false;
      throw AppError.of({
        code: 'KB_REINDEX_IN_PROGRESS',
        httpStatus: 409,
        message: '索引版本已变化，请重新发起重建',
      });
    }

    const missing = await kbDocumentRepository.listMissingVectorChildrenBatch(tx, tenantId, kbId, job.targetIndexVersion, 1);
    if (missing.length > 0) return true;

    await kbRepository.update(tx, tenantId, kbId, {
      activeIndexVersion: job.targetIndexVersion,
      embeddingModelKey: job.targetModelKey,
      embeddingDimensions: job.targetDimensions,
    });
    const completed = await kbRepository.updateReindexJob(tx, tenantId, reindexJobId, {
      status: 'COMPLETED',
      processedChunks: processed,
      totalChunks: processed,
      completedAt: new Date(),
    });
    if (!completed) throw AppError.internal('索引重建任务已结束，取消切换');
    return false;
  });
}
