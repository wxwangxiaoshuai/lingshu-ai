import {createHash,randomUUID} from 'node:crypto';
import {expect} from 'vitest';
import {ASYNC_WORKLOAD_JOB_NAMES,buildFreshDeliveryId,createLogger,JOB_QUEUES,
  type TenantContext,type HoldId,type AssetId} from '@lingshu/shared';
import type {createDbPool} from '@lingshu/db';
import type {JobHandler} from '@lingshu/redis';

type Pool=ReturnType<typeof createDbPool>;
type Open=()=>Promise<{holdId:HoldId;actionId:string}>;

/** 预置持久化回执，验证断电后的真实结算、发布与缓存。此用例不代表供应商识别成功。 */
export async function checkPublication(ctx:TenantContext,assetId:AssetId,open:Open,worker:JobHandler,
  admin:Pool,schema:string) {
  const {holdId,actionId:id}=await open();
  const {tenantId,traceId}=ctx;
  const fees=['ASR','SUMMARY','EMBEDDING'].map(capabilityFamily=>({
    invocationId:randomUUID(),modelKey:'test.'+capabilityFamily,capabilityFamily,points:1,costCnyMicros:10,
  }));
  const snapshot={summary:{summary:'门店介绍',tags:['门店'],shotRole:'GENERAL'},ocr:'',transcript:'欢迎光临',
    model:'test.EMBEDDING',vector:[1,...Array(1023).fill(0)],visual:'PASS',fees};
  const steps=fees.map(f=>({step:f.capabilityFamily,modelKey:f.modelKey,claimId:randomUUID(),state:'DONE',
    receipt:{fee:f,output:{step:f.capabilityFamily,value:f.capabilityFamily==='ASR'?snapshot.transcript:
      f.capabilityFamily==='SUMMARY'?snapshot.summary:snapshot.vector}}}));
  const checksum=createHash('sha256').update(JSON.stringify([tenantId,assetId,'test',id,1,holdId,snapshot])).digest('hex');
  await admin.pool.query('update '+schema+".media_assets set analysis='PROCESSING',current_attempt=$1,revision=2,duration_ms=1000 where id=$2 and tenant_id=$3",
    [id,assetId,tenantId]);
  await admin.pool.query('insert into '+schema+'.asset_attempts (tenant_id,id,asset_id,input_revision,actor_id,fee_version,'+
    "hold_id,phase,epoch,dispatch_generation,due_at,steps,snapshot,checksum,breakdown) values($1,$2,$3,1,$4,'1',$5,'PREPARED',0,1,now(),$6,$7,$8,$9)",
    [tenantId,id,assetId,ctx.userId,holdId,JSON.stringify(steps),{damaged:true},checksum,JSON.stringify(fees)]);
  const run=()=>worker({jobId:id,jobName:ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND,attempt:1,maxAttempts:3,
    queueName:JOB_QUEUES.ASYNC_WORKLOAD,logger:createLogger('asset-recovery-test'),envelope:{
      traceId,tenantId,idempotencyKey:id,deliveryId:buildFreshDeliveryId(),enqueuedAt:new Date().toISOString(),
      triggerSource:'event',payload:{attemptId:id,assetId,generation:1},
    }});
  expect(await run()).toEqual({attemptId:id});
  expect(await run()).toEqual({skipped:true});
  const result=await admin.pool.query('select a.analysis,a.ai_summary,a.description,t.phase,t.snapshot,c.parse_source from '+
    schema+'.media_assets a join '+schema+'.asset_attempts t on t.asset_id=a.id join '+schema+
    '.storage_file_parse_caches c on c.file_id=a.file_id where a.tenant_id=$1 and a.id=$2',[tenantId,assetId]);
  expect(result.rows).toEqual([{analysis:'READY',ai_summary:'门店介绍',description:'',phase:'DONE',snapshot:null,parse_source:'bridge_asr'}]);
}

/** 先模拟部分回冲，再破坏主快照和全部副本。重入不得再消费或发布缓存。 */
export async function checkCompensation(ctx:TenantContext,assetId:AssetId,admin:Pool,schema:string,
  deps:Awaited<ReturnType<typeof import('./asset-credit-check.js').checkAssetCredit>>) {
  const {holdId,actionId:id}=await deps.open();
  const {tenantId,traceId}=ctx;
  const part={modelKey:'asset.test',invocationId:randomUUID(),capabilityFamily:'chat',points:3,costCnyMicros:30};
  const debit=await deps.meter.settleAggregatedCommit(ctx,{holdId,actualPoints:3,costCnyMicros:30,breakdown:[part]});
  if(!debit.ledgerId)return expect.fail('缺少测试原单');
  await deps.creditService.refundConsumption(ctx,{originalLedgerId:debit.ledgerId,refundPoints:1,
    reason:'测试部分回冲',idempotencyKey:randomUUID()});
  await admin.pool.query('update '+schema+".media_assets set analysis='PROCESSING',current_attempt=$1,revision=2 where id=$2 and tenant_id=$3",
    [id,assetId,tenantId]);
  await admin.pool.query('insert into '+schema+'.asset_attempts (tenant_id,id,asset_id,input_revision,actor_id,fee_version,'+
    "hold_id,phase,epoch,dispatch_generation,due_at,steps,snapshot,checksum,breakdown) values($1,$2,$3,1,$4,'1',$5,'SETTLING',0,1,now(),'[]','{}','broken',$6)",
    [tenantId,id,assetId,ctx.userId,holdId,JSON.stringify([part])]);
  const run=()=>deps.worker({jobId:id,jobName:ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND,attempt:1,maxAttempts:3,
    queueName:JOB_QUEUES.ASYNC_WORKLOAD,logger:createLogger('asset-recovery-test'),envelope:{
      traceId,tenantId,idempotencyKey:id,deliveryId:buildFreshDeliveryId(),enqueuedAt:new Date().toISOString(),
      triggerSource:'event',payload:{attemptId:id,assetId,generation:1},
    }});
  expect(await run()).toEqual({attemptId:id});
  expect(await run()).toEqual({skipped:true});
  const entries=await admin.pool.query('select delta_points from '+schema+
    '.credit_ledger where tenant_id=$1 and related_ledger_id=$2 order by delta_points',[tenantId,debit.ledgerId]);
  expect(entries.rows.map(r=>Number(r.delta_points))).toEqual([1,2]);
  const asset=await admin.pool.query('select analysis,current_attempt from '+schema+'.media_assets where tenant_id=$1 and id=$2',
    [tenantId,assetId]);
  expect(asset.rows).toEqual([{analysis:'FAILED',current_attempt:null}]);
}
