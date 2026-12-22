import {checkOriginalRejection,confirmedRejection,releaseFailure,reportAttempt} from './recovery.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {AppError,RedisKeys,AssetIdSchema,FileIdSchema,HoldIdSchema,PlanCodeSchema,StoreIdSchema,TenantIdSchema,
  UserIdSchema,UserRoleSchema,type JobQueuePort,type TenantContext,type TenantId,type TraceId} from '@lingshu/shared';
import {assetWorkerCapacity,checkpointAssetAttempt,claimAssetAttempt,declineAssetAttempt,fileRepository,lockAssets,
  nextQueuedAssetAttempt,storeRepository,tenantRepository,userRepository,withTenantTransaction,type AssetRow} from '@lingshu/db';
import {deliverAssetAttempt} from './delivery.js';
import type {DistributedLockPort,JobHandler,LeaseGuard} from '@lingshu/redis';
import type {ComplianceGuardService} from '@lingshu/compliance';
import type {StorageProviderRegistry} from '../infra/storage/storage-provider.port.js';
import type {CompensationDeps} from './compensation.js';
import {priceMedia,type AssetQuoteDependencies} from './quote.js';
import {feeVersion} from './submit.js';
import {manifest,executeSteps,type Attempt,type Execution} from './execution.js';
import {extractAssetInputs} from './media-probe.js';
import {publish} from './settlement.js';
import type {OnGeoAnchorsBlockedHook} from './manage.js';
import {lockAssetWriter} from './write-context.js';
import {canAccessAsset} from './domain/policy.js';

interface Deps extends CompensationDeps,AssetQuoteDependencies {
  lock:DistributedLockPort;
  storage:StorageProviderRegistry;
  compliance:ComplianceGuardService;
  queue?:JobQueuePort;
  onGeoAnchorsBlocked?:OnGeoAnchorsBlockedHook;
}
type Claimed={ctx:TenantContext;attempt:Attempt;asset:AssetRow;guard:LeaseGuard};
const payload=z.object({assetId:AssetIdSchema,attemptId:z.string().uuid(),generation:z.number().int().positive()});

async function claim(deps:Deps,tenantId:TenantId,traceId:TraceId,input:z.infer<typeof payload>,guard:LeaseGuard){
  return withTenantTransaction(deps.db,tenantId,async tx=>{
    const [asset]=await lockAssets(tx,tenantId,[input.assetId]);
    if(!asset||asset.currentAttempt!==input.attemptId)return;
    const attempt=await claimAssetAttempt(tx,tenantId,{id:input.attemptId,assetId:asset.id});
    if(!attempt)return;
    const userId=UserIdSchema.parse(attempt.actorId);
    const user=await userRepository.findById(tx,tenantId,userId);
    const tenant=await tenantRepository.findById(tx,tenantId);
    const role=UserRoleSchema.parse(user?.role);
    const planCode=PlanCodeSchema.parse(tenant?.entitlementsSnapshot.planCode);
    const ctx={tenantId,traceId,userId,role,entitlements:{planCode},storeId:user?.storeId?StoreIdSchema.parse(user.storeId):undefined};
    if(attempt.phase==='QUEUED'&&(!canAccessAsset(ctx,asset,'understand')||user?.status!=='ACTIVE'||tenant?.isFrozen)){
      await declineAssetAttempt(tx,tenantId,attempt,'FORBIDDEN');
      return;
    }
    return {ctx,asset,attempt,guard};
  });
}

async function original(deps:Deps,job:Claimed){
  const {asset,ctx,guard}=job;
  const file=await withTenantTransaction(deps.db,ctx.tenantId,tx=>
    fileRepository.findById(tx,ctx.tenantId,FileIdSchema.parse(asset.fileId)));
  if(!file||file.status!=='CONFIRMED')throw new Error('原件不可用');
  await guard.checkpoint('remote');
  const data=await deps.storage.get(file.providerCode).getObjectBuffer(file.objectKey);
  if(createHash('sha256').update(data).digest('hex')!==asset.fingerprint)throw new Error('原件指纹不一致');
  return extractAssetInputs(data,asset,guard.signal);
}

async function authorizeHold(deps:Deps,job:Claimed,lookup:()=>Promise<unknown>){
  const {ctx,asset,attempt}=job;
  const {tenantId}=ctx;
  // 崩溃重入 HOLDING 时也需复查权限。已有原单仅走核账，不重新冻结。
  try {
    const next=await withTenantTransaction(deps.db,tenantId,async tx=>{
      await lockAssetWriter(tx,ctx);
      const [live]=await lockAssets(tx,tenantId,[asset.id]);
      const scope=live?.storeId??ctx.storeId;
      if(!live||live.currentAttempt!==attempt.id||!canAccessAsset(ctx,live,'understand')||
        (scope&&(await storeRepository.findById(tx,tenantId,StoreIdSchema.parse(scope),'share'))?.status!=='ACTIVE'))
        throw AppError.forbidden();
      if(attempt.phase==='HOLDING')return attempt;
      if(!await assetWorkerCapacity(tx,tenantId))return;
      return checkpointAssetAttempt(tx,tenantId,attempt,'QUEUED','HOLDING');
    });
    return next;
  }catch(error){
    if(!(error instanceof AppError)||error.httpStatus!==403||await lookup())throw error;
    await withTenantTransaction(deps.db,tenantId,async tx=>{
      if(attempt.phase==='HOLDING')await checkpointAssetAttempt(tx,tenantId,attempt,'HOLDING','QUEUED');
      await declineAssetAttempt(tx,tenantId,attempt,error.code);
    });
    return;
  }
}

async function reserve(deps:Deps,job:Claimed){
  const {ctx,asset,guard}=job;
  let {attempt}=job;
  const {tenantId}=ctx;
  const lookup=()=>deps.creditStore.withTenantTx(tenantId,tx=>
    deps.creditStore.findHoldByIdempotencyKey(tx,tenantId,attempt.id));
  const existing=await lookup();
  if(existing&&(existing.bizRefId!==attempt.id||existing.meterKey!=='asset.understand'||existing.status!=='HELD'))
    throw new Error('原预冻结单待核');
  let holdId=existing?.id;
  if(!holdId){
    const next=await authorizeHold(deps,job,lookup);
    if(!next)return;
    attempt=next;
    await guard.checkpoint('remote');
    try {
      const [quote]=await priceMedia(deps,[asset],ctx.entitlements!.planCode!);
      if(!quote||feeVersion(quote)!==attempt.feeVersion)throw AppError.conflict('素材计价已变化');
      holdId=(await deps.meter.estimateAndHold(ctx,{meterKey:'asset.understand',estimatedUsage:quote.estimatedUsage,
        bizRefId:attempt.id,idempotencyKey:attempt.id,ttlSeconds:300})).holdId;
    } catch(error){
      if(!(error instanceof AppError)||![402,403,409,429,503].includes(error.httpStatus)||await lookup())throw error;
      await withTenantTransaction(deps.db,tenantId,async tx=>{
        await checkpointAssetAttempt(tx,tenantId,attempt,'HOLDING','QUEUED');
        if(error.httpStatus!==429)await declineAssetAttempt(tx,tenantId,attempt,error.code);
      });
      return;
    }
  }
  await guard.checkpoint('remote');
  return withTenantTransaction(deps.db,tenantId,tx=>checkpointAssetAttempt(tx,tenantId,attempt,
    'HOLDING','EXECUTING',{holdId}));
}

async function processJob(deps:Deps,job:Claimed){
  const {ctx,guard}=job;
  let {attempt}=job;
  if(attempt.phase==='QUEUED'||attempt.phase==='HOLDING'){
    const next=await reserve(deps,job);
    if(!next)return;
    attempt=next;
  }
  const holdId=HoldIdSchema.parse(attempt.holdId);
  const exec:Execution={...job,attempt,holdId};
  if(attempt.phase==='RELEASING'){
    const {reason}=z.object({reason:z.string().min(1)}).parse(attempt.breakdown);
    return releaseFailure(deps,exec,reason);
  }
  if(attempt.phase==='EXECUTING'){
    const pending=manifest.parse(attempt.steps).filter(p=>p.state==='SENT');
    if(pending.length>1)throw new Error('存在多个在途步骤');
    const sent=pending[0];
    if(sent&&await checkOriginalRejection(deps,exec,sent)){
      const saved=z.object({claimId:z.literal(sent.claimId)}).safeParse(attempt.breakdown);
      const cached=await deps.redis.get(RedisKeys.externalOperationReceipt(ctx.tenantId,attempt.id,sent.claimId));
      if(saved.success||cached)throw new Error('原请求成功和拒绝证据冲突');
      return releaseFailure(deps,exec,'ASSET_MODEL_REJECTED');
    }
    // 续租失联即中止后续派发，由同一尝试重新核账。
    const abort=new AbortController();
    exec.guard={signal:AbortSignal.any([guard.signal,abort.signal]),checkLocal:()=>guard.checkLocal(),
      checkpoint:async mode=>{abort.signal.throwIfAborted();await guard.checkpoint(mode);}};
    const renew=async()=>{
      await exec.guard.checkpoint('remote');
      const lease=await deps.meter.renewHold(ctx,{holdId,extendSeconds:300});
      if(!lease.renewed)throw new Error('素材冻结单未续期');
    };
    const timer=setInterval(()=>void renew().catch(()=>abort.abort()),60000);
    try{
      let media;
      try{media=await original(deps,{...job,guard:exec.guard});}
      catch(error){
        const hold=await deps.credit.getHoldById(ctx,holdId);
        if(hold?.status==='HELD'&&!hold.meta.modelDispatch&&!hold.meta.pendingFee)
          return releaseFailure(deps,exec,'ASSET_DECODE_FAILED');
        throw error;
      }
      try{exec.attempt=await executeSteps(deps,exec,media);}
      catch(error){
        if(confirmedRejection(error))return releaseFailure(deps,exec,'ASSET_MODEL_REJECTED');
        throw error;
      }
    }finally{clearInterval(timer);}
  }
  await publish(deps,exec);
}

export function createAssetWorker(deps:Deps):JobHandler {
  return async({envelope,logger})=>{
    const tenantId=TenantIdSchema.parse(envelope.tenantId);
    const {traceId}=envelope;
    const input=payload.parse(envelope.payload);
    if(input.attemptId!==envelope.idempotencyKey)throw AppError.forbidden();
    return deps.lock.withLock({target:{scope:'tenant',tenantId,resource:'asset:'+input.assetId+':'+input.attemptId},
      traceId,ttlMs:30000,autoRenew:true,maxDurationMs:'until-release'},async guard=>{
      const job=await claim(deps,tenantId,traceId,input,guard);
      if(!job)return {skipped:true};
      let releasedSlot=false;
      try{
        await processJob(deps,job);
        releasedSlot=true;
      }catch(error){
        logger.warn({tenantId,traceId,attemptId:input.attemptId,phase:job.attempt.phase},'素材任务等待恢复');
        if(job.attempt.phase==='QUEUED'&&error instanceof AppError&&error.httpStatus!==429){
          const declined=await withTenantTransaction(deps.db,tenantId,tx=>
            declineAssetAttempt(tx,tenantId,job.attempt,error.code));
          if(declined){
            releasedSlot=true;
            return {declined:true};
          }
        }
        await reportAttempt(deps,job.ctx,job.attempt);
        throw new Error('素材任务待核账');
      }finally{
        // 槽位释放后立即唤醒同租户最早一条排队任务，避免批量理解依赖定时扫表造成小时级延迟。
        if(releasedSlot&&deps.queue){
          const nextId=await withTenantTransaction(deps.db,tenantId,tx=>nextQueuedAssetAttempt(tx,tenantId)).catch(()=>null);
          if(nextId&&nextId!==input.attemptId){
            await deliverAssetAttempt(deps.db,deps.queue,tenantId,traceId,nextId,true)
              .catch(()=>logger.warn({tenantId,traceId,attemptId:nextId},'槽位释放唤醒排队素材失败，等待分钟级巡检'));
          }
        }
      }
      return {attemptId:input.attemptId};
    });
  };
}
