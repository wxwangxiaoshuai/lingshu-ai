import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { AppError, AssetIdSchema, type AssetId, type BrandAnchorSlot, type TenantId } from '@lingshu/shared';
import { tenantWhere } from '../../tenant-scope.js';
import type { TenantTx } from '../../client.js';
import { mediaAssets as a, assetAnchors as slots, assetRefs, filePins } from '../../schema/assets.js';
import { storageFileParseCaches,storageFiles } from '../../schema/storage.js';

export type AssetRow = typeof a.$inferSelect;
export async function lockAssets(tx:TenantTx,tenantId:TenantId,ids:readonly string[]) {
  if(!ids.length) return [];
  return tx.select().from(a).where(tenantWhere(a,tenantId,inArray(a.id,[...ids])))
    .orderBy(asc(a.id)).for('update');
}

export async function activeAssetRefs(tx:TenantTx,tenantId:TenantId,id:AssetId) {
  return tx.select({name:assetRefs.displayName,refType:assetRefs.refType,refId:assetRefs.refId}).from(assetRefs).where(tenantWhere(assetRefs,tenantId,
    eq(assetRefs.assetId,id),eq(assetRefs.active,true))).orderBy(asc(assetRefs.id));
}

export async function updateAsset(tx:TenantTx,tenantId:TenantId,id:AssetId,revision:number,
  patch:Partial<Pick<AssetRow,'status'|'trashUntil'|'scope'|'storeId'|'title'|'description'|'tags'|'shotRole'|
    'textLight'|'light'|'ruleVersion'|'embedding'|'aiSummary'|'ocrText'|'transcript'|'semanticTags'>>) {
  const [row]=await tx.update(a).set({...patch,revision:revision+1,updatedAt:new Date()})
    .where(tenantWhere(a,tenantId,eq(a.id,id),eq(a.revision,revision))).returning({revision:a.revision});
  if(!row) throw AppError.conflict('素材已变化，请刷新','ASSET_REVISION_CONFLICT');
  return row;
}

export async function releaseAssetFiles(tx:TenantTx,tenantId:TenantId,row:AssetRow) {
  const ids=[row.fileId,...(row.coverFileId?[row.coverFileId]:[])];
  await tx.select({id:storageFiles.id}).from(storageFiles)
    .where(tenantWhere(storageFiles,tenantId,inArray(storageFiles.id,ids))).orderBy(asc(storageFiles.id)).for('update');
  await tx.delete(filePins).where(tenantWhere(filePins,tenantId,eq(filePins.domain,'assets'),
    eq(filePins.bizKey,row.id),inArray(filePins.fileId,ids)));
  if(row.source==='WEB_UPLOAD')await tx.delete(storageFileParseCaches).where(tenantWhere(storageFileParseCaches,tenantId,
    eq(storageFileParseCaches.fileId,row.fileId),sql`${storageFileParseCaches.bridgeStrategyVersion} like 'asset:%'`));
  // 来源已释放的共用原件在最后一个引用移除时一并回收。
  const pins=tx.select({id:filePins.fileId}).from(filePins).where(tenantWhere(filePins,tenantId,
    eq(filePins.fileId,storageFiles.id)));
  await tx.update(storageFiles).set({status:'DELETED',deletedAt:new Date(),updatedAt:new Date()})
    .where(tenantWhere(storageFiles,tenantId,inArray(storageFiles.id,ids),or(eq(storageFiles.bizDomain,'assets'),sql`${storageFiles.sourceReleasedAt} is not null`),
      sql`not exists (${pins})`));
}

export async function anchorRows(tx:TenantTx,tenantId:TenantId,scopeKey:string,slot?:BrandAnchorSlot) {
  return tx.select({asset:a,slot:slots.slot,position:slots.position}).from(slots)
    .innerJoin(a,and(eq(a.tenantId,tenantId),eq(a.id,slots.assetId)))
    .where(tenantWhere(slots,tenantId,eq(slots.scopeKey,scopeKey),slot && eq(slots.slot,slot),
      eq(a.status,'ACTIVE'),or(isNull(a.storeId),eq(a.storeId,scopeKey))))
    .orderBy(asc(slots.slot),asc(slots.position));
}

export async function replaceAnchor(tx:TenantTx,tenantId:TenantId,scopeKey:string,
  slot:BrandAnchorSlot,ids:readonly string[]) {
  await tx.delete(slots).where(tenantWhere(slots,tenantId,eq(slots.scopeKey,scopeKey),eq(slots.slot,slot)));
  if(ids.length) await tx.insert(slots).values(ids.map((assetId,i)=>({
    tenantId,id:randomUUID(),assetId,scopeKey,slot,position:i+1,
  })));
}

/** 同一租户写入已串行，批量重排所有受影响槽位，避免唯一顺位相互碰撞。 */
export async function detachAsset(tx:TenantTx,tenantId:TenantId,id:AssetId|AssetId[],keepStore?:string) {
  const removed=await tx.delete(slots).where(tenantWhere(slots,tenantId,inArray(slots.assetId,typeof id==='string'?[id]:id),
    keepStore?sql`${slots.scopeKey} <> ${keepStore}`:undefined)).returning();
  if(!removed.length)return;
  const rest=await tx.delete(slots).where(tenantWhere(slots,tenantId,or(...removed.map(r=>
    and(eq(slots.scopeKey,r.scopeKey),eq(slots.slot,r.slot)))))).returning();
  if(!rest.length)return;
  const counts=new Map<string,number>();
  await tx.insert(slots).values(rest.sort((a,b)=>a.position-b.position).map(row=>{
    const key=row.scopeKey+'/'+row.slot;
    const position=(counts.get(key)??0)+1;
    counts.set(key,position);
    return {...row,position,updatedAt:new Date()};
  }));
}

export async function batchAssetRefs(tx:TenantTx,tenantId:TenantId,ids:AssetId[]) {
  return tx.select({assetId:assetRefs.assetId,name:assetRefs.displayName}).from(assetRefs)
    .where(tenantWhere(assetRefs,tenantId,inArray(assetRefs.assetId,ids),eq(assetRefs.active,true)))
    .orderBy(asc(assetRefs.assetId),asc(assetRefs.id));
}

/** 同一事务已按 ID 顺序锁定并校验整组版本。被引用项不启动回收倒计时。 */
export async function trashAssets(tx:TenantTx,tenantId:TenantId,ids:AssetId[],protectedIds:Set<string>) {
  await detachAsset(tx,tenantId,ids);
  const archive=ids.filter(id=>protectedIds.has(id));
  const trash=ids.filter(id=>!protectedIds.has(id));
  const revision=sql`${a.revision}+1`;
  if(archive.length)await tx.update(a).set({status:'ARCHIVED_REF',revision,updatedAt:new Date(),trashUntil:null})
    .where(tenantWhere(a,tenantId,inArray(a.id,archive),eq(a.status,'ACTIVE')));
  if(trash.length)await tx.update(a).set({status:'TRASHED',revision,updatedAt:new Date(),
    trashUntil:sql`now()+interval '168 hours'`}).where(tenantWhere(a,tenantId,inArray(a.id,trash),eq(a.status,'ACTIVE')));
  return {archive,trash};
}

/** 批量恢复回收站或归档保护中的素材至全部素材。 */
export async function restoreAssets(tx: TenantTx, tenantId: TenantId, ids: readonly AssetId[]) {
  if (!ids.length) return [];
  const revision = sql`${a.revision}+1`;
  await tx.update(a).set({ status: 'ACTIVE', trashUntil: null, revision, updatedAt: new Date() })
    .where(tenantWhere(a, tenantId, inArray(a.id, [...ids]), inArray(a.status, ['TRASHED', 'ARCHIVED_REF'])));
  return [...ids];
}

/** 批量彻底清除非活跃且无有效引用的素材，并释放底层存储引用与理解衍生数据。 */
export async function purgeAssets(tx: TenantTx, tenantId: TenantId, rows: readonly AssetRow[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => AssetIdSchema.parse(r.id));
  await detachAsset(tx, tenantId, ids);
  for (const row of rows) {
    await releaseAssetFiles(tx, tenantId, row);
  }
  const revision = sql`${a.revision}+1`;
  await tx.update(a).set({
    status: 'PURGED',
    trashUntil: null,
    embedding: null,
    transcript: null,
    aiSummary: null,
    ocrText: null,
    semanticTags: [],
    revision,
    updatedAt: new Date(),
  }).where(tenantWhere(a, tenantId, inArray(a.id, ids), inArray(a.status, ['TRASHED', 'ARCHIVED_REF'])));
  return ids;
}

/** 按门店范围锁定回收站待清空素材（含 +1 探针行以返回剩余条数）。 */
export async function lockTrashedAssets(
  tx: TenantTx,
  tenantId: TenantId,
  storeId: string | undefined,
  limit: number,
) {
  return tx.select().from(a).where(
    tenantWhere(
      a,
      tenantId,
      eq(a.status, 'TRASHED'),
      storeId ? eq(a.storeId, storeId) : undefined,
      isNull(a.currentAttempt),
    ),
  ).orderBy(asc(a.id)).limit(limit + 1).for('update');
}
