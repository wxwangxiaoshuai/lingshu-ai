import {checkpointAssetAttempt,finishAssetAttempt,withTenantTransaction} from '@lingshu/db';
import type {createCreditService} from '../credit/credit.service.js';
import type {CreditStorePort} from '../credit/credit.store.js';
import {recoverPrepared,type Execution,type ExecutionDeps} from './execution.js';
import {reportAttempt} from './recovery.js';

export type CompensationDeps=ExecutionDeps&{
  creditStore:CreditStorePort;
  refundConsumption:ReturnType<typeof createCreditService>['refundConsumption'];
};

async function verifiedDebit(deps:CompensationDeps,job:Execution){
  const {ctx,holdId,attempt}=job;
  const [hold,entry]=await Promise.all([deps.credit.getHoldById(ctx,holdId),
    deps.credit.findLedgerByIdempotencyKey(ctx,'hold:commit:'+holdId)]);
  if(attempt.holdId!==holdId||hold?.bizRefId!==attempt.id||hold.meterKey!=='asset.understand'||
    hold.status!=='COMMITTED'||!entry||entry.id!==hold.ledgerId||entry.holdId!==holdId||
    entry.meterKey!==hold.meterKey||entry.entryType!=='CONSUME'||entry.deltaPoints>=0||
    hold.actualPoints!==-entry.deltaPoints)throw new Error('素材回冲原账待核');
  return entry;
}

/** 再次读取独立的分步回执和原消费。只有两份结果均无法校验时才封闭发布路径。 */
export async function compensate(deps:CompensationDeps,job:Execution) {
  const {ctx,attempt,guard}=job;
  const {tenantId}=ctx;
  if(attempt.phase!=='SETTLING'&&attempt.phase!=='REFUNDING')throw new Error('素材结算待核');
  const entry=await verifiedDebit(deps,job);
  if(attempt.phase==='SETTLING'){
    await reportAttempt(deps,ctx,attempt);
    await guard.checkpoint('remote');
    await withTenantTransaction(deps.db,tenantId,async tx=>{
      const current=await checkpointAssetAttempt(tx,tenantId,attempt,'SETTLING','REFUNDING',{consumptionId:entry.id});
      try{recoverPrepared({...job,attempt:current});}
      catch{return;}
      throw new Error('素材副本可恢复，取消回冲');
    });
  }else if(attempt.consumptionId!==entry.id)throw new Error('原消费标识冲突');
  await guard.checkpoint('remote');
  const original=await verifiedDebit(deps,job);
  if(original.id!==entry.id||original.deltaPoints!==entry.deltaPoints)throw new Error('素材原账已变化');
  const total=()=>deps.creditStore.withTenantTx(tenantId,tx=>
    deps.creditStore.sumRefundedByRelatedLedgerId(tx,tenantId,entry.id));
  // 由积分域在账户锁内计算剩余额度，已部分回冲时不能重复返还。
  let refundId:string|null=null;
  if(await total() < -entry.deltaPoints){
    const refunded=await deps.refundConsumption(ctx,{originalLedgerId:entry.id,
      idempotencyKey:'asset:refund:'+entry.id,reason:'素材分析结果及分步副本均不可恢复'});
    refundId=refunded.ledgerId;
  }
  if(await total()!==-entry.deltaPoints)throw new Error('素材补偿到账待核');
  await guard.checkpoint('remote');
  await withTenantTransaction(deps.db,tenantId,tx=>finishAssetAttempt(tx,tenantId,attempt,null,entry.id,refundId));
}
