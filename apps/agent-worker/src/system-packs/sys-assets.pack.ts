import {z} from 'zod';
import {AssetIdSchema,AssetUnderstandCardSchema,AssetListSchema,AssetPickerCardSchema,IdFactory,type A2UIV1Message} from '@lingshu/shared';
import type {SystemCapabilityPack,ToolSpec,ToolA2uiResultMarker} from '@lingshu/agent-runtime';
import type {createAssetService,createAssetDistribution} from '@lingshu/core-domains/assets';
import {buildDeepLinkNavSurfaceMessage} from './sys-nav.pack.js';

const params=AssetListSchema.pick({q:true,mediaType:true,shotRole:true,aspectRatio:true,anchorSlot:true,storeId:true})
  .extend({anchors:z.boolean().optional(),understandAssetId:AssetIdSchema.optional()}).strict();

export function createSysAssetsPack(port:ReturnType<typeof createAssetDistribution>,service:ReturnType<typeof createAssetService>):SystemCapabilityPack {
  const tool:ToolSpec<typeof params>={
    name:'sys_assets_search',displayName:'从素材库选取',description:'按关键词、媒体类型或镜头角色搜索可用素材，查询品牌锚点缺口，或传 understandAssetId 查看素材理解进度并由商家确认补全。',
    parameters:params,requiredPermission:'workspace.chat',timeoutMs:5000,retryable:true,
    async execute(ctx,{anchors,understandAssetId,...filters}):Promise<ToolA2uiResultMarker> {
      if(understandAssetId){
        const {id,revision,title,analysis,light,status}=await service.detail(ctx,understandAssetId);
        if(status!=='ACTIVE')return {data:{status},__a2uiSurfaces:[]};
        const props=AssetUnderstandCardSchema.parse({id,revision,title,analysis,light});
        return {data:props,__a2uiSurfaces:[{version:'1.0',updateComponents:{surfaceId:IdFactory.surface(),
          components:[{id:'asset_understand',component:'asset_understand_card',props}]}}]};
      }
      if(anchors) {
        const slots=await port.getBrandAnchors(ctx.tenantId,ctx,filters.storeId);
        const missing=slots.filter(row=>!row.assetId).map(row=>row.slot);
        return {data:{slots,missing},__a2uiSurfaces:[buildDeepLinkNavSurfaceMessage({
          pageKey:'assets_anchors',pageTitle:'品牌视觉锚点',reason:missing.length?'部分品牌锚点尚未就绪':'查看品牌视觉锚点',
          routePath:'/assets?view=anchors',ctaLabel:'查看锚点',
        })]};
      }
      const result=await port.searchAssetsForAgent(ctx.tenantId,ctx,AssetListSchema.parse({...filters,limit:3}),{passOnly:true});
      const items=result.items.map(({assetId,title,mediaType,light,aspectRatio,durationMs,leads})=>
        ({assetId,title,mediaType,light:light==='WARNING'?'WARNING' as const:'PASS' as const,aspectRatio,durationMs,leads}));
      const surface:A2UIV1Message=items.length?{
        version:'1.0',updateComponents:{surfaceId:IdFactory.surface(),components:[{
          id:'asset_picker',component:'asset_picker_card',props:AssetPickerCardSchema.parse({items}),
        }]},
      }:buildDeepLinkNavSurfaceMessage({pageKey:'assets_library',pageTitle:'素材库',reason:'暂无匹配且已通过合规体检的素材',
        routePath:'/assets',ctaLabel:'前往素材库'});
      return {data:{items,keywordOnly:result.keywordOnly},__a2uiSurfaces:[surface]};
    },
  };
  return {packCode:'sys_assets',displayName:'素材库',description:'查找商家图片、音视频与品牌视觉锚点',
    executionMode:'sync',preload:false,requiredPermissions:['workspace.chat'],minPlanCode:'TRIAL',
    usageGuide:'创作前选取已通过体检的商家素材。继续创作前须重新检查权限和合规状态。',tools:[tool]};
}
