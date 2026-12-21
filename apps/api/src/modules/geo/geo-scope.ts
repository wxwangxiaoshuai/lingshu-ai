import { AppError, type TenantContext, type StoreId } from '@lingshu/shared';
import type { MerchantGeoRoutesDeps } from './merchant-geo.routes.js';

/** 宿主已解析并核对活动门店。正文和查询不得覆盖当前门店。 */
export function activeStore(ctx:TenantContext, requested?:StoreId|null){
 if(requested&&requested!==ctx.storeId)throw AppError.forbidden('门店选择已变化，请刷新后重试');
 if(!ctx.storeId&&ctx.role!=='tenant_owner')throw AppError.forbidden('请先选择所属门店');
 return ctx.storeId;
}

export function scopedPages<T extends {storeId:string|null}>(ctx:TenantContext,rows:T[]){
 if(ctx.role==='tenant_owner')return rows;
 return rows.filter(row=>!!ctx.storeId&&row.storeId===ctx.storeId);
}

export async function scopedContent(deps:MerchantGeoRoutesDeps,ctx:TenantContext){
 const items=await deps.syndicateService.listSyndicateContents(ctx);
 if(ctx.role==='tenant_owner')return items;
 const terms=await deps.probeService.listKeywords(ctx);
 const ids=new Set(terms.filter(k=>k.storeId===ctx.storeId).map(k=>k.id));
 return items.filter(i=>ids.has(i.keywordId));
}

/** 各类资源 ID 仍须核对所属门店，不能仅依赖前端列表过滤。 */
export async function assertGeoResource(deps:MerchantGeoRoutesDeps,ctx:TenantContext,kind:'page'|'term'|'content'|'audit'|'execution',id:string){
 activeStore(ctx);
 const match=async()=>{
 switch(kind){
 case 'page':return (await deps.anchorService.listAnchorPages(ctx)).some(p=>p.id===id&&p.storeId===(ctx.storeId??null));
 case 'term':return (await deps.probeService.listKeywords(ctx)).some(k=>k.id===id&&k.storeId===(ctx.storeId??null));
 case 'audit':return (await deps.syndicateService.listPoiAudits(ctx,ctx.storeId)).some(a=>a.id===id);
 case 'content':
 case 'execution':return (await scopedContent(deps,ctx)).some(c=>(kind==='content'?c.id:c.desktopExecutionId)===id);
 }
 };
 if(!await match())throw AppError.forbidden('无法访问该门店资源');
}
