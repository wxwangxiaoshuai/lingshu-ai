import {reserveAssetDelivery,withTenantTransaction,type LingShuDb} from '@lingshu/db';
import {
  ASYNC_WORKLOAD_JOB_NAMES,buildFreshDeliveryId,JOB_QUEUES,type JobQueuePort,type TenantId,type TraceId,
} from '@lingshu/shared';

/** 先持久化下一次补发时间。队列响应丢失时仍按同一尝试核账，不能把投递编号当计费键。 */
export async function deliverAssetAttempt(db:LingShuDb,queue:JobQueuePort,tenantId:TenantId,
  traceId:TraceId,attemptId:string,immediate=false) {
  const next=await withTenantTransaction(db,tenantId,tx=>reserveAssetDelivery(tx,tenantId,attemptId,immediate));
  if(!next)return;
  return queue.enqueue(JOB_QUEUES.ASYNC_WORKLOAD,ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND,{
    traceId,tenantId,idempotencyKey:attemptId,deliveryId:buildFreshDeliveryId(),triggerSource:'event',
    payload:{attemptId,assetId:next.assetId,generation:next.generation},
  });
}
