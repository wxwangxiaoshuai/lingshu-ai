import {AppError,HoldIdSchema,type TenantContext,type UserId} from '@lingshu/shared';
import {assetRejection,checkpointAssetAttempt,finishAssetAttempt,recoveryRepository,unresolvedAssetAttempt,withTenantTransaction} from '@lingshu/db';
import type {Attempt,Execution,ExecutionDeps} from './execution.js';

/** 超时、断网和未知回执不能视作确定失败。仅接受明确拒绝派发的模型错误。 */
function rejected(code:string) {
  return ['MODEL_CAPABILITY_MISMATCH','MODEL_METER_INACTIVE','MODEL_NOT_FOUND',
    'MODEL_PROFILE_NOT_FOUND','MODEL_UNSUPPORTED_MEDIA_TYPE','MODEL_CIRCUIT_OPEN'].includes(code);
}

export function confirmedRejection(error:unknown) {
  return error instanceof AppError&&rejected(error.code);
}

export async function checkOriginalRejection(deps:ExecutionDeps,job:Execution,part:{claimId:string;modelKey:string}){
  const {tenantId,userId}=job.ctx;
  const code=await withTenantTransaction(deps.db,tenantId,tx=>assetRejection(tx,tenantId,{
    holdId:job.holdId,actorId:userId,modelKey:part.modelKey,claimId:part.claimId,
  }));
  return !!code&&rejected(code);
}

export async function releaseFailure(deps:ExecutionDeps,job:Execution,reason:string) {
  const {guard,ctx,attempt,holdId}=job;
  const {tenantId}=ctx;
  await guard.checkpoint('remote');
  if(attempt.phase==='EXECUTING'){
    await withTenantTransaction(deps.db,tenantId,tx=>checkpointAssetAttempt(tx,tenantId,attempt,
      'EXECUTING','RELEASING',{breakdown:{reason}}));
  }else if(attempt.phase!=='RELEASING')throw new Error('素材释放意图无效');
  const before=await deps.credit.getHoldById(ctx,holdId);
  if(before?.bizRefId!==attempt.id||before.meterKey!=='asset.understand')throw new Error('素材失败原单待核');
  if(before.status==='HELD'){
    await guard.checkpoint('remote');
    await deps.meter.markFeeUnknown(ctx,{kind:'model',holdId,actionId:attempt.id});
    await deps.meter.releaseConfirmedFailure(ctx,holdId,attempt.id,reason);
  }
  const [after,ledger]=await Promise.all([deps.credit.getHoldById(ctx,holdId),
    deps.credit.findLedgerByIdempotencyKey(ctx,'hold:commit:'+holdId)]);
  if(after?.status!=='RELEASED'||after.releaseReason!==reason||ledger)throw new Error('素材失败释放待核');
  await guard.checkpoint('remote');
  await withTenantTransaction(deps.db,tenantId,tx=>finishAssetAttempt(tx,tenantId,attempt,null));
}

export async function reportAttempt(deps:ExecutionDeps,ctx:TenantContext,attempt:Attempt) {
  const {tenantId}=ctx;
  const row=await withTenantTransaction(deps.db,tenantId,async tx=>{
    const current=await unresolvedAssetAttempt(tx,tenantId,attempt);
    if(!current||current.phase==='QUEUED')return;
    await recoveryRepository.discover(tx,tenantId,{kind:'ASSET_UNDERSTANDING',objectId:attempt.id,
      evidenceRef:'asset_attempt:'+attempt.id,ownerId:'usr_platform_oncall' as UserId,
      deadline:new Date(+current.createdAt+86400000)});
    return current;
  });
  if(!row?.holdId||row.phase!=='EXECUTING')return;
  const holdId=HoldIdSchema.parse(row.holdId);
  const hold=await deps.credit.getHoldById(ctx,holdId);
  if(hold?.status==='HELD'&&hold.bizRefId===attempt.id&&hold.meta.modelDispatch&&!hold.meta.pendingFee)
    await deps.meter.markFeeUnknown(ctx,{kind:'model',holdId,actionId:attempt.id});
}
