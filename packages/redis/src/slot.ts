import type { Redis } from 'ioredis';
import { AppError, RedisKeys, type TenantId, type Logger } from '@lingshu/shared';
import { acquireLease, type LeaseOptions, type LockHandle } from './lease.js';

export type SlotOptions = LeaseOptions & {tenantId:TenantId;limit:number} & (
  | {pool:'kb'; task:string}
  | {pool:'agent'; task?:never}
);

export function acquireSlot(redis:Redis,opts:SlotOptions,logger?:Logger):Promise<LockHandle|null>{
  if(!Number.isSafeInteger(opts.limit)||opts.limit<1)throw new RangeError('并发上限无效');
  if(opts.pool==='kb'&&!opts.task.trim())throw new RangeError('任务身份不能为空');
  const key=opts.pool==='kb'?RedisKeys.kbIngestConcurrency(opts.tenantId):RedisKeys.agentTenantConcurrency(opts.tenantId);
  return acquireLease(redis,{key,limit:opts.limit,task:opts.task},opts,logger);
}

export async function withSlot<T>(redis:Redis,opts:SlotOptions,fn:(handle:LockHandle)=>Promise<T>,logger?:Logger):Promise<T>{
  const lease=await acquireSlot(redis,opts,logger);
  if(!lease)throw AppError.conflict(opts.conflictMessage??'当前并发已满');
  try{
    lease.checkLocal();
    return await fn(lease);
  }finally{await lease.release();}
}
