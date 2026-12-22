import {AppError,AssetIdSchema,IdFactory,WorkflowAssetSchema,type WorkflowAsset,type TenantId,type AssetImport,type TenantContext} from '@lingshu/shared';
import {assetEvent,lockAssets,importedAsset,insertAsset,lockOwnedSource,pinAssetSource,withTenantTransaction,
  type TenantTx,type LingShuDb} from '@lingshu/db';
import type {StorageProviderRegistry} from '../infra/storage/storage-provider.port.js';
import {canAccessAsset,checkAssetFile} from './domain/policy.js';
import {capacity,uploadRights} from './write-context.js';
import {execute} from './manage.js';
import {probeAsset} from './media-probe.js';

type VerifyOutput=(tx:TenantTx,tenantId:TenantId,ctx:TenantContext,source:WorkflowAsset)=>Promise<boolean>;
type Source=AssetImport|WorkflowAsset;

async function authorize(tx:TenantTx,ctx:TenantContext,input:Source,verify?:VerifyOutput) {
  const {tenantId,userId}=ctx;
  const storeId=input.storeId??ctx.storeId;
  const rights=await uploadRights(tx,ctx,storeId?{scope:'STORE_ONLY',storeId}:undefined);
  if(input.source==='WORKFLOW_OUTPUT') {
    if(!verify||!await verify(tx,tenantId,ctx,input))throw AppError.forbidden('工作流产物尚未就绪或不可用');
    const parents=await lockAssets(tx,tenantId,input.parentIds);
    if(parents.length!==new Set(input.parentIds).size||parents.some(row=>!canAccessAsset(ctx,row,'read')||
      row.status!=='ACTIVE'||(row.storeId!==null&&row.storeId!==rights.target.storeId)))throw AppError.forbidden();
  }
  const existing=await importedAsset(tx,tenantId,input);
  if(existing&&!canAccessAsset(ctx,existing,'read'))throw AppError.forbidden();
  const file=await lockOwnedSource(tx,tenantId,userId,input);
  if(!file?.actualMimeType||!file.actualSizeBytes)throw AppError.forbidden('原始文件不可用');
  if(input.source!=='WORKFLOW_OUTPUT'&&(file.originStoreId!==(ctx.storeId??null)||
    (file.originStoreId&&file.originStoreId!==rights.target.storeId)))throw AppError.forbidden();
  const {actualMimeType:mime,actualSizeBytes:size}=file;
  if(!existing) {
    if(await assetEvent(tx,tenantId,'import',input.idempotencyKey))throw AppError.conflict('原素材已清除','IDEMPOTENCY_CONFLICT');
    checkAssetFile(rights.quota.planCode,mime,size);
    await capacity(tx,ctx,rights.quota.freeStorageGb,size);
  }
  return {...rights,existing,file,mime,size};
}

/** 不持锁读取媒体。提交时重新验证所有权、版本与配额，原文件由来源业务和素材库共同保留。 */
export async function importAsset(db:LingShuDb,registry:StorageProviderRegistry,ctx:TenantContext,input:Source,verify?:VerifyOutput) {
  const {tenantId,userId}=ctx;
  const initial=await withTenantTransaction(db,tenantId,tx=>authorize(tx,ctx,input,verify));
  const {file,mime,size,quota}=initial;
  const provider=registry.get(file.providerCode);
  if(!initial.existing&&input.source==='CHAT_UPLOAD'){
    const head=await provider.headObject(file.objectKey);
    if(!head.exists||head.contentLength!==size||!file.etag||head.etag!==file.etag)throw AppError.forbidden('原件已变化');
  }
  const data=initial.existing?null:await provider.getObjectBuffer(file.objectKey);
  if(data&&data.length!==size)throw AppError.forbidden('原件已变化');
  const probe=data?await probeAsset(data,mime,quota.planCode,size):null;
  return withTenantTransaction(db,tenantId,async tx=>{
    const current=await authorize(tx,ctx,input,verify);
    const result=await execute(tx,ctx,'import',input.idempotencyKey,input,async()=>{
      if(current.existing)return current.existing.id;
      if(!probe||file.objectKey!==current.file.objectKey||file.etag!==current.file.etag||
        current.mime!==mime||current.size!==size)throw AppError.forbidden('原件已变化');
      checkAssetFile(current.quota.planCode,mime,size,{decoded:true,declaredBytes:size,durationMs:probe.durationMs});
      const {cover:_,...metadata}=probe;
      const id=IdFactory.asset();
      await insertAsset(tx,tenantId,{...metadata,...current.target,id,fileId:input.fileId,uploadedBy:userId,
        source:input.source,originKey:input.fileId,status:'ACTIVE',sizeBytes:size,mimeType:mime,title:file.originalFileName,
        description:'',tags:[],semanticTags:[],shotRole:'GENERAL',analysis:'STORED_ONLY',mediaComplete:false,
        visualLight:'UNCHECKED',textLight:'UNCHECKED',light:'UNCHECKED',usageCount:0,leads:0,impressions:0,revision:1});
      await pinAssetSource(tx,tenantId,input.fileId,id);
      return id;
    },input.source==='WORKFLOW_OUTPUT'?{outputId:input.outputId,parentIds:input.parentIds}:{source:input.source,fileId:input.fileId});
    if(current.existing&&current.existing.id!==result)throw AppError.forbidden('原素材已清除');
    return {assetId:AssetIdSchema.parse(result)};
  });
}

export function createWorkflowAssetArchive(db:LingShuDb,registry:StorageProviderRegistry,verify:VerifyOutput) {
  return {
    archiveWorkflowOutputAsset(tenantId:TenantId,ctx:TenantContext,input:WorkflowAsset) {
      if(tenantId!==ctx.tenantId)throw AppError.forbidden();
      return importAsset(db,registry,ctx,WorkflowAssetSchema.parse(input),verify);
    },
  };
}
