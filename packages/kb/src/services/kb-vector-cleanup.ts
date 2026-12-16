import { kbDocumentRepository, kbRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type { KbId, TenantId } from '@lingshu/shared';

// 扫描结果和消息都可能过时，删除范围只由锁内事实决定。无版本的旧消息也不能清空活库。
export function cleanupStaleVectors(db: LingShuDb, tenantId: TenantId, kbId: KbId) {
  return withTenantTransaction(db, tenantId, async tx => {
    const kb = await kbRepository.lockCleanupTarget(tx, tenantId, kbId);
    if (!kb) return;
    if (kb.deletedAt) return kbDocumentRepository.deleteVectorsByKb(tx, tenantId, kbId);
    await kbDocumentRepository.deleteObsoleteIndexVectors(tx, tenantId, kbId, kb.activeIndexVersion);
  });
}
