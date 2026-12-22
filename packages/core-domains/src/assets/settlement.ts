import {compensate,type CompensationDeps} from './compensation.js';
import {AssetIdSchema} from '@lingshu/shared';
import {activeAssetRefs,checkpointAssetAttempt,detachAsset,finishAssetAttempt,lockAssetQuota,lockAssets,storeRepository,withTenantTransaction} from '@lingshu/db';
import type {ComplianceGuardService} from '@lingshu/compliance';
import {StoreIdSchema} from '@lingshu/shared';
import {assetLight} from './domain/policy.js';
import {writeAnalysisCache,recoverPrepared,type Execution,type Prepared} from './execution.js';
import type {OnGeoAnchorsBlockedHook} from './manage.js';

type Deps=CompensationDeps&{compliance:ComplianceGuardService;onGeoAnchorsBlocked?:OnGeoAnchorsBlockedHook};

async function check(deps:Deps,job:Execution,data:Prepared) {
  const {title,description,tags}=job.asset;
  const result=await deps.compliance.checkFields(job.ctx,{channel:'GENERAL',fields:{
    title,description,tags,semanticTags:data.summary.tags,summary:data.summary.summary,ocr:data.ocr,transcript:data.transcript,
  }});
  const textLight=result.decision==='BLOCK'?'BLOCKED':result.decision==='WARN'?'WARNING':'PASS';
  return {textLight,light:assetLight(true,data.visual,textLight),ruleVersion:result.snapshotVersion} as const;
}

async function settle(deps:Deps,job:Execution,data:Prepared) {
  const {holdId,ctx,attempt}=job;
  const actualPoints=data.fees.reduce((n,i)=>n+i.points,0);
  const costCnyMicros=data.fees.reduce((n,i)=>n+i.costCnyMicros,0);
  const bill=()=>deps.credit.getHoldById(ctx,holdId);
  const debit=()=>deps.credit.findLedgerByIdempotencyKey(ctx,'hold:commit:'+holdId);
  const [before,entry]=await Promise.all([bill(),debit()]);
  if(!before||before.bizRefId!==attempt.id||before.meterKey!=='asset.understand')throw new Error('父单身份待核');
  if(before.status==='HELD'&&!entry){
    await job.guard.checkpoint('remote');
    await deps.meter.settleAggregatedCommit(ctx,{holdId,actualPoints,costCnyMicros,breakdown:data.fees});
  }
  // 响应成功也必须回查，不能只凭队列执行结果或零消耗提示发布。
  const [after,ledger]=await Promise.all([bill(),debit()]);
  if(after?.status==='RELEASED'&&after.releaseReason==='ZERO_USAGE'&&!ledger&&actualPoints===0)return null;
  if(after?.status!=='COMMITTED'||!ledger||ledger.id!==after.ledgerId||ledger.holdId!==holdId||
    ledger.entryType!=='CONSUME'||ledger.meterKey!==before.meterKey||ledger.deltaPoints!==-actualPoints||
    ledger.costCnyMicros!==costCnyMicros||after.actualPoints!==actualPoints||actualPoints<=0)
    throw new Error('素材消费流水待核');
  return ledger.id;
}

export async function publish(deps:Deps,job:Execution) {
  const {ctx,asset}=job;
  let attempt=job.attempt;
  if(attempt.phase==='REFUNDING')return compensate(deps,job);
  let data:Prepared;
  try{data=recoverPrepared(job);}
  catch(error){
    if(attempt.phase!=='SETTLING')throw error;
    return compensate(deps,job);
  }
  if(attempt.phase==='PREPARED'){
    await check(deps,job,data);
    await job.guard.checkpoint('remote');
    attempt=await withTenantTransaction(deps.db,ctx.tenantId,tx=>
      checkpointAssetAttempt(tx,ctx.tenantId,attempt,'PREPARED','SETTLING'));
  }
  if(attempt.phase!=='SETTLING')throw new Error('素材结算意图不匹配');
  const consumptionId=await settle(deps,job,data);
  const review=await check(deps,job,data);
  await job.guard.checkpoint('remote');
  const postCommitTasks: Array<() => Promise<void>> = [];
  await withTenantTransaction(deps.db,ctx.tenantId,async tx=>{
    // 与 publishAnchorPage / manage.edit 统一顶级锁序：先持租户资产咨询锁，杜绝跨表 AB-BA 死锁。
    await lockAssetQuota(tx,ctx.tenantId);
    const [row]=await lockAssets(tx,ctx.tenantId,[asset.id]);
    if(!row||row.currentAttempt!==attempt.id||row.fingerprint!==asset.fingerprint||row.revision!==asset.revision||
      row.storeId!==asset.storeId||row.status!=='ACTIVE')throw new Error('素材已变更，等待复核');
    if(row.storeId&&(await storeRepository.findById(tx,ctx.tenantId,StoreIdSchema.parse(row.storeId),'share'))?.status!=='ACTIVE')
      throw new Error('素材门店待复核');
    if(review.light==='BLOCKED'){
      const parsedAssetId=AssetIdSchema.parse(asset.id);
      await detachAsset(tx,ctx.tenantId,parsedAssetId);
      // 932 双向闭环：异步理解复检变 BLOCKED 时，同事务下线所有引用该素材的线上 GEO 名片并准备提交后失效公开缓存。
      if(deps.onGeoAnchorsBlocked){
        const refs=await activeAssetRefs(tx,ctx.tenantId,parsedAssetId);
        const geoAnchorIds=[...new Set(refs.filter(r=>r.refType==='GEO_ANCHOR_COVER'||r.refType==='GEO_ANCHOR_QR').map(r=>r.refId))];
        if(geoAnchorIds.length>0){
          const hook=await deps.onGeoAnchorsBlocked(tx,ctx,geoAnchorIds);
          if(hook)postCommitTasks.push(hook);
        }
      }
    }
    await writeAnalysisCache(tx,{...job,attempt});
    await finishAssetAttempt(tx,ctx.tenantId,attempt,{consumptionId,publication:{...review,
      aiSummary:data.summary.summary,ocrText:data.ocr||null,semanticTags:data.summary.tags,shotRole:data.summary.shotRole,
      transcript:data.transcript||null,visualLight:data.visual,embedding:data.vector,modelVersion:data.model}});
  });
  await Promise.all(postCommitTasks.map(fn=>fn()));
}
