import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Redis } from 'ioredis';
import { AppError, LeaseError, type Logger, type TraceId } from '@lingshu/shared';
import { elapsedClock, leaseDriver, type Resource } from './lease-driver.js';

export interface LeaseGuard {
  readonly signal: AbortSignal;
  checkLocal(): 'active'|'paused';
  checkpoint(mode:'local'|'remote'):Promise<void>;
}
export interface LeaseOptions {
  ttlMs?:number;
  autoRenew?:boolean;
  // 冻结遍历没有持久化断点，可持续续租；每次续期仍有独立 TTL 和身份校验。
  maxDurationMs?:number | 'until-release';
  signal?:AbortSignal;
  traceId?:TraceId;
  waitTimeoutMs?:number;
  retryIntervalMs?:number;
  conflictMessage?:string;
}
export interface LockHandle extends LeaseGuard {
  readonly key:string;
  readonly token:string;
  extend(ttlMs?:number):Promise<boolean>;
  release():Promise<boolean>;
}
function duration(value:number){
  if(!Number.isSafeInteger(value)||value<0||value>2147483647) throw new RangeError('租约时间越界');
  return value;
}

export async function acquireLease(redis:Redis,resource:Resource,opts:LeaseOptions,logger?:Logger):Promise<LockHandle|null>{
  const elapsed=elapsedClock();
  const wait=duration(opts.waitTimeoutMs??0);
  const max=opts.maxDurationMs==='until-release'
    ? Infinity
    : duration(opts.maxDurationMs??Math.max(120000+wait,opts.ttlMs??30000));
  const interval=Math.max(20,duration(opts.retryIntervalMs??80));
  do {
    if(opts.signal?.aborted) throw new LeaseError('LEASE_CLOSED');
    const lease=new ManagedLease(redis,resource,opts,elapsed,max,logger);
    if(await lease.take()) return lease;
    if(elapsed()>=Math.min(wait,max)) break;
    await delay(Math.max(1,Math.min(wait-elapsed(),interval+Math.random()*40)),undefined,{signal:opts.signal});
  }while(elapsed()<Math.min(wait,max));
  return null;
}

class ManagedLease implements LockHandle {
  readonly token=randomUUID();
  readonly key:string;
  private readonly controller=new AbortController();
  readonly signal=this.controller.signal;
  private readonly driver;
  private readonly correlationId=randomUUID();
  private revision:string=randomUUID();
  private deadline:number;
  private ttl:number;
  private timer?:NodeJS.Timeout;
  private expiry?:NodeJS.Timeout;
  private pendingEnd=Infinity;
  private pending?:Promise<boolean>;
  private extending?:number;
  private released=false;
  constructor(redis:Redis,private resource:Resource,private opts:LeaseOptions,
    private elapsed:()=>number,private max:number,private logger?:Logger){
    this.key=resource.key;
    this.driver=leaseDriver(redis,resource,this.token,elapsed);
    this.deadline=max;
    this.ttl=Math.max(200,duration(opts.ttlMs??30000));
  }
  private observe(phase:string){
    this.logger?.info({phase,traceId:this.opts.traceId,correlationId:this.correlationId,
      resource:this.resource.limit?'slot':'lock',elapsedMs:this.elapsed()},'租约状态');
  }
  private cancel=()=>this.stop('LEASE_CLOSED');
  private stop(code:ConstructorParameters<typeof LeaseError>[0]){
    if(this.signal.aborted)return;
    clearTimeout(this.timer);
    clearTimeout(this.expiry);
    this.opts.signal?.removeEventListener('abort',this.cancel);
    this.driver.close();
    this.controller.abort(new LeaseError(code));
    this.observe(code);
  }
  private assertActive(){
    if(this.opts.signal?.aborted)this.cancel();
    if(this.elapsed()>=this.pendingEnd)this.stop('LEASE_UNAVAILABLE');
    if(this.elapsed()>=this.deadline)this.stop('LEASE_LOST');
    this.signal.throwIfAborted();
  }
  checkLocal(){
    this.assertActive();
    return this.pending?'paused' as const:'active' as const;
  }
  private accept(start:number,remaining:number,renew:boolean){
    this.assertActive();
    const safe=start+remaining-Math.max(20,Math.ceil(remaining*.02));
    this.deadline=Math.min(renew?this.max:this.deadline,safe);
    this.assertActive();
    clearTimeout(this.expiry);
    this.expiry=setTimeout(()=>this.stop('LEASE_LOST'),this.deadline-this.elapsed());
    if(!renew||!this.opts.autoRenew)return;
    clearTimeout(this.timer);
    this.timer=setTimeout(()=>{
      void this.extend(this.ttl).catch(()=>this.stop('LEASE_UNAVAILABLE'));
    },Math.max(1,start+remaining/3-this.elapsed()));
  }
  async take(){
    try{
      await this.driver.sample(this.max);
      this.assertActive();
      const s=this.elapsed();
      const result=await this.driver.issue('take','',this.revision,Math.min(this.max,s+this.ttl),this.max);
      checkAdmission(result);
      if(!result){this.driver.close();this.observe('conflict');return false;}
      this.accept(s,result,true);
      this.opts.signal?.addEventListener('abort',this.cancel,{once:true});
      this.observe('acquired');
      return true;
    }catch(error){
      await this.release();
      throw error;
    }
  }
  // 重投沿用原修订和绝对到期，脚本读回相同新修订时只返回剩余时间。
  private async verify(ttl?:number){
    const next=ttl?randomUUID():this.revision;
    const start=this.elapsed(), end=Math.min(this.deadline,start+5000);
    const target=Math.min(this.max,start+(ttl??0));
    let backoff=50;
    while(this.elapsed()<end){
      this.assertActive();
      const sent=this.elapsed();
      try{
        const left=await this.driver.issue(ttl?'renew':'check',this.revision,next,target,end);
        this.assertActive();
        if(this.elapsed()>=end||left<0)break;
        if(!left){this.stop('LEASE_LOST');return false;}
        // 延迟成功回包可能在所有权转移后才到达，必须再核一次当前身份。
        const confirmedAt=this.elapsed();
        const confirmed=await this.driver.issue('check',ttl?next:this.revision,ttl?next:this.revision,target,end);
        this.assertActive();
        if(this.elapsed()>=end||confirmed<0)break;
        if(!confirmed){this.stop('LEASE_LOST');return false;}
        this.accept(confirmedAt,confirmed,!!ttl);
        this.revision=next;
        if(ttl)this.ttl=ttl;
        if(backoff>50)this.observe('recovered');
        return true;
      }catch{
        this.assertActive();
        this.observe('uncertain');
        await delay(Math.min(end-this.elapsed(),Math.random()*backoff),undefined,{signal:this.signal}).catch(()=>{});
        backoff=Math.min(500,backoff*2);
      }
    }
    this.stop('LEASE_UNAVAILABLE');
    throw this.signal.reason;
  }
  private async request(ttl?:number):Promise<boolean>{
    while(this.pending){
      if(ttl&&ttl===this.extending)return this.pending;
      await this.pending;
    }
    this.assertActive();
    this.extending=ttl;
    this.pendingEnd=Math.min(this.deadline,this.elapsed()+5000);
    const alarm=setTimeout(()=>this.stop('LEASE_UNAVAILABLE'),5000);
    this.pending=this.verify(ttl);
    void this.pending.catch(()=>{});
    try{return await this.pending;}
    finally{clearTimeout(alarm);this.pendingEnd=Infinity;this.pending=undefined;this.extending=undefined;}
  }
  async checkpoint(mode:'local'|'remote'){
    if(mode==='remote')await this.request();
    while(this.checkLocal()==='paused')await this.pending;
  }
  async extend(ttl=this.ttl){
    try{return await this.request(Math.max(200,duration(ttl)));}
    catch(error){
      if(error instanceof LeaseError&&error.code!=='LEASE_UNAVAILABLE')return false;
      throw error;
    }
  }
  async release(){
    if(this.released)return false;
    this.released=true;
    this.cancel();
    await this.pending?.catch(()=>{});
    try{return await this.driver.issue('release','','',0,this.elapsed()+1000)===1;}
    catch{this.observe('release_failed');return false;}
    finally{this.driver.close();}
  }
}

export function checkAdmission(result:number) {
  if(result===-2||result===-3)throw AppError.of({code:'MODEL_RATE_LIMITED',httpStatus:429,
    message:result===-2?'每分钟模型请求次数已达上限':'每分钟模型吞吐量已达上限',retryable:true});
  if(result<0)throw new LeaseError('LEASE_UNAVAILABLE');
}
