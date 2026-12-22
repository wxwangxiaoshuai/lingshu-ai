import {checkSupplement} from './asset-receipt-check.js';
import {checkImport} from './asset-import-check.js';
import {checkPublication,checkCompensation} from './asset-publication-check.js';
import {checkAssetCredit} from './asset-credit-check.js';
import {checkDelivery} from './asset-delivery-check.js';
import { Readable } from 'node:stream';
import { createMockTencentCosAdapter, createStorageProviderRegistry } from '@lingshu/core-domains/infra/storage';
import { randomUUID } from 'node:crypto';
import {setup,checkQuote} from './asset-test-setup.js';
import {createCreditQueryPort,createPgCreditStore} from '@lingshu/core-domains/credit';
import {createAssetSubmission,createAssetQuote} from '@lingshu/core-domains/assets';
import Fastify from 'fastify';
import { it, expect } from 'vitest';
import { createDbPool } from '@lingshu/db';
import { createRedisClient } from '@lingshu/redis';
import { AssetListSchema, IdFactory, createLogger, type TenantContext } from '@lingshu/shared';
import { createAssetDistribution, createAssetMaintenance, createAssetManagement, createAssetService, createAssetIngest } from '@lingshu/core-domains/assets';
import { registerMerchantAssetRoutes } from './merchant-assets.routes.js';
import { registerErrorAndTraceHooks } from '../../plugins/error-handler.js';

it('鉴权后商家读列表、配额、回收站及调店后旧会话',async()=>{
  const name = 'assets_api_' + randomUUID().replaceAll('-','');
  const admin = createDbPool(process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/lingshu_ai');
  const url = new URL(process.env.TEST_DATABASE_URL!);
  url.searchParams.set('options','-c search_path='+name+',public');
  const db = createDbPool(url.href);
  const redis = createRedisClient({ url:process.env.TEST_REDIS_URL!, logger:createLogger('assets-api-test') });
  const app = Fastify();
  const ctx: TenantContext = { role:'store_operator', traceId:IdFactory.trace(), tenantId:IdFactory.tenant(),
    userId:IdFactory.user(), storeId:IdFactory.store() };
  try {
    expect(await redis.ping()).toBe(true);
    await setup(name,ctx,admin);
    registerErrorAndTraceHooks(app);
    // 直接注入已认证上下文，覆盖路由到真实租户库，不代替登录验收。
    const registry = createStorageProviderRegistry();
    const mock = createMockTencentCosAdapter();
    const {adapter} = mock;
    registry.register(adapter);
    registerMerchantAssetRoutes(app,{
      requireMerchantAuth:()=>async req=>{req.tenantContext=ctx;},
      requireAdminAuth:()=>async()=>{throw new Error('不应使用管理端');},
    },createAssetService(db.db),createAssetManagement(db.db),registry,createAssetIngest(db.db,registry),
      createAssetQuote({db:db.db,credit:createCreditQueryPort(createPgCreditStore(db.db))}),
      createAssetSubmission({db:db.db,credit:createCreditQueryPort(createPgCreditStore(db.db)),logger:createLogger('asset-submit-test')}));
    await checkQuote(app,name,admin);
    const credit=await checkAssetCredit(ctx,db,admin,name,redis,registry);
    const {worker,open}=credit;
    expect((await app.inject('/assets')).json()).toMatchObject({data:{items:[]}});
    expect((await app.inject('/assets/quota')).json()).toMatchObject({data:{usedBytes:0,quotaBytes:100*1024**3}});
    expect((await app.inject('/assets?status=TRASHED')).statusCode).toBe(403);
    expect((await app.inject('/assets?storeId='+IdFactory.store())).statusCode).toBe(403);
    await checkUpload(app,mock);
    await checkSweep(name,admin,db,registry,ctx);
    const id = await seedPreview(admin,name,ctx);
    await checkDistribution(name,admin,db,ctx,id);
    await adapter.putObjectStream({objectKey:id,contentType:'audio/mpeg',body:Readable.from([Buffer.from('abcdef')])});
    const path = '/assets/'+id+'/preview';
    const download=await app.inject('/assets/'+id+'/download');
    expect(download.headers['content-disposition']).toBe('attachment');
    expect(download.body).toBe('abcdef');
    const partial = await app.inject({url:path,headers:{range:'bytes=2-4'}});
    expect(partial.statusCode).toBe(206);
    expect(partial.body).toBe('cde');
    expect(partial.headers['content-range']).toBe('bytes 2-4/6');
    expect(partial.headers['cache-control']).toContain('no-store');
    expect((await app.inject({url:path,headers:{range:'bytes=6-'}})).statusCode).toBe(416);
    await admin.pool.query(`update ${name}.media_assets set store_id=$1 where tenant_id=$2 and id=$3`,
      [IdFactory.store(),ctx.tenantId,id]);
    expect((await app.inject({url:path,headers:{range:'bytes=-3'}})).statusCode).toBe(404);
    await adapter.deleteObject(id);
    await admin.pool.query(`update ${name}.users set role='store_manager' where tenant_id=$1 and id=$2`,
      [ctx.tenantId,ctx.userId]);
    const manager={...ctx,role:'store_manager' as const};
    await checkLifecycle(createAssetManagement(db.db),manager,db);
    await checkBatch(name,admin,db,manager);
    await checkImport(name,admin,db,manager,registry);
    await checkVolume(name,admin,db,manager);
    await checkPublication(manager,await seedPreview(admin,name,manager),open,worker,admin,name);
    await checkCompensation(manager,await seedPreview(admin,name,manager),admin,name,credit);
    await checkSupplement(manager,await seedPreview(admin,name,manager),db,admin,name);
    await checkDelivery(manager,await seedPreview(admin,name,manager),db,admin,name,worker);
    await admin.pool.query(`update ${name}.users set store_id=$1 where tenant_id=$2 and id=$3`,
      [IdFactory.store(),ctx.tenantId,ctx.userId]);
    expect((await app.inject('/assets')).statusCode).toBe(403);
  } finally {
    const keys=await redis.client.keys('ls:'+ctx.tenantId+':*');
    if(keys.length)await redis.client.del(...keys);
    await Promise.all([app.close(),db.close(),redis.close()]);
    try {
      await admin.pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    } finally {
      await admin.close();
    }
  }
},90000);

async function seedPreview(admin:ReturnType<typeof createDbPool>, name:string, ctx:TenantContext) {
  const id = IdFactory.asset(), file = IdFactory.file();
  await admin.pool.query(`insert into ${name}.storage_files
    (id,tenant_id,biz_domain,biz_scene,bucket_name,object_key,original_file_name,declared_mime_type,
    declared_size_bytes,actual_size_bytes,actual_mime_type,status,idempotency_key,uploaded_by,expires_at)
    values ($1,$2,'assets','upload','test',$3,'测试.mp3','audio/mpeg',6,6,'audio/mpeg','CONFIRMED',$3,$4,now())`,
    [file,ctx.tenantId,id,ctx.userId]);
  await admin.pool.query(`insert into ${name}.media_assets
    (id,tenant_id,file_id,source,uploaded_by,scope,store_id,status,size_bytes,fingerprint,media_type,mime_type,
    has_audio,title,description,tags,semantic_tags,shot_role,analysis,media_complete,visual_light,text_light,
    light,usage_count,leads,impressions,revision)
    values ($1,$2,$3,'WEB_UPLOAD',$4,'STORE_ONLY',$5,'ACTIVE',6,'test','AUDIO','audio/mpeg',true,
    '口播','','{}','{}','GENERAL','STORED_ONLY',false,'UNCHECKED','PASS','UNCHECKED',0,0,0,1)`,
    [id,ctx.tenantId,file,ctx.userId,ctx.storeId]);
  return id;
}

async function checkUpload(app:ReturnType<typeof Fastify>,mock:ReturnType<typeof createMockTencentCosAdapter>) {
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  for(const body of [png.subarray(0,8),png]) {
    const idempotencyKey=randomUUID();
    const payload={idempotencyKey,fileName:'测试.png',mimeType:'image/png',sizeBytes:body.length,understand:false};
    const ticket=await app.inject({method:'POST',url:'/assets/presign',payload});
    expect(ticket.statusCode,ticket.body).toBe(200);
    const {fileId,uploadUrl}=ticket.json().data;
    const token=uploadUrl.split('/').at(-1);
    expect(mock.handleMockUpload({token,body,contentType:'image/png'}).ok).toBe(true);
    const confirm=()=>app.inject({method:'POST',url:'/assets/confirm',payload:{fileId,idempotencyKey}});
    const result=await confirm();
    expect(result.statusCode,result.body).toBe(body===png?200:422);
    if(body===png){
      expect((await confirm()).json().data).toEqual(result.json().data);
      const {assetId}=result.json().data;
      const start=await app.inject({method:'POST',url:'/assets/batch/understand',payload:{idempotencyKey,maxPoints:50,
        items:[{assetId,revision:1}]}});
      expect(start.statusCode,start.body).toBe(503);
      expect((await app.inject('/assets/'+assetId)).json().data.analysis).toBe('STORED_ONLY');
    }
    expect((await app.inject('/assets/quota')).json().data.usedBytes).toBe(body===png?png.length:0);
  }
}

async function checkLifecycle(manage:ReturnType<typeof createAssetManagement>,ctx:TenantContext,
  db:ReturnType<typeof createDbPool>) {
  const read=createAssetService(db.db);
  const list=await read.list(ctx,AssetListSchema.parse({}));
  expect(list.items).toHaveLength(1);
  const asset=list.items[0]!;
  const slot='HERO_PRODUCT';
  const bind={idempotencyKey:randomUUID(),revision:0,target:{scope:'STORE_ONLY' as const,storeId:ctx.storeId!},
    items:[{assetId:asset.id,revision:asset.revision}]};
  await manage.save(ctx,slot,bind);
  const get=async()=> (await manage.anchors(ctx,ctx.storeId)).find(x=>x.slot===slot)!;
  expect((await get()).items.map(x=>x.id)).toEqual([asset.id]);
  const before=await read.quota(ctx);
  const command={idempotencyKey:randomUUID(),revision:asset.revision};
  const trash=()=>manage.change(ctx,asset.id,'trash',command);
  expect(await trash()).toEqual({status:'TRASHED',revision:2});
  expect(await trash()).toEqual({status:'TRASHED',revision:2});
  expect((await get()).items).toHaveLength(0);
  expect((await read.quota(ctx)).usedBytes).toBe(before.usedBytes);
  const change=(op:'restore'|'trash'|'purge',revision:number)=>
    manage.change(ctx,asset.id,op,{idempotencyKey:randomUUID(),revision});
  await expect(change('purge',1)).rejects.toMatchObject({httpStatus:409});
  await change('restore',2);
  expect((await get()).items).toHaveLength(0);
  await change('trash',3);
  await change('purge',4);
  expect((await read.quota(ctx)).usedBytes).toBe(before.usedBytes-asset.sizeBytes);
}

async function checkSweep(name:string,admin:ReturnType<typeof createDbPool>,db:ReturnType<typeof createDbPool>,
  registry:ReturnType<typeof createStorageProviderRegistry>,ctx:TenantContext) {
  const [row]=(await admin.pool.query<{object_key:string;upload_id:string}>(`select object_key,upload_id from
    ${name}.file_confirm_candidates where tenant_id=$1 and status='ADOPTED'`,[ctx.tenantId])).rows;
  const provider=registry.getDefault();
  const orphan=randomUUID();
  await provider.putObjectStream({objectKey:orphan,contentType:'image/png',body:Readable.from(['test'])});
  const old="now()-interval '30 minutes'";
  await admin.pool.query(`insert into ${name}.file_confirm_candidates
    (id,tenant_id,upload_id,generation,status,source_version,temp_key,object_key,write_until,sweep_at)
    values ($1,$2,$3,2,'WRITING','test',$4,$5,${old},${old})`,
    [randomUUID(),ctx.tenantId,row!.upload_id,randomUUID(),orphan]);
  await admin.pool.query(`update ${name}.storage_files set expires_at=${old} where tenant_id=$1`,[ctx.tenantId]);
  await admin.pool.query(`update ${name}.file_confirm_candidates set sweep_at=${old},write_until=${old}
    where tenant_id=$1`,[ctx.tenantId]);
  const sweep=createAssetMaintenance(db.db,registry,createLogger('asset-sweep-test'));
  for(const _ of [1,2]) expect(await sweep(ctx.traceId,async()=>undefined)).toBe(0);
  expect((await provider.headObject(row!.object_key)).exists).toBe(true);
  expect((await provider.headObject(orphan)).exists).toBe(false);
}

async function checkDistribution(name:string,admin:ReturnType<typeof createDbPool>,db:ReturnType<typeof createDbPool>,
  ctx:TenantContext,assetId:ReturnType<typeof IdFactory.asset>) {
  const {tenantId}=ctx;
  const port=createAssetDistribution({db:db.db,signingKey:randomUUID(),version:async()=>'v1'});
  const account={platform:'test',accountId:'a'};
  const query=AssetListSchema.parse({limit:1});
  expect((await port.searchAssetsForAgent(tenantId,ctx,query)).items).toEqual([]);
  await admin.pool.query(`update ${name}.media_assets set analysis='READY',media_complete=true,
    light='PASS',visual_light='PASS',rule_version='v1' where tenant_id=$1`,[tenantId]);
  const usage={assetId,...account,idempotencyKey:randomUUID(),publishedAt:new Date().toISOString(),parentIds:[]};
  await Promise.all([1,2].map(()=>port.recordAssetUsage(tenantId,ctx,usage)));
  const first=await port.searchAssetsForAgent(tenantId,ctx,query,{account});
  expect(first.nextCursor).toBeTruthy();
  const next={...query,cursor:first.nextCursor!};
  expect((await port.searchAssetsForAgent(tenantId,ctx,next,{account})).items[0]?.assetId).toBe(assetId);
  await expect(port.searchAssetsForAgent(tenantId,ctx,next)).rejects.toMatchObject({httpStatus:409});
  const metrics={assetIds:[assetId,assetId],leads:3,impressions:9,mode:'EQUAL' as const,idempotencyKey:randomUUID()};
  await Promise.all([1,2].map(()=>port.ingestAssetAttributionMetrics(tenantId,ctx,metrics)));
  await expect(port.ingestAssetAttributionMetrics(tenantId,ctx,{...metrics,leads:4})).rejects.toMatchObject({httpStatus:409});
  const ref={assetId,refType:'post',refId:'x',displayName:'示例',active:false,sequence:2,idempotencyKey:randomUUID()};
  await port.registerOrReleaseAssetReference(tenantId,ctx,ref);
  expect(await port.registerOrReleaseAssetReference(tenantId,ctx,{...ref,active:true,sequence:1,idempotencyKey:randomUUID()})).toBe(false);
  expect(await createAssetService(db.db).detail(ctx,assetId)).toMatchObject({usageCount:1,leads:3});
  expect(await port.getBrandAnchors(tenantId,ctx)).toHaveLength(7);
}

async function checkBatch(name:string,admin:ReturnType<typeof createDbPool>,db:ReturnType<typeof createDbPool>,ctx:TenantContext) {
  const a=await seedPreview(admin,name,ctx),b=await seedPreview(admin,name,ctx);
  const manage=createAssetManagement(db.db);
  const request={idempotencyKey:randomUUID(),items:[{assetId:a,revision:1},{assetId:b,revision:1}]};
  const port=createAssetDistribution({db:db.db,version:async()=>'v1'});
  expect(await manage.batch(ctx,request,true)).toEqual([]);
  await port.registerOrReleaseAssetReference(ctx.tenantId,ctx,{idempotencyKey:randomUUID(),
    assetId:b,refType:'post',refId:'p',displayName:'推广内容',active:true,sequence:1});
  await expect(manage.batch(ctx,request,false)).rejects.toMatchObject({httpStatus:409});
  request.items[1]!.revision=2;
  expect(await manage.batch(ctx,request,true)).toEqual([{assetId:b,name:'推广内容'}]);
  const result=await manage.batch(ctx,request,false);
  expect(result).toEqual({archive:[b],trash:[a]});
  expect(await manage.batch(ctx,request,false)).toEqual(result);
}

async function checkVolume(name:string,admin:ReturnType<typeof createDbPool>,db:ReturnType<typeof createDbPool>,ctx:TenantContext) {
  const ids=Array.from({length:10000},()=>IdFactory.asset()).sort();
  await admin.pool.query(`insert into ${name}.media_assets
    (id,tenant_id,file_id,source,uploaded_by,scope,store_id,status,size_bytes,fingerprint,media_type,mime_type,
    has_audio,title,description,tags,semantic_tags,shot_role,analysis,media_complete,visual_light,text_light,
    light,usage_count,leads,impressions,revision,embedding,model_version,rule_version)
    select id,$1,'file_'||id,'WEB_UPLOAD',$2,'STORE_ONLY',$3,'ACTIVE',6,id,'IMAGE','image/png',false,
    '万条检索','','{}','{}','GENERAL','READY',true,'PASS','PASS','PASS',0,0,0,1,'[1,0,0]'::vector,'test','version'
    from unnest($4::text[]) id`,[ctx.tenantId,ctx.userId,ctx.storeId,ids]);
  const port=createAssetDistribution({db:db.db,signingKey:randomUUID(),version:async()=>'version',
    encode:async()=>({model:'test',values:[1,0,0]})});
  const query=AssetListSchema.parse({q:'万条检索',limit:100});
  const merchant=createAssetService(db.db,async()=>({model:'test',values:[1,0,0]}));
  const semantic=await merchant.list(ctx,{...query,q:'未命中关键词'});
  expect(semantic.items).toHaveLength(100);
  const fallback=createAssetService(db.db,async()=>{throw new Error('编码不可用');});
  expect(await fallback.list(ctx,query)).toMatchObject({keywordOnly:true});
  await expect(fallback.list(ctx,{...query,cursor:semantic.nextCursor!})).rejects.toMatchObject({httpStatus:409});
  const samples:number[]=[];
  for(let i=0;i<20;i++){
    const start=performance.now();
    const page=await port.searchAssetsForAgent(ctx.tenantId,ctx,query);
    samples.push(performance.now()-start);
    expect(page.items.map(i=>i.assetId)).toEqual(ids.slice(0,100));
    if(!i){
      const next=await port.searchAssetsForAgent(ctx.tenantId,ctx,{...query,cursor:page.nextCursor!});
      expect(next.items.map(i=>i.assetId)).toEqual(ids.slice(100,200));
    }
  }
  const p95=samples.sort((a,b)=>a-b)[18]!;
  createLogger('assets-test').info({tenantId:ctx.tenantId,traceId:ctx.traceId,p95},'万条同分检索，固定三维向量');
  expect(p95).toBeLessThan(800);
}
