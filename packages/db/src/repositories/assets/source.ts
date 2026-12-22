import {randomUUID} from 'node:crypto';
import {eq,ne,sql} from 'drizzle-orm';
import type {AssetId,AssetImport,WorkflowAsset,TenantId,UserId,FileId} from '@lingshu/shared';
import type {TenantTx} from '../../client.js';
import {tenantWhere} from '../../tenant-scope.js';
import {mediaAssets,filePins} from '../../schema/assets.js';
import {storageFiles} from '../../schema/storage.js';
import {modelAsyncJobs} from '../../schema/model-runtime.js';

export async function lockOwnedSource(tx:TenantTx,tenantId:TenantId,userId:UserId,input:AssetImport|WorkflowAsset) {
  const [file]=await tx.select().from(storageFiles).where(tenantWhere(storageFiles,tenantId,
    eq(storageFiles.id,input.fileId),eq(storageFiles.uploadedBy,userId),eq(storageFiles.status,'CONFIRMED'))).for('update');
  if(!file||file.sourceReleasedAt)return;
  if(input.source==='WORKFLOW_OUTPUT')return file.bizDomain!=='assets'&&file.bizScene!=='chat_attachment'?file:undefined;
  if(input.source==='CHAT_UPLOAD')return file.bizDomain==='agent'&&file.bizScene==='chat_attachment'?file:undefined;
  if(file.bizDomain!=='model_runtime'||!['generated_media','generated_audio'].includes(file.bizScene))return;
  // 只接受已结算成功的本人产物，上传者和场景不能替代产物归属证明。
  const [job]=await tx.select({id:modelAsyncJobs.id}).from(modelAsyncJobs).where(tenantWhere(modelAsyncJobs,tenantId,
    eq(modelAsyncJobs.userId,userId),eq(modelAsyncJobs.status,'SUCCEEDED'),
    sql`${modelAsyncJobs.outputFilesJson} @> ${JSON.stringify([{fileId:input.fileId}])}::jsonb`)).limit(1);
  return job?file:undefined;
}

export async function importedAsset(tx:TenantTx,tenantId:TenantId,input:AssetImport|WorkflowAsset) {
  const [asset]=await tx.select().from(mediaAssets).where(tenantWhere(mediaAssets,tenantId,
    eq(mediaAssets.source,input.source),eq(mediaAssets.originKey,input.fileId),ne(mediaAssets.status,'PURGED'))).for('update');
  return asset;
}

export async function pinAssetSource(tx:TenantTx,tenantId:TenantId,fileId:FileId,assetId:AssetId) {
  await tx.insert(filePins).values({tenantId,fileId,bizKey:assetId,id:randomUUID(),domain:'assets'});
}
