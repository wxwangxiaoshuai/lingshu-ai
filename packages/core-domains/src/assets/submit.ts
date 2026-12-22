import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import {AppError,type JobQueuePort,type TenantContext,type AssetUnderstandRequest,type Logger} from '@lingshu/shared';
import {assetEvent,lockAssets,queueAssetAttempts,withTenantTransaction} from '@lingshu/db';
import {execute} from './manage.js';
import {lockAssetWriter,verifyActor} from './write-context.js';
import {canAccessAsset} from './domain/policy.js';
import {prepareAssetQuote,unavailable,type AssetQuoteDependencies} from './quote.js';
import {deliverAssetAttempt} from './delivery.js';

type Deps=AssetQuoteDependencies&{queue?:JobQueuePort;logger:Logger};
const resultSchema=z.object({attemptIds:z.array(z.string().uuid())});
const operation='understand';

export function feeVersion(estimate:Awaited<ReturnType<typeof prepareAssetQuote>>['estimates'][number]) {
  const versions=estimate.breakdown.map(i=>[i.step,i.meterKey,i.version,i.points,i.costCnyMicros]);
  return createHash('sha256').update(JSON.stringify([estimate.parentVersion,versions])).digest('hex');
}

async function replay(deps:Deps,ctx:TenantContext,input:AssetUnderstandRequest) {
  return withTenantTransaction(deps.db,ctx.tenantId,async tx=>{
    await verifyActor(tx,ctx);
    const old=await assetEvent(tx,ctx.tenantId,operation,input.idempotencyKey);
    if(!old)return;
    if(old.actorId!==ctx.userId||old.digest!==createHash('sha256').update(JSON.stringify(input)).digest('hex'))
      throw AppError.conflict('重复操作参数不一致','IDEMPOTENCY_CONFLICT');
    return resultSchema.parse(old.result);
  });
}

async function submit(deps:Deps,ctx:TenantContext,input:AssetUnderstandRequest) {
  const {quote,estimates,plan}=await prepareAssetQuote(deps,ctx,{items:input.items});
  if(quote.points>input.maxPoints)throw AppError.conflict('预估积分已变化，请重新确认');
  if(!quote.affordable)throw AppError.insufficientCredits();
  if(!deps.queue)throw unavailable();
  return withTenantTransaction(deps.db,ctx.tenantId,async tx=>{
    const tenant=await lockAssetWriter(tx,ctx);
    if(plan!==tenant.entitlementsSnapshot.planCode)throw AppError.conflict('套餐已变化，请重新估价');
    return resultSchema.parse(await execute(tx,ctx,operation,input.idempotencyKey,input,async()=>{
      const rows=await lockAssets(tx,ctx.tenantId,input.items.map(i=>i.assetId));
      if(rows.length!==input.items.length||rows.some(r=>!canAccessAsset(ctx,r,'understand')))throw AppError.forbidden();
      const attempts=input.items.map((item,i)=>{
        const estimate=estimates[i]!;
        const steps=estimate.breakdown.map(b=>({step:b.step,modelKey:b.meterKey,claimId:randomUUID(),state:'NEW'}));
        return {...item,id:randomUUID(),actorId:ctx.userId,feeVersion:feeVersion(estimate),steps};
      });
      await queueAssetAttempts(tx,ctx.tenantId,attempts);
      return {attemptIds:attempts.map(a=>a.id)};
    }));
  });
}

export function createAssetSubmission(deps:Deps) {
  return async(ctx:TenantContext,input:AssetUnderstandRequest)=>{
    const old=await replay(deps,ctx,input);
    if(old)return old;
    const result=await submit(deps,ctx,input).catch(async error=>{
      // 同键并行请求可能在报价前已被首个事务推进版本。
      const committed=await replay(deps,ctx,input);
      if(committed)return committed;
      throw error;
    });
    const {tenantId,traceId}=ctx;
    // 单批最多 20 个，仅两路向队列投递。事务已提交时由到期扫描补发。
    const pending=[...result.attemptIds];
    const send=async()=>{
      for(let id=pending.shift();id;id=pending.shift()){
        try{await deliverAssetAttempt(deps.db,deps.queue!,tenantId,traceId,id);}
        catch{deps.logger.warn({tenantId,traceId,attemptId:id},'素材理解投递待补发');}
      }
    };
    await Promise.all([send(),send()]);
    return result;
  };
}
