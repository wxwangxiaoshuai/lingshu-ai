import { createHash } from 'node:crypto';
import {
  AppError, AssetAnchorViewSchema, BrandAnchorSlotSchema, assertPermission, type TenantContext,
  type AssetBatch, type AssetBatchEdit, type AssetEmptyTrash, type AssetAction, type AssetCommand, type AssetId, type AssetAnchors, type BrandAnchorSlot,
  type StoreId, type AssetPatch,
} from '@lingshu/shared';
import { batchEdit, batchPurge, batchRestore, emptyTrash } from './batch-manage.js';
import {
  batchAssetRefs, trashAssets, activeAssetRefs, anchorRows, assetClock, assetEvent, assetView, detachAsset, lockAssets,
  releaseAssetFiles, replaceAnchor, storeRepository, updateAsset, withTenantTransaction, writeAssetEvent,
  type AssetRow, type LingShuDb, type TenantTx,
} from '@lingshu/db';
import type { ComplianceGuardService } from '@lingshu/compliance';
import {pickAssetAnchor, assertAssetTarget, assetLight, canAccessAsset } from './domain/policy.js';
import { lockAssetWriter, verifyActor } from './write-context.js';

function hash(input:unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
function changed() {
  return AppError.conflict('素材或引用已变化，请刷新后重试','ASSET_REVISION_CONFLICT');
}
function missing() {
  return AppError.of({code:'ASSET_NOT_FOUND',httpStatus:404,message:'素材不可用'});
}

export async function execute(tx:TenantTx,ctx:TenantContext,operation:string,key:string,input:unknown,
  perform:()=>Promise<unknown>,lineage?:Record<string,unknown>) {
  const digest=hash(input);
  const old=await assetEvent(tx,ctx.tenantId,operation,key);
  if(old) {
    if(old.digest!==digest || old.actorId!==ctx.userId) throw AppError.conflict('重复操作参数不一致','IDEMPOTENCY_CONFLICT');
    return old.result;
  }
  const result=await perform();
  await writeAssetEvent(tx,ctx.tenantId,{actorId:ctx.userId,operation,idempotencyKey:key,digest,result,lineage});
  return result;
}

async function lifecycle(tx:TenantTx,ctx:TenantContext,id:AssetId,action:AssetAction,input:AssetCommand) {
  const {tenantId}=ctx;
  await lockAssetWriter(tx,ctx);
  const [row]=await lockAssets(tx,tenantId,[id]);
  assertPermission(ctx,'asset.manage');
  if(!row)throw missing();
  // 清除重放仍须核实当前门店，禁止借幂等键跨范围读取结果。
  if(ctx.role!=='tenant_owner'&&(!ctx.storeId||row.storeId!==ctx.storeId))throw AppError.forbidden();
  return execute(tx,ctx,action,input.idempotencyKey,{id,input},async()=>{
    if(row.revision!==input.revision || row.currentAttempt || ['QUEUED','PROCESSING'].includes(row.analysis)) throw changed();
    if(row.status==='PURGED' || (action==='restore' && row.status==='ACTIVE') ||
      (action==='purge' && row.status==='ACTIVE') || (action==='trash' && row.status==='TRASHED')) throw changed();
    const refs=await activeAssetRefs(tx,tenantId,id);
    if(action==='trash' && refs.length && !input.archiveConfirmed) throw changed();
    const status=action==='restore'?'ACTIVE':refs.length?'ARCHIVED_REF':action==='purge'?'PURGED':'TRASHED';
    const trashUntil=status==='TRASHED'?new Date(+(await assetClock(tx))+7*86400000):null;
    if(status!=='ACTIVE') await detachAsset(tx,tenantId,id);
    if(status==='PURGED') await releaseAssetFiles(tx,tenantId,row);
    const revision=await updateAsset(tx,tenantId,id,input.revision,{status,trashUntil,
      ...(status==='PURGED'?{embedding:null,transcript:null,aiSummary:null,ocrText:null,semanticTags:[]}: {})});
    return {status,...revision};
  });
}

function slotVersion(items:AssetRow[]) {
  return items.length?Number.parseInt(hash(items.map(a=>[a.id,a.revision])).slice(0,12),16):0;
}

async function saveSlot(tx:TenantTx,ctx:TenantContext,slot:BrandAnchorSlot,input:AssetAnchors) {
  const {tenantId}=ctx;
  await lockAssetWriter(tx,ctx);
  const {storeId}=input.target;
  assertAssetTarget(ctx,storeId,true);
  if(storeId && (await storeRepository.findById(tx,tenantId,storeId,'share'))?.status!=='ACTIVE') throw missing();
  const scope=storeId??'BRAND_SHARED';
  const current=await anchorRows(tx,tenantId,scope,slot);
  const ids=input.items.map(i=>i.assetId);
  const rows=await lockAssets(tx,tenantId,[...ids,...current.map(i=>i.asset.id)]);
  for(const item of input.items) {
    const row=rows.find(r=>r.id===item.assetId);
    if(!row || !canAccessAsset(ctx,row,'read') || (row.storeId && row.storeId!==storeId)) throw missing();
    if(row.light==='BLOCKED'||row.status!=='ACTIVE') throw changed();
  }
  return execute(tx,ctx,'anchors',input.idempotencyKey,{slot,input},async()=>{
    if(slotVersion(current.map(i=>i.asset))!==input.revision ||
      input.items.some(i=>rows.find(r=>r.id===i.assetId)?.revision!==i.revision)) throw changed();
    await replaceAnchor(tx,tenantId,scope,slot,ids);
    return {slot,count:ids.length};
  });
}

export type OnGeoAnchorsBlockedHook = (
  tx: TenantTx,
  ctx: TenantContext,
  anchorPageIds: readonly string[],
) => Promise<(() => Promise<void>) | void>;

async function edit(
  db: LingShuDb,
  ctx: TenantContext,
  id: AssetId,
  input: AssetPatch,
  guard?: ComplianceGuardService,
  onGeoAnchorsBlocked?: OnGeoAnchorsBlockedHook,
) {
  const {tenantId}=ctx;
  const read=async(tx:TenantTx)=>{
    const [row]=await lockAssets(tx,tenantId,[id]);
    if(!row || !canAccessAsset(ctx,row,'edit') || row.status!=='ACTIVE') throw missing();
    if(input.target) {
      if(ctx.role!=='tenant_owner') throw AppError.forbidden();
      const store=input.target.storeId;
      if(store && (await storeRepository.findById(tx,tenantId,store,'share'))?.status!=='ACTIVE') throw missing();
    }
    return row;
  };
  const source=await withTenantTransaction(db,tenantId,async tx=>{
    await lockAssetWriter(tx,ctx);
    return read(tx);
  });
  const title=input.title??source.title, description=input.description??source.description, tags=input.tags??source.tags;
  if(!guard) throw AppError.of({code:'SYS_INTERNAL_ERROR',httpStatus:503,message:'合规体检暂不可用'});
  const result=await guard.checkFields(ctx,{channel:'GENERAL',fields:{title,description,tags,
    semanticTags:source.semanticTags,summary:source.aiSummary??'',ocr:source.ocrText??'',transcript:source.transcript??''}});
  const textLight=result.decision==='BLOCK'?'BLOCKED':result.decision==='WARN'?'WARNING':'PASS';
  const postCommitTasks: Array<() => Promise<void>> = [];
  const updated = await withTenantTransaction(db,tenantId,async tx=>{
    await lockAssetWriter(tx,ctx);
    const row=await read(tx);
    return execute(tx,ctx,'edit',input.idempotencyKey,{id,input},async()=>{
      if(row.revision!==input.revision || source.revision!==row.revision || row.currentAttempt) throw changed();
      const light=assetLight(row.mediaComplete,row.visualLight,textLight);
      if(light==='BLOCKED') {
        await detachAsset(tx,tenantId,id);
        // 932 双向闭环：素材复检变 BLOCKED 时同步下线所有引用该素材的线上 GEO 品牌名片并准备清公开缓存。
        if (onGeoAnchorsBlocked) {
          const refs = await activeAssetRefs(tx, tenantId, id);
          const geoAnchorIds = [
            ...new Set(
              refs
                .filter((r) => r.refType === 'GEO_ANCHOR_COVER' || r.refType === 'GEO_ANCHOR_QR')
                .map((r) => r.refId),
            ),
          ];
          if (geoAnchorIds.length > 0) {
            const hook = await onGeoAnchorsBlocked(tx, ctx, geoAnchorIds);
            if (hook) postCommitTasks.push(hook);
          }
        }
      }
      else if(input.target?.storeId) await detachAsset(tx,tenantId,id,input.target.storeId);
      return updateAsset(tx,tenantId,id,input.revision,{title,description,tags,shotRole:input.shotRole??row.shotRole,
        ...input.target,light,textLight,ruleVersion:result.snapshotVersion});
    });
  });
  await Promise.all(postCommitTasks.map((fn) => fn()));
  return updated;
}

async function batch(tx:TenantTx,ctx:TenantContext,input:AssetBatch,preview:boolean) {
  const {tenantId}=ctx;
  await lockAssetWriter(tx,ctx);
  const ids=input.items.map(i=>i.assetId);
  const rows=await lockAssets(tx,tenantId,ids);
  if(rows.length!==ids.length||rows.some(row=>!canAccessAsset(ctx,row,'manage')))throw missing();
  const validate=()=>{
    if(rows.some(r=>r.status!=='ACTIVE'||r.currentAttempt||['QUEUED','PROCESSING'].includes(r.analysis)
      ||r.revision!==input.items.find(i=>i.assetId===r.id)?.revision))throw changed();
  };
  if(preview) {
    validate();
    return batchAssetRefs(tx,tenantId,ids);
  }
  return execute(tx,ctx,'batchTrash',input.idempotencyKey,input,async()=>{
    validate();
    const refs=await batchAssetRefs(tx,tenantId,ids);
    return trashAssets(tx,tenantId,ids,new Set(refs.map(ref=>ref.assetId)));
  });
}

export function createAssetManagement(
  db:LingShuDb,
  guard?:ComplianceGuardService,
  cache?:import('@lingshu/compliance').VersionedSnapshotCache,
  onGeoAnchorsBlocked?:OnGeoAnchorsBlockedHook,
) {
  return {
    batch:(ctx:TenantContext,input:AssetBatch,preview:boolean)=>
      withTenantTransaction(db,ctx.tenantId,tx=>batch(tx,ctx,input,preview)),
    batchRestore:(ctx:TenantContext,input:AssetBatch)=>batchRestore(db,ctx,input),
    batchPurge:(ctx:TenantContext,input:AssetBatch)=>batchPurge(db,ctx,input),
    emptyTrash:(ctx:TenantContext,input:AssetEmptyTrash)=>emptyTrash(db,ctx,input),
    batchEdit:(ctx:TenantContext,input:AssetBatchEdit)=>batchEdit(db,ctx,input,guard,onGeoAnchorsBlocked),
    edit:(ctx:TenantContext,id:AssetId,input:AssetPatch)=>edit(db,ctx,id,input,guard,onGeoAnchorsBlocked),
    change:(ctx:TenantContext,id:AssetId,action:AssetAction,input:AssetCommand)=>
      withTenantTransaction(db,ctx.tenantId,tx=>lifecycle(tx,ctx,id,action,input)),
    references:(ctx:TenantContext,id:AssetId)=>withTenantTransaction(db,ctx.tenantId,async tx=>{
      await verifyActor(tx,ctx);
      const [row]=await lockAssets(tx,ctx.tenantId,[id]);
      if(!row || !canAccessAsset(ctx,row,'manage')) throw missing();
      return activeAssetRefs(tx,ctx.tenantId,id);
    }),
    save:(ctx:TenantContext,slot:BrandAnchorSlot,input:AssetAnchors)=>
      withTenantTransaction(db,ctx.tenantId,tx=>saveSlot(tx,ctx,slot,input)),
    anchors:async(ctx:TenantContext,storeId?:StoreId)=>{
      const version=storeId&&cache?(await cache.getSnapshot({tenantId:ctx.tenantId,channel:'GENERAL'})).version:'';
      return withTenantTransaction(db,ctx.tenantId,async tx=>{
      await verifyActor(tx,ctx);
      assertPermission(ctx,'workspace.chat');
      if(storeId && ctx.role!=='tenant_owner' && ctx.storeId!==storeId) throw AppError.forbidden();
      const rows=await anchorRows(tx,ctx.tenantId,storeId??'BRAND_SHARED');
      const brand=version&&!version.startsWith('degraded')?await anchorRows(tx,ctx.tenantId,'BRAND_SHARED'):[];
      return BrandAnchorSlotSchema.options.map(slot=>{
        const items=rows.filter(r=>r.slot===slot).map(r=>r.asset);
        const shared=brand.filter(r=>r.slot===slot&&r.asset.mediaComplete).map(r=>r.asset);
        const chosen=storeId&&items.length&&shared.length?
          pickAssetAnchor(ctx,storeId,version,items.filter(i=>i.mediaComplete),shared):null;
        const fallback=chosen&&shared.includes(chosen)?assetView(chosen,null):undefined;
        return AssetAnchorViewSchema.parse({slot,fallback,revision:slotVersion(items),items:items.map(i=>assetView(i,null))});
      });
      });
    },
  };
}
