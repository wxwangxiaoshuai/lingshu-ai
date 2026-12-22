import {calculateUsageMetering} from '@lingshu/billing';
import {AppError, MeteringUsageInputSchema,type AssetMediaType,type MeteringUsageInput,
  type PlanCode,type PricingMeterRuleSnapshot} from '@lingshu/shared';

type Step='VISION'|'OCR'|'ASR'|'SUMMARY'|'EMBEDDING';
type Bound={rule:PricingMeterRuleSnapshot;usage:MeteringUsageInput};
type Media={mediaType:AssetMediaType;durationMs:number|null;hasAudio:boolean};

export const ASR_CHUNK_SECONDS=60;

export function requiredSteps(media:Media) {
  const steps:Step[]=[];
  if(media.mediaType!=='IMAGE'&&(!media.durationMs||!Number.isSafeInteger(media.durationMs)||media.durationMs<1))
    throw AppError.validation({durationMs:['无法核实时长']});
  const seconds=Math.ceil((media.durationMs??0)/1000);
  const frames=media.mediaType==='VIDEO'?Math.min(seconds,12):Number(media.mediaType==='IMAGE');
  for(let i=0;i<frames;i++)steps.push('VISION','OCR');
  // 同步 ASR 通道硬限 60s/25MB，超过 60s 按 60s 分段转写，确保每段可独立回执与计费。
  const asrChunks=media.mediaType==='AUDIO'||(media.mediaType==='VIDEO'&&media.hasAudio)?Math.max(1,Math.ceil(seconds/ASR_CHUNK_SECONDS)):0;
  for(let i=0;i<asrChunks;i++)steps.push('ASR');
  steps.push('SUMMARY','EMBEDDING');
  return {steps,seconds,asrChunks};
}

/** 无缓存上界逐项取整，不能合并后再向上取整。预传传套餐上限，确认后传解码结果。 */
export function quoteUnderstanding(media:Media,planCode:PlanCode,occurredAt:Date,
  parent:PricingMeterRuleSnapshot,bounds:Partial<Record<Step,Bound>>) {
  if(parent.meterKey!=='asset.understand'||!parent.freeOnFailure||parent.costConfig.mode!=='FLAT_UNIT'
    ||parent.costConfig.unitStep!==1||parent.chargeConfig.strategy!=='FIXED_POINTS'
    ||parent.chargeConfig.pointsPerUnit!==1||(parent.planDiscountBps[planCode]??10000)!==10000)
    throw AppError.validation({pricing:['素材理解父计量配置不可用']});
  const {steps,seconds}=requiredSteps(media);
  let remainingAsrSeconds=seconds;
  const breakdown=steps.map((step,index)=>{
    const bound=bounds[step];
    if(!bound)throw AppError.validation({pricing:['素材理解缺少子项价格']});
    const {rule}=bound;
    const usage=MeteringUsageInputSchema.parse(bound.usage);
    if(usage.mode==='LLM_TOKEN'){
      usage.inputUncachedTokens+=usage.inputCachedTokens??0;
      usage.inputCachedTokens=0;
    }else if(step==='ASR'){
      const chunk=Math.max(1,Math.min(ASR_CHUNK_SECONDS,remainingAsrSeconds));
      remainingAsrSeconds=Math.max(0,remainingAsrSeconds-chunk);
      usage.quantity=chunk;
    }
    const {points,costCnyMicros}=calculateUsageMetering({rule,planCode,occurredAt,usage});
    return {step,index,usage,points,costCnyMicros,meterKey:rule.meterKey,version:rule.version};
  });
  const quantity=breakdown.reduce((n,c)=>n+c.points,0);
  const costCnyMicros=breakdown.reduce((n,c)=>n+c.costCnyMicros,0);
  if(!Number.isSafeInteger(quantity)||!Number.isSafeInteger(costCnyMicros))throw new RangeError('素材报价超出整数范围');
  return {estimatedUsage:{mode:'FLAT_UNIT' as const,quantity},costCnyMicros,breakdown,parentVersion:parent.version};
}

interface Evidence {
  current:boolean;
  ownsEpoch:boolean;
  pending:boolean;
  snapshotValid:boolean;
  intent:'SETTLING'|'RELEASING';
  points:number;
  ledger:'MATCHED'|'NONE'|'CONFLICT';
  bill:'HELD'|'COMMITTED'|'RELEASED'|'UNKNOWN';
  reason:string|null;
  confirmedFailureReason?:string;
}

/** 外部响应丢失时仅以原单、消费流水和快照共同判定，不能从超时推断未扣费。 */
export function nextUnderstandingAction(e:Evidence) {
  if(!e.current||!e.ownsEpoch)return 'STOP';
  if(e.pending||e.bill==='UNKNOWN'||e.ledger==='CONFLICT')return 'RECONCILE';
  if(e.bill==='COMMITTED'){
    if(e.intent!=='SETTLING'||e.ledger!=='MATCHED'||e.points<=0)return 'RECONCILE';
    return e.snapshotValid?'PUBLISH':'REFUND_CASE';
  }
  if(e.ledger!=='NONE')return 'RECONCILE';
  if(e.bill==='HELD'){
    if(e.intent==='SETTLING'&&e.snapshotValid)return 'SETTLE_ORIGINAL';
    if(e.intent==='RELEASING'&&e.confirmedFailureReason)return 'RELEASE_ORIGINAL';
    return 'RECONCILE';
  }
  if(e.reason==='ZERO_USAGE'&&e.intent==='SETTLING'&&e.points===0)
    return e.snapshotValid?'PUBLISH':'RECOVER_SNAPSHOT';
  if(e.intent==='RELEASING'&&e.confirmedFailureReason&&e.confirmedFailureReason===e.reason&&e.reason!=='ZERO_USAGE')
    return 'FAIL_WITHOUT_DEBIT';
  return 'RECONCILE';
}
