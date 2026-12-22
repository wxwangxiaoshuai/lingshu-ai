import { randomUUID } from 'node:crypto';
import { desc, eq, gt, sql } from 'drizzle-orm';
import { AppError, type FileId, type TenantId } from '@lingshu/shared';
import type { TenantTx } from '../../client.js';
import { assetEvents, fileConfirmCandidates as candidates, mediaAssets } from '../../schema/assets.js';
import { storageFiles } from '../../schema/storage.js';
import { tenantWhere } from '../../tenant-scope.js';

export async function assetClock(tx:TenantTx) {
  const result=await tx.execute<{now:Date}>(sql`select clock_timestamp() as now`);
  return new Date(result.rows[0]!.now);
}

export async function assetEvent(tx:TenantTx,tenantId:TenantId,operation:string,key:string) {
  const [event]=await tx.select().from(assetEvents).where(tenantWhere(assetEvents,tenantId,
    eq(assetEvents.operation,operation),eq(assetEvents.idempotencyKey,key)));
  return event;
}

export async function writeAssetEvent(tx:TenantTx,tenantId:TenantId,
  event:Omit<typeof assetEvents.$inferInsert,'id'|'tenantId'>) {
  await tx.insert(assetEvents).values({...event,id:randomUUID(),tenantId});
}

export async function lockUpload(tx:TenantTx,tenantId:TenantId,fileId:FileId) {
  const [file]=await tx.select().from(storageFiles).where(tenantWhere(storageFiles,tenantId,
    eq(storageFiles.id,fileId),eq(storageFiles.bizDomain,'assets'),eq(storageFiles.bizScene,'upload'))).for('update');
  return file;
}

export async function cancelUpload(tx:TenantTx,tenantId:TenantId,fileId:FileId) {
  await tx.update(storageFiles).set({status:'DELETED',deletedAt:new Date()})
    .where(tenantWhere(storageFiles,tenantId,eq(storageFiles.id,fileId),eq(storageFiles.status,'PENDING'),
      eq(storageFiles.bizDomain,'assets'),eq(storageFiles.bizScene,'upload')));
}

export async function lastCandidate(tx:TenantTx,tenantId:TenantId,fileId:FileId) {
  const [row]=await tx.select().from(candidates).where(tenantWhere(candidates,tenantId,
    eq(candidates.uploadId,fileId))).orderBy(desc(candidates.generation)).limit(1).for('update');
  return row;
}

/** 上传行已锁定。候选先落库，外部写入即使中断也能按代次定位。 */
export async function beginCandidate(tx:TenantTx,tenantId:TenantId,fileId:FileId,
  input:{tempKey:string;sourceVersion:string;objectKey:string;coverKey:string|null}) {
  const last=await lastCandidate(tx,tenantId,fileId);
  const now=await assetClock(tx);
  if(last?.status==='WRITING' && last.writeUntil>now) throw conflict();
  const [row]=await tx.insert(candidates).values({...input,tenantId,uploadId:fileId,id:randomUUID(),
    generation:(last?.generation??0)+1,status:'WRITING',writeUntil:new Date(+now+300000),
    sweepAt:new Date(+now+360000)}).returning();
  return row!;
}

function conflict() {
  return AppError.of({code:'ASSET_REVISION_CONFLICT',httpStatus:409,message:'上传已过期或正在确认'});
}

export async function adoptCandidate(tx:TenantTx,tenantId:TenantId,fileId:FileId,
  input:{candidateId:string;size:number;mime:string;etag:string}) {
  const row=await lastCandidate(tx,tenantId,fileId);
  const now=await assetClock(tx);
  if(!row || row.id!==input.candidateId || row.status!=='WRITING' || row.writeUntil<=now) throw conflict();
  const [file]=await tx.update(storageFiles).set({status:'CONFIRMED',actualSizeBytes:input.size,
    actualMimeType:input.mime,etag:input.etag,objectKey:row.objectKey,confirmedAt:now,updatedAt:now})
    .where(tenantWhere(storageFiles,tenantId,eq(storageFiles.id,fileId),
      eq(storageFiles.status,'PENDING'),gt(storageFiles.expiresAt,now))).returning();
  if(!file) throw conflict();
  await tx.update(candidates).set({status:'ADOPTED',updatedAt:now})
    .where(tenantWhere(candidates,tenantId,eq(candidates.id,row.id)));
}

export async function insertAsset(tx:TenantTx,tenantId:TenantId,
  values:Omit<typeof mediaAssets.$inferInsert,'tenantId'>) {
  await tx.insert(mediaAssets).values({...values,tenantId});
}
