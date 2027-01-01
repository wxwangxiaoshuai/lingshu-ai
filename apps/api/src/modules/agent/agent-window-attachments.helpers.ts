import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  findAssetsByIds,
  withTenantTransaction,
  type AgentEventRow,
  type AgentSessionRow,
  type LingShuDb,
} from '@lingshu/db';
import { isSpilledPayloadRef } from '@lingshu/agent-runtime';
import {
  inferModalityFromMime,
  type AssetId,
  type FileId,
  type ProjectedMessageAttachment,
  type ProjectedMessageSelectedAsset,
  type ProjectedSessionMessage,
  type TenantContext,
} from '@lingshu/shared';

/** 解析 agent_events 行中可能溢出到对象存储的 payload */
export async function resolveSpilledRows(
  fileQueryPort: FileQueryPort,
  tenantId: TenantContext['tenantId'],
  rows: readonly AgentEventRow[],
): Promise<Array<{ readonly row: AgentEventRow; readonly payload: Record<string, unknown> }>> {
  const out: Array<{ readonly row: AgentEventRow; readonly payload: Record<string, unknown> }> = [];
  for (const row of rows) {
    const raw = row.payloadJson ?? {};
    const payload = isSpilledPayloadRef(raw)
      ? (JSON.parse(
          (await fileQueryPort.getObjectBuffer(tenantId, raw.fileId)).buffer.toString('utf8'),
        ) as Record<string, unknown>)
      : raw;
    out.push({ row, payload });
  }
  return out;
}

/** 批量回填历史用户消息附件与直选企业素材的人类可读元信息（各自单次 IN 查询，零 N+1） */
export async function hydrateWindowAttachmentsAndSelectedAssets(
  deps: { readonly db: LingShuDb; readonly fileQueryPort: FileQueryPort },
  ctx: TenantContext,
  session: AgentSessionRow,
  rawMessages: readonly ProjectedSessionMessage[],
): Promise<ProjectedSessionMessage[]> {
  const allFileIds = [
    ...new Set(rawMessages.flatMap((m) => (m.role === 'user' && m.fileIds?.length ? m.fileIds : []))),
  ];
  const allSelectedAssetIds = [
    ...new Set(
      rawMessages.flatMap((m) =>
        m.role === 'user' && m.selectedAssetIds?.length ? m.selectedAssetIds : [],
      ),
    ),
  ];
  if (allFileIds.length === 0 && allSelectedAssetIds.length === 0) {
    return [...rawMessages];
  }

  const fileInfoById = new Map<FileId, ProjectedMessageAttachment>();
  if (allFileIds.length > 0 && deps.fileQueryPort) {
    const confirmed = deps.fileQueryPort.getConfirmedFilesBatch
      ? await deps.fileQueryPort.getConfirmedFilesBatch(ctx.tenantId, allFileIds, ctx).catch(() => [])
      : (
          await Promise.all(
            allFileIds.map((fid) =>
              deps.fileQueryPort!.getConfirmedFile(ctx.tenantId, fid, { actor: ctx }).catch(() => null),
            ),
          )
        ).filter((x): x is NonNullable<typeof x> => Boolean(x));
    for (const f of confirmed) {
      fileInfoById.set(f.fileId, {
        fileId: f.fileId,
        fileName: f.originalFileName,
        mimeType: f.mimeType,
        modality: inferModalityFromMime(f.mimeType),
        sizeBytes: f.sizeBytes,
      });
    }
  }

  const assetInfoById = new Map<AssetId, ProjectedMessageSelectedAsset>();
  if (allSelectedAssetIds.length > 0) {
    const sessionStoreId = session.storeId ?? null;
    const assetRows = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      findAssetsByIds(tx, ctx.tenantId, allSelectedAssetIds),
    ).catch(() => []);
    for (const row of assetRows) {
      const assetId = row.id as AssetId;
      const outOfStore = Boolean(sessionStoreId && row.scope === 'STORE_ONLY' && row.storeId !== sessionStoreId);
      if (outOfStore || row.status !== 'ACTIVE') {
        assetInfoById.set(assetId, {
          assetId,
          title: '已移除素材',
          mediaType: row.mediaType,
          light: 'UNCHECKED',
          unavailableReason: 'DELETED',
        });
      } else if (row.light === 'BLOCKED') {
        assetInfoById.set(assetId, {
          assetId,
          title: '已下线素材',
          mediaType: row.mediaType,
          light: 'BLOCKED',
          unavailableReason: 'BLOCKED',
        });
      } else {
        assetInfoById.set(assetId, {
          assetId,
          title: row.title,
          mediaType: row.mediaType,
          light: row.light,
        });
      }
    }
  }

  return rawMessages.map((m) => {
    if (m.role !== 'user') return m;
    let next = m;
    if (m.fileIds?.length) {
      const attachments: ProjectedMessageAttachment[] = m.fileIds.map(
        (fid) =>
          fileInfoById.get(fid) ?? {
            fileId: fid,
            fileName: '已失效附件',
            mimeType: 'application/octet-stream',
            modality: null,
            sizeBytes: 0,
            expired: true,
          },
      );
      next = { ...next, attachments };
    }
    if (m.selectedAssetIds?.length) {
      const selectedAssets: ProjectedMessageSelectedAsset[] = m.selectedAssetIds.map(
        (aid) =>
          assetInfoById.get(aid) ?? {
            assetId: aid,
            title: '已移除素材',
            mediaType: 'IMAGE',
            light: 'UNCHECKED',
            unavailableReason: 'DELETED',
          },
      );
      next = { ...next, selectedAssets };
    }
    return next;
  });
}
