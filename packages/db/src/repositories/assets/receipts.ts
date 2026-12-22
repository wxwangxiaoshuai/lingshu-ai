import {createHash} from 'node:crypto';
import {eq} from 'drizzle-orm';
import {AppError,AssetReceiptSchema,type AssetRecovery,type TenantId,type UserId} from '@lingshu/shared';
import type {TenantTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import {modelInvocationLogs as calls} from '../../schema/model-runtime.js';
import {recoveryCases as cases} from '../../schema/recovery.js';
import {recoveryRepository} from '../recovery.repository.js';
import {saveAssetReceipt} from './attempts.js';

/** 平台只能补回与模型原始结果摘要一致的内容，费用、主体和模型均从原调用读取。 */
export async function supplementAssetReceipt(tx:TenantTx,tenantId:TenantId,input:AssetRecovery,actor:UserId) {
  const {attemptId,caseId,claimId,invocationId,round,revision,output}=input;
  if(tenantId!==input.tenantId)throw AppError.forbidden();
  const digest=createHash('sha256').update(JSON.stringify(output)).digest('hex');
  const rows=await tx.select({id:calls.id,holdId:calls.parentHoldId,modelKey:calls.modelKey,
    actorId:calls.userId,points:calls.computedPoints,costCnyMicros:calls.costCnyMicros,
    digest:calls.redactedResponseBody}).from(calls)
    .where(tenantWhere(calls,tenantId,eq(calls.idempotencyKey,claimId),eq(calls.status,'SUCCEEDED'),
      eq(calls.billingMode,'AGGREGATED_SUB_CALL'),eq(calls.parentBizKey,'asset.understand'),
      eq(calls.chargedPoints,0),eq(calls.costUnpriced,false))).limit(2);
  const [call]=rows;
  if(rows.length!==1||!call?.holdId||call.id!==invocationId||call.digest!=='asset:'+digest||call.points===null)
    throw AppError.conflict('原模型调用凭据缺失或冲突');
  const [incident]=await tx.select({id:cases.id}).from(cases).where(tenantWhere(cases,tenantId,
    eq(cases.id,caseId),eq(cases.kind,'ASSET_UNDERSTANDING'),eq(cases.objectId,attemptId)));
  if(!incident)throw AppError.conflict('案件与素材尝试不匹配');
  const {modelKey,points,costCnyMicros,holdId,actorId}=call;
  const receipt=AssetReceiptSchema.parse({output,fee:{invocationId,modelKey,points,costCnyMicros,capabilityFamily:output.step}});
  const saved=await saveAssetReceipt(tx,tenantId,{holdId,actorId,claimId,modelKey,step:output.step,receipt});
  if(saved!==attemptId)throw AppError.conflict('回执不属于当前任务');
  return recoveryRepository.command(tx,tenantId,{action:'REQUEST_REVIEW',tenantId,caseId,round,revision,
    idempotencyKey:'asset:'+claimId,evidenceRef:'asset:'+claimId+':'+digest},actor);
}

/** 只接受同一父单、同一子请求唯一的原始拒绝记录。超时、取消、缺记录或多条均保持待核。 */
export async function assetRejection(tx:TenantTx,tenantId:TenantId,input:{
  claimId:string;holdId:string;actorId:string;modelKey:string;
}) {
  const rows=await tx.select({status:calls.status,error:calls.errorCode,actorId:calls.userId,
    modelKey:calls.modelKey,parent:calls.parentHoldId,mode:calls.billingMode,biz:calls.parentBizKey,
    charged:calls.chargedPoints,ledger:calls.ledgerId,trace:calls.fallbackTraceJson})
    .from(calls).where(tenantWhere(calls,tenantId,eq(calls.idempotencyKey,input.claimId))).limit(2);
  const [row]=rows;
  if(rows.length!==1||row?.status!=='FAILED'||row.actorId!==input.actorId||row.modelKey!==input.modelKey||
    row.parent!==input.holdId||row.mode!=='AGGREGATED_SUB_CALL'||row.biz!=='asset.understand'||
    row.charged!==0||row.ledger||row.trace.length!==1||row.trace[0]?.status!=='FAILED'||
    row.trace[0].errorCode!==row.error)return null;
  return row.error;
}
