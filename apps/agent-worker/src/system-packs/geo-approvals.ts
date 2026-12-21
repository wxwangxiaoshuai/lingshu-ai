import {GeoAnchorApprovalSchema,GeoContentApprovalSchema,GeoPublishApprovalCardPropsSchema,GeoAnchorSyncCardPropsSchema,IdFactory,assertPermission,AppError} from '@lingshu/shared';
import {buildPublicAnchorUrl} from '@lingshu/core-domains/geo';
import type {HitlCustomCardBuilder,ToolSpec} from '@lingshu/agent-runtime';
import type {SysGeoPackDeps} from './sys-geo.pack.js';

function stale():never{
 throw new AppError({code:'RESOURCE_CONFLICT',httpStatus:409,message:'版本已变化或当前门店不可访问，请重新核对'});
}
export function geoApprovals(deps:SysGeoPackDeps):ToolSpec[]{
 if(!deps.anchorService||!deps.syndicateService)return [];
 const anchor:ToolSpec<typeof GeoAnchorApprovalSchema>={
 name:'geo_publish_anchor',description:'确认并公开当前门店指定版本的名片，须明确要求上线才可调用',
 parameters:GeoAnchorApprovalSchema,minPlanCode:'LITE',requiredPermission:'content.publish',hitlLevel:'L2_INLINE_CONFIRM',
 async execute(ctx,args){
 assertPermission(ctx,'content.publish');
 const rows=await deps.anchorService!.listAnchorPages(ctx);
 if(!rows.some(row=>row.id===args.anchorPageId&&row.storeId===(ctx.storeId??null)))stale();
 const page=await deps.anchorService!.publishAnchorPage(ctx,args.anchorPageId,args.expectedSnapshotVersion);
 return {anchorPageId:page.id,indexState:page.indexState};
 }};
 const content:ToolSpec<typeof GeoContentApprovalSchema>={
 name:'geo_publish_content',description:'确认当前门店渠道稿件并提交执行。公众号正式群发前必须明确用户意愿。',
 parameters:GeoContentApprovalSchema,minPlanCode:'LITE',requiredPermission:'content.publish',hitlLevel:'L2_INLINE_CONFIRM',
 async execute(ctx,args){
 assertPermission(ctx,'content.publish');
 const item=(await deps.syndicateService!.listSyndicateContents(ctx)).find(i=>i.id===args.contentId);
 if(!item||!(await deps.probeService!.listKeywords(ctx)).some(t=>t.id===item.keywordId&&t.storeId===(ctx.storeId??null)))stale();
 const result=await deps.syndicateService!.publishSyndicateContent(ctx,args.contentId,{expectedUpdatedAt:args.expectedUpdatedAt,publishMode:args.publishMode,editedTitle:args.title,editedBodyMarkdown:args.summary});
 return {contentId:result.content.id,publishStatus:result.content.publishStatus};
 }};
 return [anchor as ToolSpec,content as ToolSpec];
}
export function geoBuilders(deps:SysGeoPackDeps){
 const builders=new Map<string,HitlCustomCardBuilder>();
 builders.set('geo_publish_anchor',async(ctx,input)=>{
 const args=GeoAnchorApprovalSchema.parse(input.args);
 const page=(await deps.anchorService?.listAnchorPages(ctx))?.find(p=>p.id===args.anchorPageId);
 if(!page||!deps.publicBaseUrl||page.storeId!==(ctx.storeId??null)||page.snapshotVersion!==args.expectedSnapshotVersion)stale();
 const draft=page.draftSnapshotJson??{},prior=page.publishedSnapshotJson??{};
 const route=draft._route as {tenantSlug:string;storeSlug:string|null}|undefined;
 const diffFields=Object.entries({storeName:'名称',mainBusiness:'业务',address:'地址',businessHours:'营业时间',contactPhone:'电话',wecomQrUrl:'企业微信',leadFormEnabled:'在线预约',giftCode:'口令'})
 .filter(([key])=>prior[key]!==draft[key]).map(([key,fieldLabel])=>{
 const label=(v:unknown)=>key==='wecomQrUrl'?(v?'已配置':'未配置'):String(v??'').slice(0,400);
 return {fieldLabel,before:label(prior[key]),after:label(draft[key])};
 });
 const props=GeoAnchorSyncCardPropsSchema.parse({approvalId:input.approvalId,anchorPageId:page.id,storeName:draft.storeName,publicUrl:buildPublicAnchorUrl(deps.publicBaseUrl,route?.tenantSlug??page.tenantSlug,route?route.storeSlug:page.storeSlug),canDecide:true,diffFields,compliancePassed:page.complianceState==='PASS'&&page.factsComplete&&!page.adminForceOffline});
 return {version:'1.0',updateComponents:{surfaceId:IdFactory.surface(),components:[{id:'geo_sync_'+page.id,component:'geo_anchor_sync_card',props}]}};
 });
 builders.set('geo_publish_content',async(ctx,input)=>{
 const args=GeoContentApprovalSchema.parse(input.args);
 const item=(await deps.syndicateService?.listSyndicateContents(ctx))?.find(p=>p.id===args.contentId);
 if(!item||item.updatedAt.toISOString()!==args.expectedUpdatedAt||!(await deps.probeService!.listKeywords(ctx)).some(t=>t.id===item.keywordId&&t.storeId===(ctx.storeId??null)))stale();
 const props=GeoPublishApprovalCardPropsSchema.parse({approvalId:input.approvalId,contentId:item.id,channel:item.channel,title:args.title??item.title,summaryPreview:item.summary,bodyMarkdown:args.summary??item.bodyMarkdown,expectedUpdatedAt:args.expectedUpdatedAt,canDecide:true,compliancePassed:item.complianceState==='PASS',softAttributionCode:item.softAttributionCode??undefined});
 return {version:'1.0',updateComponents:{surfaceId:IdFactory.surface(),components:[{id:'geo_content_'+item.id,component:'geo_publish_approval_card',props}]}};
 });
 return builders;
}
