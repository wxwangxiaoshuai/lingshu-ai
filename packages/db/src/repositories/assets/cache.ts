import {eq,inArray,like} from 'drizzle-orm';
import {IdFactory,type FileId,type TenantId} from '@lingshu/shared';
import {storageFileParseCaches as cache} from '../../schema/storage.js';
import type {TenantTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import type {UpsertFileParseCacheInput} from '../file-parse-cache.repo.js';

/** 每个阶段一次命中查询，多帧共享同一批读写，素材缓存不能作为普通附件的文本桥接结果。 */
export async function readAssetCache(tx:TenantTx,tenantId:TenantId,fileId:FileId,versions:string[]){
  if(!versions.length)return [];
  return tx.select({version:cache.bridgeStrategyVersion,text:cache.parsedText}).from(cache)
    .where(tenantWhere(cache,tenantId,eq(cache.fileId,fileId),like(cache.bridgeStrategyVersion,'asset:%'),
      inArray(cache.bridgeStrategyVersion,versions)));
}

export async function publishAssetCache(tx:TenantTx,tenantId:TenantId,entries:UpsertFileParseCacheInput[]){
  if(!entries.length)return;
  if(entries.some(e=>!e.bridgeStrategyVersion.startsWith('asset:')))throw new Error('非法素材解析版本');
  await tx.insert(cache).values(entries.map(entry=>({...entry,id:IdFactory.fileParseCache(),tenantId})))
    .onConflictDoNothing({target:[cache.tenantId,cache.fileId,cache.bridgeStrategyVersion]});
}
