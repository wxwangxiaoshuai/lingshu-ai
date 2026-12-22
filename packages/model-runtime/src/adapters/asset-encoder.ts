import {SYSTEM_ROUTING_PROFILE_KEYS,type TenantContext} from '@lingshu/shared';
import type {ModelRuntimeClient} from '../types.js';

/** 搜索复用已有文本嵌入路由，记录平台成本，不消耗商家积分。 */
export function createAssetEncoder(runtime:ModelRuntimeClient) {
  return async (text:string,signal:AbortSignal,ctx:TenantContext)=>{
    const res=await runtime.embedding.embed(ctx,{
      text,signal,normalizeL2:true,dimensions:1024,
      target:{mode:'profile',profileKey:SYSTEM_ROUTING_PROFILE_KEYS.KB_EMBEDDING},
      idempotencyKey:'asset_query:'+ctx.traceId,
      billingContext:{mode:'PLATFORM_WAIVED',reason:'素材搜索'},
    });
    return {model:res.meta.modelKey,values:[...res.vector]};
  };
}

import type {ModelRuntimeInstance} from '../index.js';
import type {ModelCapability} from '@lingshu/shared';

const keys=SYSTEM_ROUTING_PROFILE_KEYS;
const routes={
  VISION:[keys.CHAT_DEFAULT,'vision'],SUMMARY:[keys.CHAT_DEFAULT,'chat'],
  OCR:[keys.DOC_OCR,'ocr'],ASR:[keys.SPEECH_ASR,'asr'],EMBEDDING:[keys.KB_EMBEDDING,'embedding'],
} as const satisfies Record<string,readonly [string,ModelCapability]>;

/** 只取启用且供应商可用的候选，报价不触发供应商请求，也不暴露账号凭据。 */
export function createAssetModelBounds(runtime:ModelRuntimeInstance) {
  return async (steps:readonly (keyof typeof routes)[])=>{
    const snapshot=await runtime.configCache.getSnapshot();
    return steps.flatMap(step=>{
      const [key,capability]=routes[step];
      const profile=snapshot.profilesByKey.get(key);
      if(!profile)return [];
      const chain=[...profile.fixedChainJson,...profile.fastChainJson,...profile.proChainJson];
      for(const modelKey of chain){
        const model=snapshot.assetsByKey.get(modelKey);
        if(!model?.capabilities.includes(capability)||!snapshot.providersById.has(model.providerId))continue;
        const config=model.configJson;
        if(step==='EMBEDDING'&&(!('supportedDimensions' in config)||!config.supportedDimensions.includes(1024)))continue;
        const input='contextWindowTokens' in config?config.contextWindowTokens:
          'maxInputTokens' in config?config.maxInputTokens:0;
        const output='maxOutputTokens' in config?config.maxOutputTokens:0;
        return [{step,modelKey,input,output}];
      }
      return [];
    });
  };
}
