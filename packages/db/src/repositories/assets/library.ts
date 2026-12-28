import { inArray, and, desc, eq, exists, isNull, or, sql } from 'drizzle-orm';
import { AppError, AssetViewSchema, CursorResult, type AssetId, type AssetListQuery,
  type StoreId, type TenantId } from '@lingshu/shared';
import type { TenantTx } from '../../client.js';
import {recoveryCases} from '../../schema/recovery.js';
import { assetAnchors, mediaAssets as a } from '../../schema/assets.js';
import { tenantWhere } from '../../tenant-scope.js';

// undefined 仅供已验证的全租户访问，null 表示没有门店的账号只读全品牌。
export type AssetRange = StoreId | null | undefined;
function visible(range: AssetRange) {
  if (range === undefined) return undefined;
  return range === null ? isNull(a.storeId) : or(isNull(a.storeId), eq(a.storeId, range));
}

export function assetFilters(tx: TenantTx, tenantId: TenantId, range: AssetRange, q: AssetListQuery) {
  const anchor = assetAnchors;
  const match = q.anchorSlot && tx.select({ id: anchor.id }).from(anchor).where(
    tenantWhere(anchor, tenantId, eq(anchor.assetId, a.id), eq(anchor.slot, q.anchorSlot),
      eq(anchor.scopeKey, range ?? 'BRAND_SHARED')));
  return tenantWhere(a, tenantId, visible(range), eq(a.status, q.status), q.scope && eq(a.scope,q.scope),
    q.mediaType && eq(a.mediaType,q.mediaType), q.shotRole && eq(a.shotRole,q.shotRole),
    q.aspectRatio ? eq(a.aspectRatio,q.aspectRatio) : undefined,
    q.compliance && eq(a.light,q.compliance), q.analysis && eq(a.analysis,q.analysis),
    q.source && eq(a.source,q.source),
    match ? exists(match) : undefined,
    q.q ? sql`strpos(lower(concat_ws(' ',${a.title},${a.description},${a.aiSummary},${a.ocrText},${a.transcript},
      array_to_string(${a.tags},' '),array_to_string(${a.semanticTags},' '))),lower(${q.q})) > 0` : undefined);
}

const fields = {
  id:a.id, revision:a.revision, title:a.title, description:a.description, tags:a.tags,
  semanticTags:a.semanticTags, mediaType:a.mediaType, mimeType:a.mimeType, source:a.source,
  status:a.status, analysis:a.analysis, light:a.light, scope:a.scope, storeId:a.storeId,
  shotRole:a.shotRole, aspectRatio:a.aspectRatio, durationMs:a.durationMs, sizeBytes:a.sizeBytes,
  usageCount:a.usageCount, leads:a.leads, trashUntil:a.trashUntil, createdAt:a.createdAt,
};

export function assetView(row: Pick<typeof a.$inferSelect,keyof typeof fields>, transcript: string | null) {
  return AssetViewSchema.parse({ ...row, transcript, createdAt:row.createdAt.toISOString(),
    trashUntil:row.trashUntil?.toISOString() ?? null });
}

function pageFields(tx:TenantTx,tenantId:TenantId) {
  const recovery=tx.select({id:recoveryCases.id}).from(recoveryCases).where(tenantWhere(recoveryCases,tenantId,
    eq(recoveryCases.kind,'ASSET_UNDERSTANDING'),eq(recoveryCases.objectId,a.currentAttempt),
    inArray(recoveryCases.status,['OPEN','ASSIGNED','REVIEW'])));
  return {...fields,recovering:exists(recovery)};
}

export async function listAssets(tx: TenantTx, tenantId: TenantId, range: AssetRange, q: AssetListQuery) {
  const order = q.sort === 'latest' ? a.createdAt : q.sort === 'usage' ? a.usageCount : a.leads;
  const where = assetFilters(tx,tenantId,range,q);
  // 游标只允许命中当前可见集合，数据库内比较时间避免毫秒截断。
  const boundary = q.cursor && tx.select({ value:order, id:a.id }).from(a)
    .where(and(where,eq(a.id,q.cursor)));
  const after = boundary ? sql`(${order},${a.id}) < (${boundary})` : undefined;
  const rows = await tx.select(pageFields(tx,tenantId)).from(a).where(and(where,after))
    .orderBy(desc(order),desc(a.id)).limit(q.limit+1);
  const page = rows.slice(0,q.limit);
  return CursorResult.of(page.map(row => assetView(row,null)), rows.length > q.limit ? page.at(-1)!.id : null);
}

export async function assetDetail(tx: TenantTx, tenantId: TenantId, range: AssetRange,
  assetId: AssetId, allowTrash: boolean, actor?:string) {
  const [row] = await tx.select({ ...fields, uploadedBy:a.uploadedBy, aiSummary:a.aiSummary,ocrText:a.ocrText,transcript:a.transcript }).from(a).where(
    tenantWhere(a,tenantId,visible(range),eq(a.id,assetId),sql`${a.status} <> 'PURGED'`,
      allowTrash ? undefined : sql`${a.status} <> 'TRASHED'`));
  if (!row) throw AppError.of({ code:'ASSET_NOT_FOUND', httpStatus:404, message:'素材不可用' });
  return {...assetView(row,row.transcript),isUploader:actor===row.uploadedBy};
}

export async function assetRetainedBytes(tx: TenantTx, tenantId: TenantId) {
  const rows = await tx.select({ status:a.status, bytes:sql<string>`sum(${a.sizeBytes})::text` })
    .from(a).where(tenantWhere(a,tenantId,or(eq(a.status,'ARCHIVED_REF'),eq(a.status,'TRASHED'))))
    .groupBy(a.status);
  return { archivedBytes:Number(rows.find(r=>r.status==='ARCHIVED_REF')?.bytes ?? 0),
    trashedBytes:Number(rows.find(r=>r.status==='TRASHED')?.bytes ?? 0) };
}

/** 每个 Range 请求重新查归属及生命周期，客户端无权指定底层文件。 */
export async function assetPreviewSource(tx: TenantTx, tenantId: TenantId, range: AssetRange,
  assetId: AssetId, allowTrash: boolean, cover: boolean) {
  const [source] = await tx.select({fileId:cover ? a.coverFileId : a.fileId, mime:a.mimeType})
    .from(a).where(tenantWhere(a,tenantId,visible(range),eq(a.id,assetId),
      sql`${a.status} <> 'PURGED'`,allowTrash ? undefined : sql`${a.status} <> 'TRASHED'`));
  if (!source?.fileId) throw AppError.of({code:'ASSET_NOT_FOUND',httpStatus:404,message:'素材不可用'});
  return source;
}

export async function assetCounts(tx:TenantTx,tenantId:TenantId,range:AssetRange,trash:boolean) {
  const rows=await tx.select({status:a.status,total:sql<number>`count(*)::int`}).from(a)
    .where(tenantWhere(a,tenantId,visible(range),sql`${a.status} <> 'PURGED'`,
      trash?undefined:sql`${a.status} <> 'TRASHED'`)).groupBy(a.status);
  const count=(status:string)=>rows.find(r=>r.status===status)?.total??0;
  return {ACTIVE:count('ACTIVE'),ARCHIVED_REF:count('ARCHIVED_REF'),TRASHED:trash?count('TRASHED'):undefined};
}

export async function loadAssetPage(tx:TenantTx,tenantId:TenantId,range:AssetRange,q:AssetListQuery,ids:AssetId[]) {
  if(!ids.length)return [];
  const where=assetFilters(tx,tenantId,range,{...q,q:undefined});
  const rows=await tx.select(pageFields(tx,tenantId)).from(a).where(and(where,inArray(a.id,ids)));
  const byId=new Map(rows.map(row=>[row.id,assetView(row,null)]));
  return ids.flatMap(id=>byId.get(id)??[]);
}

/** 单次批量按 ID 读取当前租户下的素材记录（供工作台发送校验、Worker 上下文注入与历史回放复用，零 N+1） */
export async function findAssetsByIds(
  tx: TenantTx,
  tenantId: TenantId,
  ids: readonly AssetId[],
) {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return [];
  return tx
    .select({
      id: a.id,
      title: a.title,
      description: a.description,
      tags: a.tags,
      semanticTags: a.semanticTags,
      mediaType: a.mediaType,
      mimeType: a.mimeType,
      status: a.status,
      analysis: a.analysis,
      light: a.light,
      scope: a.scope,
      storeId: a.storeId,
      shotRole: a.shotRole,
      aspectRatio: a.aspectRatio,
      durationMs: a.durationMs,
      sizeBytes: a.sizeBytes,
      fileId: a.fileId,
      coverFileId: a.coverFileId,
      aiSummary: a.aiSummary,
      ocrText: a.ocrText,
      transcript: a.transcript,
    })
    .from(a)
    .where(tenantWhere(a, tenantId, inArray(a.id, uniqueIds)));
}
