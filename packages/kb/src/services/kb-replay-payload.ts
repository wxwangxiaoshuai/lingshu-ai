import { AppError, type KbDocumentId, type KbIngestJobPayload, type TenantId } from '@lingshu/shared';
import {
  kbDocumentRepository,
  kbReplayRepository,
  withTenantTransaction,
  type KbDocumentReplayInputRow,
  type LingShuDb,
} from '@lingshu/db';

function asQaItems(value: unknown): KbIngestJobPayload['qaItems'] {
  return Array.isArray(value) ? (value as KbIngestJobPayload['qaItems']) : undefined;
}

export function missingReplayInput(
  payload: KbIngestJobPayload,
  replay: KbDocumentReplayInputRow | null,
): boolean {
  // FILE/IMAGE 正文从已确认存储文件读取，缺重放行不能挡住重跑和补扫
  if (payload.sourceType === 'FILE' || payload.sourceType === 'IMAGE') return false;
  if (!replay) return true;
  if (payload.sourceType === 'PLAIN_TEXT') return !replay.plainText?.trim();
  if (payload.sourceType === 'QA_SET') return !asQaItems(replay.qaItemsJson)?.length;
  return false;
}

/** 从重放表组装入库载荷。重跑、补扫和消费端缺原文时都必须走这里，禁止只带文档编号。 */
export async function loadReplayableIngestPayload(
  db: LingShuDb,
  tenantId: TenantId,
  documentId: KbDocumentId,
  targetVersion: number,
): Promise<KbIngestJobPayload> {
  const { doc, replay } = await withTenantTransaction(db, tenantId, async (tx) => ({
    doc: await kbDocumentRepository.findDocumentById(tx, tenantId, documentId),
    replay: await kbReplayRepository.findByDocumentVersion(tx, tenantId, documentId, targetVersion),
  }));
  if (!doc) {
    throw AppError.of({ code: 'KB_DOCUMENT_NOT_FOUND', httpStatus: 404, message: '文档不存在' });
  }
  // 文件引用只保存在当前文档上，旧版本不能借用新版本的文件。
  if ((doc.sourceType === 'FILE' || doc.sourceType === 'IMAGE') && targetVersion !== doc.latestVersion) {
    throw AppError.conflict('文件版本已变化，请刷新后重试', 'RESOURCE_CONFLICT');
  }
  const payload: KbIngestJobPayload = {
    tenantId,
    kbId: doc.kbId as KbIngestJobPayload['kbId'],
    documentId,
    targetVersion,
    sourceType: doc.sourceType,
    storageFileId: (doc.storageFileId ?? undefined) as KbIngestJobPayload['storageFileId'],
    plainText: replay?.plainText ?? undefined,
    qaItems: asQaItems(replay?.qaItemsJson),
    forceOcr: replay?.forceOcr ?? undefined,
    imageParseMode: (replay?.imageParseMode ?? undefined) as KbIngestJobPayload['imageParseMode'],
  };
  if (missingReplayInput(payload, replay)) {
    throw AppError.of({
      code: 'KB_DOCUMENT_SOURCE_MISSING',
      httpStatus: 422,
      message: '找不到该版本提交时的原文',
      retryable: false,
    });
  }
  if ((doc.sourceType === 'FILE' || doc.sourceType === 'IMAGE') && !doc.storageFileId) {
    throw AppError.of({
      code: 'KB_DOCUMENT_SOURCE_MISSING',
      httpStatus: 422,
      message: '找不到该版本提交时的原文',
      retryable: false,
    });
  }
  return payload;
}

export function replayConflictsWithPayload(
  payload: KbIngestJobPayload,
  replay: KbDocumentReplayInputRow,
): boolean {
  if (payload.plainText !== undefined && (replay.plainText ?? '') !== payload.plainText) return true;
  if (payload.qaItems !== undefined && JSON.stringify(replay.qaItemsJson ?? []) !== JSON.stringify(payload.qaItems)) {
    return true;
  }
  return false;
}
