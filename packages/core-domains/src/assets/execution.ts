import {createHash} from 'node:crypto';
import {z} from 'zod';
import {FileIdSchema,AssetReceiptSchema as receipt,AssetOutputSchema as output,AssetFeeSchema as fee,AssetSummarySchema,RedisKeys,type TenantContext,type HoldId,type AssetModelRequest,
  type AssetModelOutput} from '@lingshu/shared';
import {readAssetCache,publishAssetCache,type TenantTx,type UpsertFileParseCacheInput,checkpointAssetAttempt,withTenantTransaction,type LingShuDb,type AssetRow,type claimAssetAttempt} from '@lingshu/db';
import type {LeaseGuard,RedisHandle} from '@lingshu/redis';
import type {CreditQueryPort} from '../credit/credit-query.port.js';
import type {MeteringService} from '../catalog-pricing/metering.service.js';
import {extractAssetInputs} from './media-probe.js';

export const manifest=z.array(z.object({step:z.enum(['VISION','SUMMARY','OCR','ASR','EMBEDDING']),
  modelKey:z.string(),claimId:z.string().uuid(),state:z.enum(['NEW','SENT','DONE']),receipt:receipt.optional()})).min(1).max(32);
type Part=z.infer<typeof manifest>[number];
export type Attempt=NonNullable<Awaited<ReturnType<typeof claimAssetAttempt>>>;
export interface ExecutionDeps {
  db:LingShuDb;
  meter:MeteringService;
  credit:CreditQueryPort;
  redis:RedisHandle['client'];
  run:(ctx:TenantContext,req:AssetModelRequest)=>Promise<{fee:z.infer<typeof fee>;output:AssetModelOutput}>;
}
export type Execution={ctx:TenantContext;asset:AssetRow;attempt:Attempt;guard:LeaseGuard;holdId:HoldId};
type Inputs=Awaited<ReturnType<typeof extractAssetInputs>>;

function version(asset:AssetRow,part:Part,index:number){
  const fingerprint=createHash('sha256').update(JSON.stringify([asset.fingerprint,part.modelKey,
    asset.durationMs,asset.hasAudio,index])).digest('hex');
  return 'asset:v1:'+asset.mediaType+':'+part.step+':'+fingerprint;
}

function reusable(part:Part){
  return part.step==='VISION'||part.step==='ASR'||part.step==='OCR';
}

/** 仅复用已发布的原件解析，不复用用户文本、合规判定或待核回执。 */
async function applyCache(deps:ExecutionDeps,job:Execution,parts:Part[]){
  const {asset,ctx}=job;
  const keys=parts.map((p,i)=>version(asset,p,i));
  const wanted=keys.filter((_,i)=>parts[i]!.state==='NEW'&&reusable(parts[i]!));
  if(!wanted.length)return;
  const rows=await withTenantTransaction(deps.db,ctx.tenantId,tx=>
    readAssetCache(tx,ctx.tenantId,FileIdSchema.parse(asset.fileId),wanted));
  for(const row of rows){
    const part=parts[keys.indexOf(row.version)]!;
    let parsed;
    try{parsed=output.safeParse(JSON.parse(row.text));}catch{continue;}
    if(!parsed.success||parsed.data.step!==part.step)continue;
    part.receipt={output:parsed.data,fee:{modelKey:part.modelKey,capabilityFamily:part.step,
      invocationId:'cache:'+part.claimId,points:0,costCnyMicros:0}};
    part.state='DONE';
  }
}

export async function writeAnalysisCache(tx:TenantTx,job:Execution) {
  const {asset,ctx,attempt}=job;
  const entries:UpsertFileParseCacheInput[]=[];
  manifest.parse(attempt.steps).forEach((part,i)=>{
    if(!reusable(part)||part.state!=='DONE'||!part.receipt||part.receipt.output.step!==part.step)return;
    const parsedText=JSON.stringify(part.receipt.output);
    if(Buffer.byteLength(parsedText)>2*1024**2)return;
    entries.push({fileId:FileIdSchema.parse(asset.fileId),bridgeStrategyVersion:version(asset,part,i),
      modality:asset.mediaType==='VIDEO'?'video':asset.mediaType==='AUDIO'?'audio':'image',
      parseSource:part.step==='VISION'?'bridge_vision':part.step==='OCR'?'bridge_ocr':'bridge_asr',
      durationMs:asset.durationMs,parsedText,charCount:parsedText.length,summaryPreview:''});
  });
  await publishAssetCache(tx,ctx.tenantId,entries);
}

function request(job:Execution,parts:Part[],i:number,media:Inputs):AssetModelRequest {
  const {step,claimId,modelKey}=parts[i]!;
  const common={claimId,modelKey,holdId:job.holdId,signal:job.guard.signal};
  if(step==='VISION'||step==='OCR')return {...common,step,jpeg:media.images[Math.floor(i/2)]!};
  if(step==='ASR'){
    const idx=parts.slice(0,i).filter(p=>p.step==='ASR').length;
    const chunk=media.speeches[idx]!;
    return {...common,step,wav:chunk.wav,seconds:chunk.seconds};
  }
  const values=parts.slice(0,i).map(p=>p.receipt!.output.value);
  const text=JSON.stringify(step==='SUMMARY'?values:values.at(-1));
  return {...common,step,text};
}

async function persist(deps:ExecutionDeps,job:Execution,parts:Part[]) {
  await job.guard.checkpoint('remote');
  return withTenantTransaction(deps.db,job.ctx.tenantId,tx=>
    checkpointAssetAttempt(tx,job.ctx.tenantId,job.attempt,'EXECUTING','EXECUTING',{steps:parts}));
}

/** 每步先记派发意图。重入看不到回执时只登记待核，不向供应商重复派发。 */
async function invoke(deps:ExecutionDeps,job:Execution,parts:Part[],i:number,media:Inputs) {
  const part=parts[i]!;
  const key=RedisKeys.externalOperationReceipt(job.ctx.tenantId,job.attempt.id,part.claimId);
  if(part.state==='SENT'){
    const existing=await deps.redis.get(key);
    const original=z.object({claimId:z.literal(part.claimId),receipt}).safeParse(job.attempt.breakdown);
    const cached=existing?receipt.parse(JSON.parse(existing)):undefined;
    if(original.success&&cached&&JSON.stringify(original.data.receipt)!==JSON.stringify(cached))
      throw new Error('素材原回执冲突');
    part.receipt=original.success?original.data.receipt:cached;
    if(!part.receipt)throw new Error('素材请求待核');
  }else{
    part.state='SENT';
    await persist(deps,job,parts);
    await job.guard.checkpoint('remote');
    part.receipt=receipt.parse(await deps.run(job.ctx,request(job,parts,i,media)));
  }
  if(part.receipt.output.step!==part.step||part.receipt.fee.modelKey!==part.modelKey)throw new Error('素材回执不匹配');
  part.state='DONE';
  try {
    await persist(deps,job,parts);
  }catch(error){
    await deps.redis.set(key,JSON.stringify(part.receipt),'EX',86400,'NX');
    throw error;
  }
  await deps.redis.del(key);
}

export const preparedSchema=z.object({summary:AssetSummarySchema,ocr:z.string(),transcript:z.string(),model:z.string(),
  vector:z.array(z.number().finite()).length(1024),visual:z.enum(['PASS','WARNING','BLOCKED']),fees:z.array(fee).min(1)});
export type Prepared=z.infer<typeof preparedSchema>;

function combine(parts:Part[]):Prepared {
  const results=parts.map(p=>p.receipt!.output);
  const summary=results.find(o=>o.step==='SUMMARY');
  const embedding=results.find(o=>o.step==='EMBEDDING');
  const images=results.filter(o=>o.step==='VISION');
  const visual=images.some(i=>i.value.risky)?'BLOCKED':images.some(i=>i.value.watermark)?'WARNING':'PASS';
  const ocr=results.flatMap(o=>o.step==='OCR'?[o.value]:[]).join('\n');
  const transcript=results.flatMap(o=>o.step==='ASR'?[o.value]:[]).join('\n');
  return preparedSchema.parse({summary:summary?.value,ocr,transcript,model:parts.at(-1)!.modelKey,
    vector:embedding?.value,visual,fees:parts.map(p=>p.receipt!.fee)});
}

export function checksum(job:Execution,data:Prepared) {
  return createHash('sha256').update(JSON.stringify([job.ctx.tenantId,job.asset.id,job.asset.fingerprint,
    job.attempt.id,job.attempt.inputRevision,job.holdId,preparedSchema.parse(data)])).digest('hex');
}

// 主快照不可读时仅从同单完整分步回执恢复，不能靠重新推理或重新计价补齐。
export function recoverPrepared(job:Execution):Prepared {
  const {attempt}=job;
  if(attempt.holdId!==job.holdId)throw new Error('素材原单不匹配');
  const primary=preparedSchema.safeParse(attempt.snapshot);
  if(primary.success&&checksum(job,primary.data)===attempt.checksum)return primary.data;
  const parts=manifest.parse(attempt.steps);
  if(parts.some(p=>p.state!=='DONE'||p.receipt?.output.step!==p.step||p.receipt.fee.modelKey!==p.modelKey))
    throw new Error('素材分步回执不完整');
  const restored=combine(parts);
  if(checksum(job,restored)!==attempt.checksum)throw new Error('素材回执校验失败');
  return restored;
}

export async function executeSteps(deps:ExecutionDeps,job:Execution,media:Inputs) {
  const parts=manifest.parse(job.attempt.steps);
  await applyCache(deps,job,parts);
  await job.guard.checkpoint('remote');
  const {ctx,holdId,attempt}=job;
  if(!await deps.meter.bindModelDispatch(ctx,{holdId,actionId:attempt.id})){
    const hold=await deps.credit.getHoldById(ctx,holdId);
    const dispatch=z.object({actionId:z.string()}).safeParse(hold?.meta.modelDispatch);
    if(hold?.status!=='HELD'||!dispatch.success||dispatch.data.actionId!==attempt.id)
      throw new Error('素材父单派发身份待核');
  }
  try {
    // 顺序依赖且单次最多 27 项。每步持久化成功后才能启动下一步。
    for(let i=0;i<parts.length;i++){
      if(parts[i]!.state!=='DONE')await invoke(deps,job,parts,i,media);
    }
  } finally {
    await deps.meter.markFeeUnknown(ctx,{kind:'model',holdId,actionId:attempt.id});
  }
  const snapshot=combine(parts);
  await job.guard.checkpoint('remote');
  return withTenantTransaction(deps.db,ctx.tenantId,tx=>checkpointAssetAttempt(tx,ctx.tenantId,attempt,
    'EXECUTING','PREPARED',{snapshot,checksum:checksum(job,snapshot),breakdown:snapshot.fees}));
}
