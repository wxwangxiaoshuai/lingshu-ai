import type { Redis } from 'ioredis';
import { RedisKeys, LeaseError } from '@lingshu/shared';
import { leaseScript } from './lease-script.js';

export function elapsedClock() {
  const start = performance.now(), wall = Date.now();
  return () => Date.now() < wall ? Infinity : Math.ceil(Math.max(performance.now()-start, Date.now()-wall));
}

export type Operation = 'take'|'check'|'renew'|'release';
export interface ModelWindow {
  rpmKey: string; tpmKey: string; rpm: number; tpm: number; tokens: number; durable?: boolean;
}
export interface Resource { window?: ModelWindow; key:string; limit?:number; task?:string }

export function leaseDriver(redis:Redis, resource:Resource, id:string, elapsed:()=>number) {
  const {key,limit=0,task}=resource;
  const window=resource.window;
  const keys=[key,RedisKeys.leaseRevision(key,id),RedisKeys.leaseOwners(key)];
  if(window)keys.push(window.rpmKey,window.tpmKey);
  let connection:Redis|undefined;
  let serverBase=0;
  function close(){
    connection?.disconnect();
    connection=undefined;
  }
  async function bounded<T>(end:number, run:(client:Redis)=>Promise<T>) {
    const budget=Math.min(1000,end-elapsed());
    if(!(budget>0)) throw new LeaseError('LEASE_UNAVAILABLE');
    const client=connection??=redis.duplicate({lazyConnect:true,enableOfflineQueue:false,
      autoResendUnfulfilledCommands:false,retryStrategy:()=>null,maxRetriesPerRequest:0});
    let timer:NodeJS.Timeout|undefined;
    try {
      const timeout=new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new LeaseError('LEASE_UNAVAILABLE')),budget);
      });
      if(client.status!=='ready') await Promise.race([client.connect(),timeout]);
      if(elapsed()>=end) throw new LeaseError('LEASE_UNAVAILABLE');
      return await Promise.race([run(client),timeout]);
    }catch{
      close();
      throw new LeaseError('LEASE_UNAVAILABLE');
    }finally{ clearTimeout(timer); }
  }
  async function sample(end:number){
    const [sec,micro]=await bounded(end,c=>c.time());
    // 以响应时刻投影，网络往返只会缩短可写窗口。
    serverBase=Number(sec)*1000+Math.floor(Number(micro)/1000)-elapsed();
  }
  async function issue(op:Operation,old:string,next:string,target:number,end:number){
    const deadline=serverBase+Math.min(end,elapsed()+1000);
    return Number(await bounded(end,c=>c.eval(leaseScript,keys.length,...keys,op,id,old,next,
      serverBase+target,deadline,limit,task?'task:'+task:'',
      window?.rpm??0,window?.tpm??0,window?.tokens??0,window?.durable?1:0)));
  }
  return {sample,issue,close};
}
