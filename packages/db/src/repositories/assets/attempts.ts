import {and,eq,inArray,isNull,lte,sql} from 'drizzle-orm';
import {AppError,type TenantId,type AssetId,type UserId} from '@lingshu/shared';
import type {TenantTx,PlatformTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import {mediaAssets as asset,assetAttempts as attempt} from '../../schema/assets.js';

function conflict() {
  return AppError.of({code:'ASSET_REVISION_CONFLICT',httpStatus:409,message:'素材或理解任务已更新，请刷新'});
}

type Start={id:string;assetId:AssetId;revision:number;actorId:UserId;feeVersion:string;steps:unknown};
export async function queueAssetAttempts(tx:TenantTx,tenantId:TenantId,items:readonly Start[]) {
  if(!items.length||items.length>20||new Set(items.map(i=>i.assetId)).size!==items.length)throw conflict();
  // 整批条件更新，任一版本失效都回滚，不能只建尝试而遗漏素材指针。
  const pairs=items.map(i=>sql`(${i.assetId}::text,${i.revision}::integer,${i.id}::text)`);
  const values=sql`(values ${sql.join(pairs,sql`,`)}) as pending(asset_id,rev,attempt_id)`;
  const rows=await tx.update(asset).set({analysis:'QUEUED',currentAttempt:sql`pending.attempt_id`,
    revision:sql`${asset.revision}+1`,updatedAt:sql`now()`}).from(values).where(tenantWhere(asset,tenantId,
    eq(asset.status,'ACTIVE'),isNull(asset.currentAttempt),inArray(asset.analysis,['STORED_ONLY','FAILED']),
    sql`${asset.id}=pending.asset_id and ${asset.revision}=pending.rev`)).returning({id:asset.id});
  if(rows.length!==items.length)throw conflict();
  await tx.insert(attempt).values(items.map(({revision,...i})=>({...i,tenantId,inputRevision:revision,
    phase:'QUEUED',epoch:0,dispatchGeneration:0,dueAt:sql`now()`})));
}

export function dueAssetAttemptsPlatform(tx:PlatformTx,now:Date) {
  return tx.select({id:attempt.id,tenantId:attempt.tenantId,assetId:attempt.assetId}).from(attempt)
    .where(and(isNull(attempt.endedAt),lte(attempt.dueAt,now))).orderBy(attempt.dueAt,attempt.id).limit(100);
}

/** 投递代次仅用于补发去重，不改变执行权。immediate=true 用于槽位释放后即时唤醒同租户排队任务。 */
export async function reserveAssetDelivery(tx:TenantTx,tenantId:TenantId,id:string,immediate=false) {
  const [row]=await tx.update(attempt).set({dispatchGeneration:sql`${attempt.dispatchGeneration}+1`,
    dueAt:sql`now()+interval '60 seconds'`,updatedAt:sql`now()`}).where(tenantWhere(attempt,tenantId,
    eq(attempt.id,id),isNull(attempt.endedAt),immediate?eq(attempt.phase,'QUEUED'):lte(attempt.dueAt,sql`now()`)))
    .returning({generation:attempt.dispatchGeneration,assetId:attempt.assetId});
  return row;
}

/** 槽位释放后查找同租户最早一条排队尝试，用于即时唤醒避免等待定时扫表。 */
export async function nextQueuedAssetAttempt(tx:TenantTx,tenantId:TenantId) {
  const [row]=await tx.select({id:attempt.id}).from(attempt).where(tenantWhere(attempt,tenantId,
    isNull(attempt.endedAt),eq(attempt.phase,'QUEUED'))).orderBy(attempt.createdAt,attempt.id).limit(1);
  return row?.id??null;
}

type Claim={id:string;assetId:string;epoch:number};
async function current(tx:TenantTx,tenantId:TenantId,key:Omit<Claim,'epoch'>) {
  const [row]=await tx.select({id:asset.id}).from(asset).where(tenantWhere(asset,tenantId,
    eq(asset.id,key.assetId),eq(asset.currentAttempt,key.id),eq(asset.status,'ACTIVE'))).for('update');
  return row;
}

/** 已获得外层分布式锁后才可接管。先锁素材再锁尝试，防止旧回执跨代写入。 */
export async function claimAssetAttempt(tx:TenantTx,tenantId:TenantId,key:Omit<Claim,'epoch'>) {
  if(!await current(tx,tenantId,key))return;
  const [row]=await tx.update(attempt).set({epoch:sql`${attempt.epoch}+1`,updatedAt:sql`now()`,
    dueAt:sql`now()+interval '90 seconds'`}).where(tenantWhere(attempt,tenantId,eq(attempt.id,key.id),
    eq(attempt.assetId,key.assetId),isNull(attempt.endedAt))).returning();
  return row;
}

/** 只有尚未发起建单的尝试允许直接退回仅存储。建单意图已持久化时需先核账。 */
export async function declineAssetAttempt(tx:TenantTx,tenantId:TenantId,key:Claim,reason:string) {
  if(!await current(tx,tenantId,key))return false;
  const [ended]=await tx.update(attempt).set({phase:'DECLINED',endedAt:sql`now()`,updatedAt:sql`now()`,
    breakdown:{reason}}).where(tenantWhere(attempt,tenantId,eq(attempt.id,key.id),eq(attempt.assetId,key.assetId),
    eq(attempt.epoch,key.epoch),eq(attempt.phase,'QUEUED'),isNull(attempt.holdId),isNull(attempt.endedAt)))
    .returning({id:attempt.id});
  if(!ended)return false;
  const [row]=await tx.update(asset).set({analysis:'STORED_ONLY',currentAttempt:null,
    revision:sql`${asset.revision}+1`,updatedAt:sql`now()`}).where(tenantWhere(asset,tenantId,
    eq(asset.id,key.assetId),eq(asset.currentAttempt,key.id),eq(asset.analysis,'QUEUED'))).returning({id:asset.id});
  if(!row)throw conflict();
  return true;
}

type AttemptRow=typeof attempt.$inferSelect;
type Update=Partial<Pick<AttemptRow,'holdId'|'steps'|'breakdown'|'snapshot'|'checksum'|'consumptionId'|'refundId'>>;
const transitions={
  QUEUED:['HOLDING'],HOLDING:['EXECUTING','QUEUED'],EXECUTING:['EXECUTING','PREPARED','RELEASING','UNKNOWN'],
  UNKNOWN:['EXECUTING'],PREPARED:['SETTLING'],SETTLING:['DONE','REFUNDING'],REFUNDING:['FAILED'],RELEASING:['FAILED'],
} as const;

/** 执行代次和终局意图均不可倒退。素材与尝试同事务写，旧任务绝不改变当前结果。 */
export async function checkpointAssetAttempt(tx:TenantTx,tenantId:TenantId,key:Claim,from:keyof typeof transitions,
  to:typeof transitions[keyof typeof transitions][number],patch:Update={}) {
  const allowed:readonly string[]=transitions[from];
  if(!allowed.includes(to)||!await current(tx,tenantId,key))throw conflict();
  const [row]=await tx.update(attempt).set({...patch,phase:to,updatedAt:sql`now()`,
    dueAt:sql`now()+interval '90 seconds'`,endedAt:to==='DONE'||to==='FAILED'?sql`now()`:null})
    .where(tenantWhere(attempt,tenantId,eq(attempt.id,key.id),eq(attempt.assetId,key.assetId),eq(attempt.epoch,key.epoch),
      eq(attempt.phase,from),isNull(attempt.endedAt),patch.holdId?isNull(attempt.holdId):undefined)).returning();
  if(!row)throw conflict();
  if(from==='HOLDING'&&to==='EXECUTING'){
    if(!row.holdId)throw conflict();
    const [changed]=await tx.update(asset).set({analysis:'PROCESSING',updatedAt:sql`now()`})
      .where(tenantWhere(asset,tenantId,eq(asset.id,key.assetId),eq(asset.currentAttempt,key.id),
        eq(asset.analysis,'QUEUED'))).returning({id:asset.id});
    if(!changed)throw conflict();
  }
  return row;
}

type Publication=Pick<typeof asset.$inferSelect,'visualLight'|'textLight'|'light'|'ruleVersion'|'semanticTags'|
  'shotRole'|'transcript'|'embedding'|'modelVersion'|'aiSummary'|'ocrText'>;

export async function finishAssetAttempt(tx:TenantTx,tenantId:TenantId,key:Claim,
  result:{publication:Publication;consumptionId:string|null}|null,refundedLedgerId?:string,refundId?:string|null) {
  await checkpointAssetAttempt(tx,tenantId,key,result?'SETTLING':refundedLedgerId?'REFUNDING':'RELEASING',result?'DONE':'FAILED',
    {consumptionId:result?.consumptionId??refundedLedgerId??null,refundId:refundId??null,snapshot:null,steps:[]});
  const [row]=await tx.update(asset).set({...result?.publication,analysis:result?'READY':'FAILED',
    currentAttempt:null,mediaComplete:!!result,revision:sql`${asset.revision}+1`,updatedAt:sql`now()`})
    .where(tenantWhere(asset,tenantId,eq(asset.id,key.assetId),eq(asset.currentAttempt,key.id),
      eq(asset.analysis,'PROCESSING'))).returning({id:asset.id});
  if(!row)throw conflict();
}

/** 调用方已持有租户写锁，故两个并发名额不会被不同进程重复占用。 */
export async function assetWorkerCapacity(tx:TenantTx,tenantId:TenantId) {
  const rows=await tx.select({id:attempt.id}).from(attempt).where(tenantWhere(attempt,tenantId,
    isNull(attempt.endedAt),inArray(attempt.phase,['HOLDING','EXECUTING','PREPARED','SETTLING','RELEASING']))).limit(2);
  return rows.length<2;
}

export async function unresolvedAssetAttempt(tx:TenantTx,tenantId:TenantId,key:Claim) {
  if(!await current(tx,tenantId,key))return;
  const [row]=await tx.select({phase:attempt.phase,holdId:attempt.holdId,createdAt:attempt.createdAt}).from(attempt)
    .where(tenantWhere(attempt,tenantId,eq(attempt.id,key.id),eq(attempt.assetId,key.assetId),
      eq(attempt.epoch,key.epoch),isNull(attempt.endedAt))).for('update');
  return row;
}

/** 每次只有一个在途步骤。保留最近一条原始回执直到 PREPARED，按原请求查询时无需再次调用模型。 */
export async function saveAssetReceipt(tx:TenantTx,tenantId:TenantId,input:{
  holdId:string;actorId:string;claimId:string;modelKey:string;step:string;receipt:unknown;
}) {
  const {holdId,actorId,claimId,modelKey,step,receipt}=input;
  const [row]=await tx.update(attempt).set({breakdown:{claimId,receipt}})
    .where(tenantWhere(attempt,tenantId,eq(attempt.holdId,holdId),eq(attempt.actorId,actorId),
      eq(attempt.phase,'EXECUTING'),isNull(attempt.endedAt),
      sql`${attempt.steps} @> ${JSON.stringify([{claimId,modelKey,step,state:'SENT'}])}::jsonb`,
      sql`(${attempt.breakdown}->>'claimId' is distinct from ${claimId} or ${attempt.breakdown}=${JSON.stringify({claimId,receipt})}::jsonb)`))
    .returning({id:attempt.id});
  if(!row)throw conflict();
  return row.id;
}
