import {randomUUID} from 'node:crypto';
import {expect} from 'vitest';
import {createBullMqQueueRegistry,createRedisClient,type JobHandler} from '@lingshu/redis';
import {queueAssetAttempts,withTenantTransaction,type createDbPool} from '@lingshu/db';
import {deliverAssetAttempt} from '@lingshu/core-domains/assets';
import {ASYNC_WORKLOAD_JOB_NAMES,createLogger,JOB_QUEUES,type AssetId,type TenantContext} from '@lingshu/shared';

export async function checkDelivery(ctx:TenantContext,assetId:AssetId,db:ReturnType<typeof createDbPool>,
  admin:ReturnType<typeof createDbPool>,schema:string,worker:JobHandler) {
  const prefix='ls:bullmq:test_'+randomUUID();
  const redisUrl=process.env.TEST_REDIS_URL!;
  const logger=createLogger('asset-delivery-test');
  const registry=createBullMqQueueRegistry({redisUrl,prefix,logger});
  const redis=createRedisClient({url:redisUrl,logger});
  try {
    const id=randomUUID();
    await admin.pool.query('update '+schema+'.media_assets set duration_ms=1000 where tenant_id=$1 and id=$2',
      [ctx.tenantId,assetId]);
    await withTenantTransaction(db.db,ctx.tenantId,tx=>queueAssetAttempts(tx,ctx.tenantId,[
      {id,assetId,revision:1,actorId:ctx.userId,steps:[],feeVersion:'1'},
    ]));
    const send=()=>deliverAssetAttempt(db.db,registry,ctx.tenantId,ctx.traceId,id);
    const sent=(await Promise.all([send(),send()])).filter(Boolean);
    expect(sent).toHaveLength(1);
    const queue=registry.getQueue(JOB_QUEUES.ASYNC_WORKLOAD);
    const first=await queue.getJob(sent[0]!.jobId);
    expect(first?.name).toBe(ASYNC_WORKLOAD_JOB_NAMES.ASSET_UNDERSTAND);
    expect(first?.data).toMatchObject({tenantId:ctx.tenantId,idempotencyKey:id,payload:{attemptId:id,assetId,generation:1}});
    await admin.pool.query('update '+schema+'.asset_attempts set due_at=now() where tenant_id=$1 and id=$2',[ctx.tenantId,id]);
    const next=await send();
    const second=await queue.getJob(next!.jobId);
    expect(second?.data).toMatchObject({idempotencyKey:id,payload:{attemptId:id,assetId,generation:2}});
    expect(second?.data.deliveryId).not.toBe(first?.data.deliveryId);
    const run=()=>worker({jobId:next!.jobId,jobName:second!.name,queueName:JOB_QUEUES.ASYNC_WORKLOAD,
      attempt:1,maxAttempts:3,envelope:second!.data,logger});
    // 模拟持久化建单意图后宕机且操作者被调店，重启时没有原冻结单。
    await admin.pool.query("update "+schema+".asset_attempts set phase='HOLDING' where tenant_id=$1 and id=$2",[ctx.tenantId,id]);
    await admin.pool.query("update "+schema+".users set store_id=null where tenant_id=$1 and id=$2",[ctx.tenantId,ctx.userId]);
    expect(await run()).toEqual({attemptId:id});
    const holds=await admin.pool.query('select id from '+schema+'.credit_holds where tenant_id=$1 and biz_ref_id=$2',[ctx.tenantId,id]);
    expect(holds.rows).toHaveLength(0);
    expect(await run()).toEqual({skipped:true});
    const row=await admin.pool.query('select analysis,current_attempt from '+schema+'.media_assets where id=$1 and tenant_id=$2',
      [assetId,ctx.tenantId]);
    expect(row.rows[0]).toEqual({analysis:'STORED_ONLY',current_attempt:null});
  } finally {
    try {
      await registry.close();
      const keys=await redis.client.keys(prefix+':*');
      if(keys.length)await redis.client.del(...keys);
      expect(await redis.client.keys(prefix+':*')).toEqual([]);
    } finally {
      await redis.close();
    }
  }
}
