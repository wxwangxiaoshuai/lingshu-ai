import { and, eq, inArray, lte } from 'drizzle-orm';
import type { FileId, TenantId } from '@lingshu/shared';
import type { TenantTx, PlatformTx } from '../../client.js';
import { tenantWhere } from '../../tenant-scope.js';
import { mediaAssets, fileConfirmCandidates as candidates } from '../../schema/assets.js';
import { storageFiles } from '../../schema/storage.js';
import { assetClock, lockUpload } from './upload.js';

export function dueAssetCandidatesPlatform(tx:PlatformTx,now:Date) {
  return tx.select({id:candidates.id,tenantId:candidates.tenantId,fileId:candidates.uploadId}).from(candidates)
    .where(and(inArray(candidates.status,['WRITING','CLEANING','ADOPTED']),lte(candidates.sweepAt,now),lte(candidates.writeUntil,now)))
    .orderBy(candidates.sweepAt,candidates.id).limit(100);
}

export function dueTrashPlatform(tx:PlatformTx,now:Date) {
  return tx.select({id:mediaAssets.id,tenantId:mediaAssets.tenantId}).from(mediaAssets)
    .where(and(eq(mediaAssets.status,'TRASHED'),lte(mediaAssets.trashUntil,now))).orderBy(mediaAssets.trashUntil,mediaAssets.id).limit(100);
}

/** 锁序同确认。已采用的代次仅可清理临时对象，绝不将活文件键交给外部删除。 */
export async function claimCandidate(tx:TenantTx,tenantId:TenantId,fileId:FileId,id:string) {
  const file=await lockUpload(tx,tenantId,fileId);
  if(!file)return null;
  const [row]=await tx.select().from(candidates).where(tenantWhere(candidates,tenantId,
    eq(candidates.id,id),eq(candidates.uploadId,fileId))).for('update');
  const now=await assetClock(tx);
  if(!row || row.sweepAt>now || row.writeUntil>now || row.status==='CLEANED')return null;
  const keys:string[]=[];
  if(file.expiresAt<=now)keys.push(row.tempKey);
  if(row.status!=='ADOPTED')keys.push(row.objectKey,...(row.coverKey?[row.coverKey]:[]));
  if(keys.length) {
    const used=await tx.select({key:storageFiles.objectKey}).from(storageFiles)
      .where(tenantWhere(storageFiles,tenantId,inArray(storageFiles.objectKey,keys),eq(storageFiles.status,'CONFIRMED')));
    if(used.length)return null;
  }
  const status=row.status==='ADOPTED'?'ADOPTED':'CLEANING';
  const retryAt=new Date(Math.max(+file.expiresAt,+now+300000));
  await tx.update(candidates).set({status,sweepAt:retryAt,updatedAt:now}).where(tenantWhere(candidates,tenantId,eq(candidates.id,id)));
  return {keys,provider:file.providerCode,finish:file.expiresAt<=now && +now>=+row.writeUntil+600000};
}

export async function finishCandidate(tx:TenantTx,tenantId:TenantId,id:string) {
  await tx.update(candidates).set({status:'CLEANED',updatedAt:new Date()})
    .where(tenantWhere(candidates,tenantId,eq(candidates.id,id),inArray(candidates.status,['ADOPTED','CLEANING'])));
}
