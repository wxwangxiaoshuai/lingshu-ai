import {createHash} from 'node:crypto';
import {saveAssetReceipt,withTenantTransaction,type LingShuDb} from '@lingshu/db';
import {AssetReceiptSchema,createLogger,type TenantContext} from '@lingshu/shared';

const logger=createLogger('asset-receipt');
type Charge={invocationId:string;modelKey:string;points:number;costCnyMicros:number};

/** 成功回执先交给原单。持久化异常仍将原始响应交回执行器，避免路由器误判失败后重发。 */
export async function recordAssetReceipt(db:LingShuDb,ctx:TenantContext,holdId:string,claimId:string,
  raw:unknown,charge:Charge) {
  let digest='asset:unverified';
  try{
    const value=raw as {object?:{summary?:string};vectors?:number[][];markdown?:string;text?:string};
    const output=value.object?{step:value.object.summary?'SUMMARY':'VISION',value:value.object}:
      value.vectors?{step:'EMBEDDING',value:value.vectors[0]}:
      value.markdown!==undefined?{step:'OCR',value:value.markdown}:{step:'ASR',value:value.text};
    const receipt=AssetReceiptSchema.parse({fee:{...charge,capabilityFamily:output.step},output});
    digest='asset:'+createHash('sha256').update(JSON.stringify(receipt.output)).digest('hex');
    await withTenantTransaction(db,ctx.tenantId,tx=>saveAssetReceipt(tx,ctx.tenantId,{
      holdId,actorId:ctx.userId,claimId,modelKey:charge.modelKey,step:output.step,receipt,
    }));
  }catch{
    logger.warn({traceId:ctx.traceId,tenantId:ctx.tenantId,claimId},'素材回执等待执行器持久化');
  }
  return digest;
}
