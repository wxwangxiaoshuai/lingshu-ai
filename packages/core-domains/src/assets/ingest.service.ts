import {importAsset} from './import.service.js';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  AppError, AssetIdSchema, AssetTargetSchema, CosPaths, FileIdSchema, IdFactory,
  type AssetImport, type AssetPresign, type AssetConfirm, type AssetTarget, type TenantContext, type TenantId, type FileId,
} from '@lingshu/shared';
import {
  adoptCandidate, assetClock, assetEvent, beginCandidate, cancelUpload,
  fileRepository, insertAsset, lockUpload, withTenantTransaction, writeAssetEvent,
  type LingShuDb, type TenantTx, type StorageFileRow,
} from '@lingshu/db';
import type { StorageProviderRegistry, StorageProviderPort } from '../infra/storage/storage-provider.port.js';
import { checkAssetFile } from './domain/policy.js';
import { probeAsset } from './media-probe.js';
import { capacity, uploadRights } from './write-context.js';

function conflict() {
  return AppError.of({code:'IDEMPOTENCY_CONFLICT',httpStatus:409,message:'上传凭证失效或参数已变更'});
}

function objectKey(ctx:TenantContext,scene:string,id:FileId) {
  return CosPaths.tenantObject({tenantId:ctx.tenantId,bizDomain:'assets',bizScene:scene,fileId:id,ext:'bin'});
}

async function reserve(tx:TenantTx,ctx:TenantContext,input:AssetPresign,provider:StorageProviderPort) {
  const {tenantId,userId}=ctx;
  const {target,quota}=await uploadRights(tx,ctx,input.target);
  checkAssetFile(quota.planCode,input.mimeType,input.sizeBytes);
  const digest=createHash('sha256').update(JSON.stringify({...input,target})).digest('hex');
  const prior=await assetEvent(tx,tenantId,'presign',input.idempotencyKey);
  const now=await assetClock(tx);
  if(prior) {
    if(prior.actorId!==userId || prior.digest!==digest) throw conflict();
    const row=await lockUpload(tx,tenantId,FileIdSchema.parse(prior.result));
    if(!row || row.status!=='PENDING' || row.expiresAt<=now) throw conflict();
    return {file:row,created:false};
  }
  await capacity(tx,ctx,quota.freeStorageGb,input.sizeBytes);
  if(await fileRepository.countActivePendingByTenant(tx,tenantId,now)>=50) {
    throw AppError.of({code:'FILE_PENDING_LIMIT_EXCEEDED',httpStatus:429,message:'上传任务过多，请稍后再试'});
  }
  const id=IdFactory.file();
  await writeAssetEvent(tx,tenantId,{operation:'presign',idempotencyKey:input.idempotencyKey,
    actorId:userId,digest,result:id,lineage:target});
  const file=await fileRepository.createPending(tx,{id,tenantId,bizDomain:'assets',bizScene:'upload',
    providerCode:provider.getProviderCode(),bucketName:provider.getBucketName(),objectKey:objectKey(ctx,'temp',id),
    originalFileName:input.fileName,declaredMimeType:input.mimeType,declaredSizeBytes:input.sizeBytes,
    accessLevel:'PRIVATE',idempotencyKey:'assets:'+input.idempotencyKey,uploadedBy:userId,
    expiresAt:new Date(+now+900000)});
  return {file,created:true};
}

async function loadUpload(tx:TenantTx,ctx:TenantContext,input:AssetConfirm) {
  const event=await assetEvent(tx,ctx.tenantId,'presign',input.idempotencyKey);
  if(!event || event.actorId!==ctx.userId || event.result!==input.fileId) throw conflict();
  const rights=await uploadRights(tx,ctx,AssetTargetSchema.parse(event.lineage));
  const file=await lockUpload(tx,ctx.tenantId,input.fileId);
  if(!file || file.uploadedBy!==ctx.userId) throw conflict();
  if(file.status==='CONFIRMED') {
    const saved=await assetEvent(tx,ctx.tenantId,'confirm',input.idempotencyKey);
    const id=AssetIdSchema.parse(saved?.result);
    return {...rights,file,existing:id};
  }
  if(file.status!=='PENDING' || file.expiresAt<=await assetClock(tx)) throw conflict();
  return {...rights,file,existing:null};
}

async function readSource(provider:StorageProviderPort,file:StorageFileRow) {
  const meta=await provider.headObject(file.objectKey);
  if(!meta.exists || !meta.contentLength || meta.contentLength>file.declaredSizeBytes ||
    !meta.etag || meta.contentType?.split(';')[0]!==file.declaredMimeType) {
    throw AppError.of({code:'FILE_UPLOAD_VERIFY_FAILED',httpStatus:422,message:'上传文件与声明不一致'});
  }
  const data=await provider.getObjectBuffer(file.objectKey);
  const after=await provider.headObject(file.objectKey);
  if(data.length!==meta.contentLength || after.etag!==meta.etag) throw conflict();
  return {data,version:meta.etag};
}

type Probe = Awaited<ReturnType<typeof probeAsset>>;
interface Finalized {
  candidateId:string; size:number; mime:string; etag:string; probe:Probe;
  cover:{id:FileId;key:string;size:number;etag:string}|null;
}

export interface AssetConfirmOptions {
  readonly source?: 'WEB_UPLOAD' | 'DESKTOP_SYNC';
  readonly initialTags?: readonly string[];
}

export interface BatchReserveItem {
  readonly clientItemId: string;
  readonly presignIdempotencyKey: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface ReservedBatchFile {
  readonly clientItemId: string;
  readonly presignIdempotencyKey: string;
  readonly file: StorageFileRow;
  readonly created: boolean;
}

export interface SignedBatchDecision {
  readonly clientItemId: string;
  readonly ok: boolean;
  readonly ticket?: {
    readonly fileId: FileId;
    readonly presignIdempotencyKey: string;
    readonly uploadUrl: string;
    readonly headers: Record<string, string>;
    readonly expiresAt: string;
  };
  readonly reasonZh?: string;
}

async function commit(
  tx: TenantTx,
  ctx: TenantContext,
  input: AssetConfirm,
  result: Finalized,
  options?: AssetConfirmOptions,
) {
  const {file,target,quota,existing}=await loadUpload(tx,ctx,input);
  if(existing) return existing;
  const {probe,cover,size,mime}=result;
  const {tenantId,userId}=ctx;
  checkAssetFile(quota.planCode,mime,size,{durationMs:probe.durationMs,declaredBytes:file.declaredSizeBytes,decoded:true});
  await capacity(tx,ctx,quota.freeStorageGb,size-file.declaredSizeBytes);
  await adoptCandidate(tx,tenantId,input.fileId,result);
  if(cover) {
    await fileRepository.createPending(tx,{id:cover.id,tenantId,bizDomain:'assets',bizScene:'cover',
      providerCode:file.providerCode,bucketName:file.bucketName,objectKey:cover.key,
      originalFileName:'封面.jpg',declaredMimeType:'image/jpeg',declaredSizeBytes:cover.size,
      accessLevel:'PRIVATE',idempotencyKey:'cover:'+input.fileId,uploadedBy:userId,expiresAt:file.expiresAt});
    await fileRepository.markConfirmed(tx,tenantId,cover.id,{actualMimeType:'image/jpeg',
      actualSizeBytes:cover.size,etag:cover.etag,confirmedAt:new Date()});
  }
  const id=IdFactory.asset();
  const {cover:_,...metadata}=probe;
  const source = options?.source ?? 'WEB_UPLOAD';
  const initialTags = [...new Set((options?.initialTags ?? []).map((t) => t.trim()).filter((t) => t.length > 0 && t.length <= 30))];
  await insertAsset(tx,tenantId,{id,fileId:input.fileId,source,originKey:source==='DESKTOP_SYNC'?`desktop_sync:${input.idempotencyKey}`:null,uploadedBy:userId,...target,
    ...metadata,status:'ACTIVE',sizeBytes:size,mimeType:mime,coverFileId:cover?.id??null,title:file.originalFileName,
    description:'',tags:initialTags,semanticTags:[],shotRole:'GENERAL',analysis:'STORED_ONLY',mediaComplete:false,
    visualLight:'UNCHECKED',textLight:'UNCHECKED',light:'UNCHECKED',usageCount:0,leads:0,impressions:0,revision:1});
  await writeAssetEvent(tx,tenantId,{operation:'confirm',idempotencyKey:input.idempotencyKey,
    actorId:userId,digest:probe.fingerprint,result:id});
  return id;
}

async function confirm(
  db: LingShuDb,
  registry: StorageProviderRegistry,
  ctx: TenantContext,
  input: AssetConfirm,
  options?: AssetConfirmOptions,
) {
  const transact=<T>(fn:(tx:TenantTx)=>Promise<T>)=>withTenantTransaction(db,ctx.tenantId,fn);
  const {file,existing,quota}=await transact(tx=>loadUpload(tx,ctx,input));
  if(existing) return existing;
  const provider=registry.get(file.providerCode);
  const mime=file.declaredMimeType;
  const key=objectKey(ctx,'original',IdFactory.file());
  const coverId=IdFactory.file(), coverKey=objectKey(ctx,'cover',coverId);
  const put=(objectKey:string,contentType:string,body:Buffer)=>provider.putObjectStream({
    objectKey,contentType,contentLength:body.length,body:Readable.from([body])});
  try {
    const {data,version}=await readSource(provider,file);
    const probe=await probeAsset(data,mime,quota.planCode,file.declaredSizeBytes);
    const candidate=await transact(async tx=>{
      const current=await loadUpload(tx,ctx,input);
      if(current.existing) return current.existing;
      return beginCandidate(tx,ctx.tenantId,input.fileId,{objectKey:key,tempKey:file.objectKey,sourceVersion:version,
        coverKey:probe.cover?coverKey:null});
    });
    if(typeof candidate==='string') return candidate;
    // 终键只接收经过探测的同一份字节，旧直传凭证不能改写已确认版本。
    const output=await put(key,mime,data);
    const image=probe.cover && await put(coverKey,'image/jpeg',probe.cover);
    if(output.contentLength!==data.length) throw conflict();
    const id=await transact(tx=>commit(tx,ctx,input,{candidateId:candidate.id,size:data.length,mime,
      etag:output.etag,probe,cover:image?{id:coverId,key:coverKey,size:image.contentLength,etag:image.etag}:null},options));
    // 已提交的素材不因临时对象清理失败而对外报错，清扫任务在签名到期后再次核验。
    await provider.deleteObject(file.objectKey).catch(()=>undefined);
    return id;
  } catch(error) {
    if(error instanceof AppError && (error.httpStatus===422||error.code==='ASSET_QUOTA_EXCEEDED')) {
      await transact(tx=>cancelUpload(tx,ctx.tenantId,input.fileId));
    }
    throw error;
  }
}

export function createAssetIngest(db:LingShuDb,registry:StorageProviderRegistry) {
  return {
    import:(ctx:TenantContext,input:AssetImport)=>importAsset(db,registry,ctx,input),
    async presign(ctx:TenantContext,input:AssetPresign) {
      const provider=registry.getDefault();
      const {file,created}=await withTenantTransaction(db,ctx.tenantId,tx=>reserve(tx,ctx,input,provider));
      const fileId=FileIdSchema.parse(file.id);
      try {
        const signed=await provider.presignUpload({objectKey:file.objectKey,contentType:file.declaredMimeType,
          contentLength:file.declaredSizeBytes,exclusive:true,
          expiresInSeconds:Math.max(1,Math.floor((+file.expiresAt-Date.now())/1000))});
        return {fileId,uploadUrl:signed.uploadUrl,headers:signed.headers,expiresAt:file.expiresAt.toISOString()};
      } catch(error) {
        // 仅首次新建预占签名失败时撤销，避免幂等重放遇瞬时故障误伤正在直传中的 PENDING 文件。
        if(created)await withTenantTransaction(db,ctx.tenantId,tx=>cancelUpload(tx,ctx.tenantId,fileId));
        throw error;
      }
    },
    confirm:(ctx:TenantContext,input:AssetConfirm,options?:AssetConfirmOptions)=>confirm(db,registry,ctx,input,options),
    /** 922 短事务批量预占（调用方已持有 lockAssetWriter 与硬配额核验，事务内零网络 I/O） */
    async reserveBatchInTx(
      tx: TenantTx,
      ctx: TenantContext,
      target: AssetTarget,
      items: readonly BatchReserveItem[],
    ): Promise<ReservedBatchFile[]> {
      if (items.length === 0) return [];
      const provider = registry.getDefault();
      const now = await assetClock(tx);
      const out: ReservedBatchFile[] = [];
      for (const item of items) {
        const digest = createHash('sha256')
          .update(JSON.stringify({ fileName: item.fileName, mimeType: item.mimeType, sizeBytes: item.sizeBytes, target }))
          .digest('hex');
        const prior = await assetEvent(tx, ctx.tenantId, 'presign', item.presignIdempotencyKey);
        if (prior) {
          if (prior.actorId !== ctx.userId || prior.digest !== digest) throw conflict();
          const row = await lockUpload(tx, ctx.tenantId, FileIdSchema.parse(prior.result));
          if (!row || row.status !== 'PENDING' || row.expiresAt <= now) throw conflict();
          out.push({ clientItemId: item.clientItemId, presignIdempotencyKey: item.presignIdempotencyKey, file: row, created: false });
          continue;
        }
        const id = IdFactory.file();
        await writeAssetEvent(tx, ctx.tenantId, {
          operation: 'presign',
          idempotencyKey: item.presignIdempotencyKey,
          actorId: ctx.userId,
          digest,
          result: id,
          lineage: target,
        });
        const file = await fileRepository.createPending(tx, {
          id,
          tenantId: ctx.tenantId,
          bizDomain: 'assets',
          bizScene: 'upload',
          providerCode: provider.getProviderCode(),
          bucketName: provider.getBucketName(),
          objectKey: objectKey(ctx, 'temp', id),
          originalFileName: item.fileName,
          declaredMimeType: item.mimeType,
          declaredSizeBytes: item.sizeBytes,
          accessLevel: 'PRIVATE',
          idempotencyKey: 'assets:' + item.presignIdempotencyKey,
          uploadedBy: ctx.userId,
          expiresAt: new Date(+now + 900000),
        });
        out.push({ clientItemId: item.clientItemId, presignIdempotencyKey: item.presignIdempotencyKey, file, created: true });
      }
      return out;
    },
    /** 922 事务外并发签发 COS 直传 URL；单条失败仅对新建预占独立事务 cancelUpload 回收 */
    async signReservedBatch(
      tenantId: TenantId,
      reserved: readonly ReservedBatchFile[],
    ): Promise<SignedBatchDecision[]> {
      if (reserved.length === 0) return [];
      const provider = registry.getDefault();
      return Promise.all(
        reserved.map(async (entry): Promise<SignedBatchDecision> => {
          const fileId = FileIdSchema.parse(entry.file.id);
          try {
            const signed = await provider.presignUpload({
              objectKey: entry.file.objectKey,
              contentType: entry.file.declaredMimeType,
              contentLength: entry.file.declaredSizeBytes,
              exclusive: true,
              expiresInSeconds: Math.max(1, Math.floor((+entry.file.expiresAt - Date.now()) / 1000)),
            });
            return {
              clientItemId: entry.clientItemId,
              ok: true,
              ticket: {
                fileId,
                presignIdempotencyKey: entry.presignIdempotencyKey,
                uploadUrl: signed.uploadUrl,
                headers: signed.headers,
                expiresAt: entry.file.expiresAt.toISOString(),
              },
            };
          } catch {
            if (entry.created) {
              await withTenantTransaction(db, tenantId, (tx) => cancelUpload(tx, tenantId, fileId)).catch(() => undefined);
            }
            return {
              clientItemId: entry.clientItemId,
              ok: false,
              reasonZh: '生成直传凭证失败，稍后将自动重试',
            };
          }
        }),
      );
    },
  };
}
