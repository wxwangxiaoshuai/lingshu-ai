import {canExecuteActiveAiTasks} from '@lingshu/billing';
import {lockAssets,tenantRepository,withTenantTransaction,type LingShuDb} from '@lingshu/db';
import {AppError,AssetQuoteSchema,PlanCodeSchema,assetMediaLimits,assertPermission,
  type AssetQuoteRequest,type TenantContext,type PricingMeterRuleSnapshot} from '@lingshu/shared';
import type {CreditQueryPort} from '../credit/credit-query.port.js';
import type {PricingService} from '../catalog-pricing/pricing.service.js';
import {toPricingMeterRuleSnapshot} from '../catalog-pricing/domain/catalog-pricing.types.js';
import {canAccessAsset} from './domain/policy.js';
import {verifyActor} from './write-context.js';
import {requiredSteps,quoteUnderstanding} from './domain/understanding.js';

type Step=ReturnType<typeof requiredSteps>['steps'][number];
type Model={step:Step;modelKey:string;input:number;output:number};
export interface AssetQuoteDependencies {
  db:LingShuDb;
  credit:CreditQueryPort;
  pricing?:PricingService;
  models?:(steps:readonly Step[])=>Promise<Model[]>;
}

export function unavailable() {
  return AppError.of({code:'MODEL_CAPABILITY_UNAVAILABLE',httpStatus:503,message:'素材理解所需模型尚未就绪'});
}

async function inputs(db:LingShuDb,ctx:TenantContext,request:AssetQuoteRequest) {
  assertPermission(ctx,'workspace.chat');
  return withTenantTransaction(db,ctx.tenantId,async tx=>{
    await verifyActor(tx,ctx);
    const tenant=await tenantRepository.findById(tx,ctx.tenantId);
    if(!tenant||tenant.isFrozen)throw AppError.of({code:'TENANT_FROZEN_READONLY',httpStatus:403,message:'企业已冻结'});
    if(!canExecuteActiveAiTasks(tenant.status))
      throw AppError.of({code:'SUBSCRIPTION_NOT_ACTIVE',httpStatus:403,message:'当前订阅不支持执行 AI 任务'});
    const plan=PlanCodeSchema.parse(tenant.entitlementsSnapshot.planCode);
    if('mediaTypes' in request)return {plan,media:request.mediaTypes.map(mediaType=>({
      mediaType,durationMs:assetMediaLimits(mediaType,plan==='TRIAL').durationMs,hasAudio:mediaType!=='IMAGE',
    }))};
    const rows=await lockAssets(tx,ctx.tenantId,request.items.map(i=>i.assetId));
    const media=request.items.map(({assetId,revision})=>{
      const row=rows.find(a=>a.id===assetId);
      if(!row||!canAccessAsset(ctx,row,'understand'))throw AppError.forbidden('无权理解该素材');
      if(row.revision!==revision||row.status!=='ACTIVE'||!['STORED_ONLY','FAILED'].includes(row.analysis))
        throw AppError.validation({items:['素材已变更或正在理解，请刷新']});
      return {mediaType:row.mediaType,durationMs:row.durationMs,hasAudio:row.hasAudio};
    });
    return {plan,media};
  });
}

function bound(model:Model,rule:PricingMeterRuleSnapshot) {
  if(rule.costConfig.mode==='FLAT_UNIT')return {rule,usage:{mode:'FLAT_UNIT' as const,quantity:1}};
  if(!model.input)throw unavailable();
  return {rule,usage:{mode:'LLM_TOKEN' as const,inputUncachedTokens:model.input,outputTokens:model.output}};
}

/** 同批只读一次可用余额，最多五个不同子模型和一个父计量项，不按帧重复查价。 */
export async function prepareAssetQuote(deps:AssetQuoteDependencies,ctx:TenantContext,request:AssetQuoteRequest){
    const {media,plan}=await inputs(deps.db,ctx,request);
    const account=await deps.credit.getSpendableSummary(ctx);
    if(account.status!=='ACTIVE')
      throw AppError.of({code:'CREDIT_ACCOUNT_FROZEN',httpStatus:403,message:'积分账户已冻结'});
    const estimates=await priceMedia(deps,media,plan);
    const points=estimates.reduce((n,q)=>n+q.estimatedUsage.quantity,0);
    const available=account.spendableNetAvailablePoints;
    return {quote:AssetQuoteSchema.parse({points,available,affordable:available>=points}),estimates,plan};
}

export function createAssetQuote(deps:AssetQuoteDependencies) {
  return async(ctx:TenantContext,request:AssetQuoteRequest)=>(await prepareAssetQuote(deps,ctx,request)).quote;
}

export async function priceMedia(deps:Pick<AssetQuoteDependencies,'models'|'pricing'>,
  media:Parameters<typeof requiredSteps>[0][],plan:Parameters<typeof quoteUnderstanding>[1]){
    const {models,pricing}=deps;
    if(!models)throw unavailable();
    const steps=[...new Set(media.flatMap(item=>requiredSteps(item).steps))];
    const resolved=await models(steps);
    if(steps.some(step=>!resolved.some(m=>m.step===step)))throw unavailable();
    if(!pricing)throw AppError.of({code:'PRICING_METER_NOT_FOUND',httpStatus:503,message:'素材理解计价服务未就绪'});
    const keys=[...new Set(['asset.understand',...resolved.map(m=>m.modelKey)])];
    const rules=await Promise.all(keys.map(async key=>toPricingMeterRuleSnapshot(await pricing.getActiveMeterByKey(key))));
    const bounds:Parameters<typeof quoteUnderstanding>[4]={};
    for(const m of resolved)bounds[m.step]=bound(m,rules[keys.indexOf(m.modelKey)]!);
    const now=new Date();
    return media.map(item=>quoteUnderstanding(item,plan,now,rules[0]!,bounds));
}
