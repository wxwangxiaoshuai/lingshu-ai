import {randomUUID,createHash} from 'node:crypto';
import {expect} from 'vitest';
import {withTenantTransaction,recoveryRepository,supplementAssetReceipt,type createDbPool} from '@lingshu/db';
import {IdFactory,type AssetId,type TenantContext} from '@lingshu/shared';

type Pool=ReturnType<typeof createDbPool>;
export async function checkSupplement(ctx:TenantContext,assetId:AssetId,db:Pool,admin:Pool,schema:string) {
  const {tenantId,userId,traceId}=ctx;
  const attemptId=randomUUID(),claimId=randomUUID(),invocationId=IdFactory.modelInvocation();
  const holdId=IdFactory.hold(),modelKey='asset.speech';
  const output={step:'ASR' as const,value:'门店介绍'};
  const digest='asset:'+createHash('sha256').update(JSON.stringify(output)).digest('hex');
  await admin.pool.query('insert into '+schema+'.asset_attempts (tenant_id,id,asset_id,input_revision,actor_id,fee_version,'+
    "hold_id,phase,epoch,dispatch_generation,due_at,steps) values($1,$2,$3,1,$4,'1',$5,'EXECUTING',1,1,now(),$6)",
    [tenantId,attemptId,assetId,userId,holdId,JSON.stringify([{claimId,modelKey,step:'ASR',state:'SENT'}])]);
  await admin.pool.query('insert into '+schema+'.model_invocation_logs (id,trace_id,idempotency_key,tenant_id,user_id,'+
    'call_mode,capability_family,resource_pool,model_key,protocol,status,billing_mode,parent_biz_key,parent_hold_id,'+
    "computed_points,cost_cny_micros,redacted_response_body) values($1,$2,$3,$4,$5,'DIRECT','speech.asr','COMMON',"+
    "$6,'ASR','SUCCEEDED','AGGREGATED_SUB_CALL','asset.understand',$7,2,20,$8)",
    [invocationId,traceId,claimId,tenantId,userId,modelKey,holdId,digest]);
  const actor=IdFactory.user();
  const {caseId,revision,round}=await withTenantTransaction(db.db,tenantId,tx=>recoveryRepository.discover(tx,tenantId,
    {kind:'ASSET_UNDERSTANDING',objectId:attemptId,evidenceRef:'asset_attempt:'+attemptId,ownerId:actor,deadline:null}));
  const recover=(value:string)=>withTenantTransaction(db.db,tenantId,tx=>supplementAssetReceipt(tx,tenantId,
    {tenantId,attemptId,claimId,invocationId,caseId,revision,round,output:{...output,value}},actor));
  await expect(recover('篡改结果')).rejects.toMatchObject({httpStatus:409});
  const event=await recover(output.value);
  expect(event.status).toBe('REVIEW');
  expect((await recover(output.value)).id).toBe(event.id);
  const result=await admin.pool.query('select breakdown from '+schema+'.asset_attempts where tenant_id=$1 and id=$2',[tenantId,attemptId]);
  expect(result.rows[0].breakdown).toMatchObject({claimId,receipt:{output,fee:{invocationId,points:2,costCnyMicros:20}}});
}
