import {randomUUID} from 'node:crypto';
import {createAssetWorker} from '@lingshu/core-domains/assets';
import {createPgFieldGuard} from '@lingshu/core-domains/geo';
import {createModelRuntime,createModelBillingAdapter,createAssetModelRunner} from '@lingshu/model-runtime';
import type {StorageProviderRegistry} from '@lingshu/core-domains/infra/storage';
import {expect} from 'vitest';
import {createRedisLock,type createRedisClient} from '@lingshu/redis';
import {calculateUsageMetering,createRedisCreditGateAdapter} from '@lingshu/billing';
import type {createDbPool} from '@lingshu/db';
import {RedisKeys,createLogger,type HoldId,type TenantContext} from '@lingshu/shared';
import {createCreditService,createCreditQueryPort,createPgCreditStore} from '@lingshu/core-domains/credit';
import {createPgCatalogPricingStore,createRedisCatalogPricingCache,createPricingService,
  createPgTenantAccessGuard,createMeteringService} from '@lingshu/core-domains/catalog-pricing';

export async function checkAssetCredit(ctx:TenantContext,db:ReturnType<typeof createDbPool>,
  admin:ReturnType<typeof createDbPool>,schema:string,redis:ReturnType<typeof createRedisClient>,storage:StorageProviderRegistry) {
  const logger=createLogger('asset-credit-test');
  const store=createPgCreditStore(db.db);
  const creditQueryPort=createCreditQueryPort(store);
  const creditService=createCreditService({store,logger,gate:createRedisCreditGateAdapter(redis.client),
    lock:createRedisLock(redis.client,logger),config:{redisAvailTtlSeconds:60,maxActiveHoldsPerTenant:2,
      maxSingleHoldPoints:1000,lowBalanceThresholdPoints:1}});
  const pricingService=createPricingService({logger,store:createPgCatalogPricingStore(db.db),
    cache:createRedisCatalogPricingCache(redis.client,logger)});
  const meter=createMeteringService({creditService,creditQueryPort,pricingService,logger,
    tenantAccessGuard:createPgTenantAccessGuard(db.db)});
  const runtime=createModelRuntime({db:db.db,redis:redis.client,credentialSecret:randomUUID(),
    billingPort:createModelBillingAdapter({pricingService,meteringService:meter,calculateUsageMetering})});
  const worker=createAssetWorker({db:db.db,credit:creditQueryPort,creditStore:store,meter,storage,refundConsumption:creditService.refundConsumption,
    redis:redis.client,lock:createRedisLock(redis.client,logger),run:createAssetModelRunner(runtime.client),
    compliance:createPgFieldGuard({db:db.db,redis:redis.client,logger})});
  const open=async ()=>{
    const actionId=randomUUID();
    const {holdId}=await creditService.holdCredits(ctx,{meterKey:'asset.understand',estimatedPoints:10,
      idempotencyKey:actionId,bizRefId:actionId,ttlSeconds:300});
    await meter.bindModelDispatch(ctx,{holdId,actionId});
    await meter.markFeeUnknown(ctx,{kind:'model',holdId,actionId});
    await admin.pool.query("update "+schema+".credit_holds set meta=jsonb_set(meta,'{pendingFee,deadlineMs}','1') where id=$1 and tenant_id=$2",
      [holdId,ctx.tenantId]);
    return {holdId,actionId};
  };
  try {
    await creditService.grantCredits(ctx,{points:100,bucketCategory:'TOPUP',priority:30,unitValueMicros:10000,
      sourceDomain:'test',sourceType:'TOPUP',sourceRefId:randomUUID(),idempotencyKey:randomUUID()});
    await checkReceipts(ctx,meter,creditService,open);
    expect((await creditQueryPort.getSpendableSummary(ctx)).spendableNetAvailablePoints).toBe(97);
    return {worker,open,meter,creditService};
  } finally {
    await redis.client.del(RedisKeys.creditAvail(ctx.tenantId));
  }
}

async function checkReceipts(ctx:TenantContext,meter:ReturnType<typeof createMeteringService>,
  credit:ReturnType<typeof createCreditService>,open:()=>Promise<{holdId:HoldId;actionId:string}>) {
  const first=await open();
  const {holdId}=first;
  const pending=await credit.releaseHold(ctx,{holdId,reason:'TIMEOUT'});
  expect(pending.status).toBe('HELD');
  const part={modelKey:'asset.test',invocationId:randomUUID(),capabilityFamily:'chat',points:3,costCnyMicros:30};
  const input={holdId,actualPoints:3,costCnyMicros:30,breakdown:[part]};
  const result=await meter.settleAggregatedCommit(ctx,input);
  expect(result.settledMode).toBe('COMMITTED');
  expect((await meter.settleAggregatedCommit(ctx,input)).ledgerId).toBe(result.ledgerId);
  await expect(meter.settleAggregatedCommit(ctx,{...input,breakdown:[{...part,invocationId:randomUUID()}]}))
    .rejects.toMatchObject({httpStatus:409});
  const zero=await open();
  const free={holdId:zero.holdId,actualPoints:0,costCnyMicros:0,breakdown:[{...part,points:0,costCnyMicros:0}]};
  expect((await meter.settleAggregatedCommit(ctx,free)).settledMode).toBe('RELEASED_ZERO_USAGE');
  const failed=await open();
  expect((await meter.releaseConfirmedFailure(ctx,failed.holdId,failed.actionId,'ASR_FAILED')).status).toBe('RELEASED');
}
