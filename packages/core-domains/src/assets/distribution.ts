import {createHmac} from 'node:crypto';
import {
  AppError, AssetListSchema, AssetMetricsSchema, AssetUseSchema, AssetReferenceSchema,
  BrandAnchorSlotSchema, assertPermission, type TenantContext, type TenantId, type AssetId,
  type AssetListQuery, type AssetMetrics, type AssetUse, type AssetReference, type StoreId,
} from '@lingshu/shared';
import {
  addAssetMetrics, addAssetUsage, anchorRows, assetClock, lockAssets, matchAssets,
  setAssetReference, setAssetReferencesBatch, withTenantTransaction, type LingShuDb, type TenantTx,
} from '@lingshu/db';
import {canAccessAsset,pickAssetAnchor} from './domain/policy.js';
import {distributeAssetMetrics,rankAssets} from './domain/ranking.js';
import {execute} from './manage.js';
import {lockAssetWriter,verifyActor} from './write-context.js';

interface Dependencies {
  db:LingShuDb;
  /** 不发游标的工作台卡片只读首屏。 */
  signingKey?:string;
  version:(tenantId:TenantId)=>Promise<string>;
  encode?:(q:string,signal:AbortSignal,ctx:TenantContext)=>Promise<{model:string;values:number[]}>;
}
interface SearchOptions {
  account?:{platform:string;accountId:string};
  passOnly?:boolean;
}
function allowed(tenantId:TenantId,ctx:TenantContext,store?:StoreId) {
  if(tenantId!==ctx.tenantId)throw AppError.forbidden();
  assertPermission(ctx,'workspace.chat');
  if(ctx.role==='tenant_owner')return store;
  if(store && store!==ctx.storeId)throw AppError.forbidden();
  return ctx.storeId??null;
}

function allocate(input:AssetMetrics) {
  const exposures=distributeAssetMetrics(input.assetIds,input.impressions,input.mode);
  return distributeAssetMetrics(input.assetIds,input.leads,input.mode).map(({assetId,count},i)=>({
    assetId,leads:count,impressions:exposures[i]!.count,
  }));
}

export async function encode(deps:Pick<Dependencies,'encode'>,ctx:TenantContext,q?:string) {
  if(!deps.encode||!q)return;
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const timeout=new Promise<undefined>(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(undefined);},450);
    });
    const result=await Promise.race([deps.encode(q,controller.signal,ctx),timeout]);
    if(result?.model && result.values.length && result.values.every(Number.isFinite)
      && result.values.some(v=>v!==0))return result;
  } catch {
    // 编码失败只允许首屏退到关键词，续页的模式签名会失效。
    return undefined;
  } finally {clearTimeout(timer);}
}

type Ranked = ReturnType<typeof rankAssets<Awaited<ReturnType<typeof matchAssets>>[number]>>[number];
function page(rows:Ranked[],query:AssetListQuery,time:number,key:string|undefined,scope:unknown) {
  // 重新计算末项签名，避免信任游标传回的排序值或在资格变化后拼接旧结果。
  const stamp=(r:Ranked)=>time+'.'+createHmac('sha256',key!).update(JSON.stringify([
    scope,time,r.numerator,r.denominator,r.cooling,r.item.order,r.item.id,
  ])).digest('base64url');
  const start=query.cursor&&key?rows.findIndex(r=>stamp(r)===query.cursor)+1:0;
  if(query.cursor&&!start)throw AppError.conflict('检索条件已变化，请重新搜索','ASSET_REVISION_CONFLICT');
  const selected=rows.slice(start,start+query.limit);
  const items=selected.map(({item})=>({assetId:item.id,title:item.title,mediaType:item.mediaType,light:item.light,
    aspectRatio:item.aspectRatio,durationMs:item.durationMs,leads:item.leads}));
  return {items,nextCursor:key&&start+items.length<rows.length?stamp(selected.at(-1)!):null};
}

async function search(deps:Dependencies,tenantId:TenantId,ctx:TenantContext,raw:AssetListQuery,options:SearchOptions) {
  const query=AssetListSchema.parse(raw);
  const range=allowed(tenantId,ctx,query.storeId);
  await withTenantTransaction(deps.db,tenantId,tx=>verifyActor(tx,ctx));
  const [version,vector]=await Promise.all([deps.version(tenantId),encode(deps,ctx,query.q)]);
  if(!version)throw AppError.forbidden('合规版本暂不可用');
  return withTenantTransaction(deps.db,tenantId,async tx=>{
    await verifyActor(tx,ctx);
    const time=query.cursor?Number(query.cursor.split('.')[0]):+(await assetClock(tx));
    const rows=await matchAssets(tx,tenantId,range,query,{version,vector,passOnly:!!options.passOnly,account:options.account});
    const scope=[tenantId,ctx.userId,ctx.role,range,{...query,cursor:undefined},options,version,vector?.model,vector?.values.length];
    return {...page(rankAssets(rows,new Date(time)),query,time,deps.signingKey,scope),keywordOnly:!!query.q&&!vector};
  });
}

export function createAssetDistribution(deps:Dependencies) {

  function write(tenantId:TenantId,ctx:TenantContext,ids:AssetId[],operation:string,
    input:AssetUse|AssetMetrics|AssetReference,perform:(tx:TenantTx)=>Promise<unknown>) {
    allowed(tenantId,ctx);
    return withTenantTransaction(deps.db,tenantId,async tx=>{
      await lockAssetWriter(tx,ctx);
      const rows=await lockAssets(tx,tenantId,ids);
      if(rows.length!==new Set(ids).size||rows.some(row=>!canAccessAsset(ctx,row,'read')))throw AppError.forbidden();
      if(ctx.role!=='tenant_owner'&&!ctx.storeId)throw AppError.forbidden();
      return execute(tx,ctx,operation,input.idempotencyKey,input,async()=>{
        if('active' in input && input.active) {
          if(rows.some(r=>r.status!=='ACTIVE'))throw AppError.forbidden('仅可绑定生效中的素材');
          if(rows.some(r=>r.light==='BLOCKED'))throw AppError.of({code:'COMPLIANCE_BLOCKED',httpStatus:422,message:'违规素材禁止绑定上线'});
        }
        return perform(tx);
      },'parentIds' in input?{assetId:input.assetId,parentIds:input.parentIds}:undefined);
    });
  }
  return {
    searchAssetsForAgent:(tenantId:TenantId,ctx:TenantContext,q:AssetListQuery,options:SearchOptions={})=>
      search(deps,tenantId,ctx,q,options),
    getBrandAnchors:async(tenantId:TenantId,ctx:TenantContext,store?:StoreId)=>{
      const target=allowed(tenantId,ctx,store)??null;
      const version=await deps.version(tenantId);
      if(!version)throw AppError.forbidden('合规版本暂不可用');
      return withTenantTransaction(deps.db,tenantId,async tx=>{
        await verifyActor(tx,ctx);
        const brand=await anchorRows(tx,tenantId,'BRAND_SHARED');
        const local=target?await anchorRows(tx,tenantId,target):[];
        return BrandAnchorSlotSchema.options.map(slot=>{
          const select=(rows:typeof brand)=>rows.filter(r=>r.slot===slot&&r.asset.mediaComplete).map(r=>r.asset);
          const asset=pickAssetAnchor(ctx,target,version,select(local),select(brand));
          return {slot,assetId:asset?.id??null,source:asset?(local.some(r=>r.slot===slot&&r.asset===asset)?'STORE':'BRAND'):null};
        });
      });
    },
    recordAssetUsage(tenantId:TenantId,ctx:TenantContext,raw:AssetUse) {
      const item=AssetUseSchema.parse(raw);
      return write(tenantId,ctx,[item.assetId,...item.parentIds],'usage',item,async tx=>{
        await addAssetUsage(tx,tenantId,item);
        return {assetId:item.assetId,parentIds:item.parentIds};
      });
    },
    registerOrReleaseAssetReference(tenantId:TenantId,ctx:TenantContext,raw:AssetReference) {
      const item=AssetReferenceSchema.parse(raw);
      return write(tenantId,ctx,[item.assetId],'reference',item,tx=>setAssetReference(tx,tenantId,item));
    },
    /** 在调用方已有租户事务内批量校验（存在性、门店兼容、ACTIVE 且非 BLOCKED）并同步多条引用，避免跨事务半状态。 */
    async syncAssetReferencesInTx(
      tx:TenantTx,
      tenantId:TenantId,
      ctx:TenantContext,
      rawItems:readonly AssetReference[],
      options?:{ readonly targetStoreId?: StoreId | null },
    ) {
      if(rawItems.length===0)return {count:0};
      allowed(tenantId,ctx);
      if(ctx.role!=='tenant_owner'&&!ctx.storeId)throw AppError.forbidden();
      const items=rawItems.map(raw=>AssetReferenceSchema.parse(raw));
      await lockAssetWriter(tx,ctx);
      const uniqueIds=[...new Set(items.map(i=>i.assetId))];
      const rows=await lockAssets(tx,tenantId,uniqueIds);
      if(rows.length!==uniqueIds.length||rows.some(row=>!canAccessAsset(ctx,row,'read')))throw AppError.forbidden();
      const byId=new Map(rows.map(r=>[r.id,r]));
      for(const item of items) {
        if(!item.active)continue;
        const row=byId.get(item.assetId)!;
        if(row.status!=='ACTIVE')throw AppError.forbidden('仅可绑定生效中的素材');
        if(row.light==='BLOCKED')throw AppError.of({code:'COMPLIANCE_BLOCKED',httpStatus:422,message:'违规素材禁止绑定上线'});
        // 门店专属素材仅允许绑定至同门店名片，品牌通用素材（storeId=null）可被任意门店或总部名片引用。
        if(options?.targetStoreId!==undefined && row.storeId && row.storeId!==options.targetStoreId) {
          throw AppError.forbidden('不可跨门店引用其他门店专属素材');
        }
      }
      const batchKey=items.map(i=>i.idempotencyKey).sort().join('|').slice(0,120);
      return execute(tx,ctx,'reference_batch',batchKey,{items,targetStoreId:options?.targetStoreId??null},async()=>{
        const count=await setAssetReferencesBatch(tx,tenantId,items);
        return {count};
      });
    },
    ingestAssetAttributionMetrics(tenantId:TenantId,ctx:TenantContext,raw:AssetMetrics) {
      const item=AssetMetricsSchema.parse(raw);
      item.assetIds=[...new Set(item.assetIds)].sort();
      return write(tenantId,ctx,item.assetIds,'metrics',item,async tx=>{
        const details=allocate(item);
        await addAssetMetrics(tx,tenantId,details);
        return details;
      });
    },
  };
}
