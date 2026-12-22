import {deliverAssetAttempt} from './delivery.js';
import {
  dueAssetAttemptsPlatform, activeAssetRefs, assetClock, claimCandidate, dueAssetCandidatesPlatform, dueTrashPlatform,
  finishCandidate, lockAssets, lockAssetQuota, releaseAssetFiles, updateAsset,
  withPlatformAdminTransaction, withTenantTransaction, type LingShuDb,
} from '@lingshu/db';
import { AssetIdSchema, FileIdSchema, TenantIdSchema, type JobQueuePort, type Logger, type TraceId } from '@lingshu/shared';
import type { StorageProviderRegistry } from '../infra/storage/storage-provider.port.js';

type Task = {tenantId:string;id:string;fileId?:string};

async function collectCandidate(db:LingShuDb,storage:StorageProviderRegistry,task:Task) {
  const tenantId=TenantIdSchema.parse(task.tenantId);
  const fileId=FileIdSchema.parse(task.fileId);
  const claim=await withTenantTransaction(db,tenantId,tx=>claimCandidate(tx,tenantId,fileId,task.id));
  if(!claim)return;
  const provider=storage.get(claim.provider);
  // 最多三项，已采用代次只含临时键。保留清理墓碑直至所有在途写入过期。
  await Promise.all(claim.keys.map(key=>provider.deleteObject(key)));
  if(!claim.finish)return;
  const checks=await Promise.all(claim.keys.map(key=>provider.headObject(key)));
  if(checks.some(result=>result.exists))return;
  await withTenantTransaction(db,tenantId,tx=>finishCandidate(tx,tenantId,task.id));
}

async function collectTrash(db:LingShuDb,task:Task) {
  const tenantId=TenantIdSchema.parse(task.tenantId);
  const id=AssetIdSchema.parse(task.id);
  await withTenantTransaction(db,tenantId,async tx=>{
    await lockAssetQuota(tx,tenantId);
    const [row]=await lockAssets(tx,tenantId,[id]);
    if(!row || row.status!=='TRASHED' || !row.trashUntil || row.trashUntil>await assetClock(tx))return;
    if(row.currentAttempt || row.analysis==='PROCESSING' || row.analysis==='QUEUED')return;
    const refs=await activeAssetRefs(tx,tenantId,id);
    if(refs.length) {
      await updateAsset(tx,tenantId,id,row.revision,{status:'ARCHIVED_REF',trashUntil:null});
      return;
    }
    await releaseAssetFiles(tx,tenantId,row);
    await updateAsset(tx,tenantId,id,row.revision,{status:'PURGED',trashUntil:null,embedding:null,
      transcript:null,aiSummary:null,ocrText:null,semanticTags:[]});
  });
}

export function createAssetMaintenance(db:LingShuDb,storage:StorageProviderRegistry,logger:Logger,queue?:JobQueuePort) {
  return async (traceId:TraceId,checkpoint:()=>Promise<void>)=>{
    const now=new Date();
    const tasks:Task[]=await withPlatformAdminTransaction(db,async tx=>[
      ...await dueAssetCandidatesPlatform(tx,now),...await dueTrashPlatform(tx,now),
      ...queue?await dueAssetAttemptsPlatform(tx,now):[],
    ]);
    let failures=0;
    // 每类限 100 条，每项需独立重验归属与当前代次，串行避开大对象清理峰值。
    for(const task of tasks) {
      await checkpoint();
      try {
        if('assetId' in task&&queue)await deliverAssetAttempt(db,queue,TenantIdSchema.parse(task.tenantId),traceId,task.id);
        else if('fileId' in task) await collectCandidate(db,storage,task);
        else await collectTrash(db,task);
      } catch {
        failures++;
        logger.warn({traceId,tenantId:task.tenantId,stage:'asset_sweep',attempt:task.id},'素材清扫等待重试');
      }
    }
    return failures;
  };
}

/** 独立分钟级巡检：专责补发到期未收口的素材理解尝试，不与小时级孤儿对象清扫耦合。 */
export function createAssetAttemptDispatchSweep(db:LingShuDb,logger:Logger,queue:JobQueuePort) {
  return async (traceId:TraceId,checkpoint?:()=>Promise<void>)=>{
    const now=new Date();
    const tasks=await withPlatformAdminTransaction(db,tx=>dueAssetAttemptsPlatform(tx,now));
    let dispatched=0,failures=0;
    for(const task of tasks){
      if(checkpoint)await checkpoint();
      try{
        await deliverAssetAttempt(db,queue,TenantIdSchema.parse(task.tenantId),traceId,task.id);
        dispatched++;
      }catch{
        failures++;
        logger.warn({traceId,tenantId:task.tenantId,stage:'asset_attempt_sweep',attempt:task.id},'素材理解补发失败，等待下轮巡检');
      }
    }
    return {scanned:tasks.length,dispatched,failures};
  };
}
