import {createHash,createHmac} from 'node:crypto';
import {
  AppError, AssetListSchema, AssetMetricsSchema, AssetUseSchema, AssetReferenceSchema,
  BrandAnchorSlotSchema, assertPermission, type TenantContext, type TenantId, type AssetId,
  type AssetListQuery, type AssetMetrics, type AssetUse, type AssetReference, type StoreId,
} from '@lingshu/shared';
import {
  addAssetMetrics, addAssetUsage, anchorRows, applyAssetMetricsDeltaBatch, assetClock,
  findAssetsWithStorageForDispatch, findPublicMediaAssetWithStorage, findWorkContributionsBatch,
  lockAssets, matchAssets, searchSidebarAssetsRows,
  setAssetReference, setAssetReferencesBatch, upsertWorkContributionsBatch,
  withTenantTransaction, type AssetRange, type LingShuDb, type TenantTx,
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
    /** 后台无人值守系统只读素材检索口（如 job-worker 微信客服实拍图召回，跳过交互态 verifyActor，强制 passOnly） */
    searchAssetsForSystem:async(tenantId:TenantId,storeId:StoreId,q:string,limit=3)=>{
      const safeLimit=Math.min(10,Math.max(1,limit));
      const query=AssetListSchema.parse({storeId,q,limit:safeLimit,mediaType:'IMAGE'});
      const version=await deps.version(tenantId);
      if(!version)return [];
      return withTenantTransaction(deps.db,tenantId,async tx=>{
        const time=+(await assetClock(tx));
        const rows=await matchAssets(tx,tenantId,storeId,query,{version,passOnly:true});
        return rankAssets(rows,new Date(time)).slice(0,safeLimit).map(({item})=>({
          assetId:item.id,
          title:item.title,
          fileId:item.fileId,
        }));
      });
    },
    /** 928 企微下发实时批量复核素材合规态与纯 COS 存储键（绕开 fileQueryPort 对 assets 的拦截，P0-05 / P1-4J） */
    resolveAssetsForWecomDispatch:async(
      ctx:TenantContext,
      tenantId:TenantId,
      storeId:StoreId|null,
      assetIds:readonly AssetId[],
    )=>{
      if(tenantId!==ctx.tenantId)throw AppError.forbidden();
      const uniqueIds=[...new Set(assetIds)];
      if(uniqueIds.length===0)return [];
      return withTenantTransaction(deps.db,tenantId,async tx=>{
        const rows=await findAssetsWithStorageForDispatch(tx,tenantId,uniqueIds);
        const byId=new Map(rows.map(r=>[r.assetId,r]));
        return uniqueIds.map(id=>{
          const row=byId.get(id);
          if(!row||row.status!=='ACTIVE'||row.light!=='PASS') {
            throw AppError.complianceBlocked('所选实拍素材已下线、未通过合规体检或被拦截，请更换合规素材后再下发');
          }
          // R3-P0-1：未分店非老板协作者仅可使用全品牌通用素材（storeId=null），严禁越权拉取他店专属素材
          if(ctx.role!=='tenant_owner'&&storeId===null&&row.storeId!==null) {
            throw AppError.forbidden('未分配门店成员仅可使用全品牌通用素材，不可使用门店专属素材');
          }
          if(storeId&&row.storeId&&row.storeId!==storeId) {
            throw AppError.forbidden('不可跨门店使用其他门店专属素材');
          }
          return {
            assetId:id,
            providerCode:row.providerCode,
            storageKey:row.storageKey,
            mimeType:row.mimeType,
            fileSize:row.fileSize,
          };
        });
      });
    },
    /** 927 企微侧边栏三态作用域素材检索（免 verifyActor，支持 IMAGE|VIDEO 与 ACTIVE+PASS 强过滤） */
    searchSidebarAssets:async(
      tenantId:TenantId,
      range:AssetRange,
      query:{readonly q?:string;readonly limit?:number}={},
    )=>{
      return withTenantTransaction(deps.db,tenantId,(tx)=>
        searchSidebarAssetsRows(tx,tenantId,range,query),
      );
    },
    /** 927 1A 匿名公开素材代理只读端口（绕开 fileQueryPort 对 assets 域的拦截，同事务复核租户+合规+文件） */
    resolveAssetForPublicWecomProxy:async(
      tenantId:TenantId,
      assetId:AssetId,
    )=>{
      return withTenantTransaction(deps.db,tenantId,(tx)=>
        findPublicMediaAssetWithStorage(tx,tenantId,assetId),
      );
    },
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
      const batchKey=createHash('sha256').update(items.map(i=>i.idempotencyKey).sort().join('|')).digest('hex');
      return execute(tx,ctx,'reference_batch',batchKey,{items,targetStoreId:options?.targetStoreId??null},async()=>{
        const count=await setAssetReferencesBatch(tx,tenantId,items);
        return {count};
      });
    },
    /** 系统上下文释放素材引用（豁免操作者撤权/离职/租户冻结拦阻，按排序 ID 固定锁序） */
    async syncAssetReferencesSystemInTx(
      tx: TenantTx,
      tenantId: TenantId,
      rawItems: readonly AssetReference[],
    ) {
      if (rawItems.length === 0) return { count: 0 };
      const items = rawItems.map((raw) => AssetReferenceSchema.parse(raw));
      const uniqueIds = [...new Set(items.map((i) => i.assetId))].sort();
      await lockAssets(tx, tenantId, uniqueIds);
      const count = await setAssetReferencesBatch(tx, tenantId, items);
      return { count };
    },
    /** 系统上下文记录素材冷却使用（用于 931 异步终态回执转 7 天冷却，豁免撤权/冻结拦阻） */
    async recordAssetUsageSystemInTx(tx: TenantTx, tenantId: TenantId, raw: AssetUse) {
      const item = AssetUseSchema.parse(raw);
      const uniqueIds = [...new Set([item.assetId, ...item.parentIds])].sort();
      await lockAssets(tx, tenantId, uniqueIds);
      await addAssetUsage(tx, tenantId, item);
      return { assetId: item.assetId, parentIds: item.parentIds };
    },
    /** 在调用方已有 TenantTx 内按单作品绝对贡献幂等 UPSERT 并原子差额更新 media_assets 汇总列（CHG-06） */
    async syncWorkAttributionContributionInTx(
      tx: TenantTx,
      tenantId: TenantId,
      input: {
        readonly assetIds: readonly AssetId[];
        readonly sourceType: 'VIRAL_CONTENT';
        readonly sourceObjectId: string;
        readonly impressions: number;
        readonly leads: number;
      },
    ): Promise<void> {
      const uniqueAssetIds = [...new Set(input.assetIds)].sort();
      if (uniqueAssetIds.length === 0) return;
      const safeImpressions = Math.max(0, Math.trunc(input.impressions));
      const safeLeads = Math.max(0, Math.trunc(input.leads));
      await lockAssets(tx, tenantId, uniqueAssetIds);
      const prevMap = await findWorkContributionsBatch(
        tx,
        tenantId,
        uniqueAssetIds,
        input.sourceType,
        input.sourceObjectId,
      );
      await upsertWorkContributionsBatch(
        tx,
        tenantId,
        uniqueAssetIds.map((assetId) => ({
          assetId,
          sourceType: input.sourceType,
          sourceObjectId: input.sourceObjectId,
          impressions: safeImpressions,
          leads: safeLeads,
        })),
      );
      const deltas = uniqueAssetIds
        .map((assetId) => {
          const prev = prevMap.get(assetId);
          return {
            assetId,
            deltaImpressions: safeImpressions - (prev?.impressions ?? 0),
            deltaLeads: safeLeads - (prev?.leads ?? 0),
          };
        })
        .filter((d) => d.deltaImpressions !== 0 || d.deltaLeads !== 0);
      if (deltas.length > 0) {
        await applyAssetMetricsDeltaBatch(tx, tenantId, deltas);
      }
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
