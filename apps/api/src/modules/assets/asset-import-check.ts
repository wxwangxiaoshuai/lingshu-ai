import {createFileQueryPort,createPgFileStore} from '@lingshu/core-domains/file';
import {createWorkflowAssetArchive,createAssetManagement,createAssetIngest} from '@lingshu/core-domains/assets';
import type {createStorageProviderRegistry} from '@lingshu/core-domains/infra/storage';
import {fileRepository,withTenantTransaction,type createDbPool} from '@lingshu/db';
import {IdFactory,type TenantContext} from '@lingshu/shared';
import {expect} from 'vitest';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';

export async function checkImport(name:string,admin:ReturnType<typeof createDbPool>,db:ReturnType<typeof createDbPool>,
  ctx:TenantContext,registry:ReturnType<typeof createStorageProviderRegistry>) {
  const fileId=IdFactory.file(),{tenantId}=ctx;
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const adapter=registry.getDefault();
  const stored=await adapter.putObjectStream({objectKey:fileId,contentType:'image/png',body:Readable.from([png])});
  await admin.pool.query(`insert into ${name}.storage_files
    (id,tenant_id,biz_domain,biz_scene,bucket_name,object_key,original_file_name,declared_mime_type,
    declared_size_bytes,actual_size_bytes,actual_mime_type,status,idempotency_key,uploaded_by,expires_at,origin_store_id,etag)
    values ($1,$2,'agent','chat_attachment','test',$1,'实拍.png','image/png',$3,$3,'image/png','CONFIRMED',$1,$4,now(),$5,$6)`,
    [fileId,tenantId,png.length,ctx.userId,ctx.storeId,stored.etag]);
  const files=createFileQueryPort({fileStore:createPgFileStore(db.db),storageRegistry:registry});
  const other={...ctx,storeId:IdFactory.store()};
  await expect(files.getSignedReadUrl(tenantId,fileId,300,ctx)).resolves.toHaveProperty('url');
  await expect(files.getSignedReadUrl(tenantId,fileId,300,other)).rejects.toMatchObject({httpStatus:404});
  await expect(files.getObjectBuffer(tenantId,fileId)).rejects.toMatchObject({httpStatus:404});
  await expect(files.getConfirmedFile(tenantId,fileId,{actor:{...ctx,userId:IdFactory.user()}})).rejects.toMatchObject({httpStatus:404});
  expect(await files.getConfirmedFilesBatch?.(tenantId,[fileId],other)).toEqual([]);
  await admin.pool.query("update "+name+".storage_files set biz_domain='model_runtime',biz_scene='generated_media' where tenant_id=$1 and id=$2",[tenantId,fileId]);
  await expect(files.getSignedReadUrl(tenantId,fileId,300,other)).rejects.toMatchObject({httpStatus:404});
  await expect(files.getSignedReadUrl(tenantId,fileId,300,ctx)).resolves.toHaveProperty('url');
  await admin.pool.query("update "+name+".storage_files set biz_domain='agent',biz_scene='chat_attachment' where tenant_id=$1 and id=$2",[tenantId,fileId]);
  const ingest=createAssetIngest(db.db,registry);
  const input={fileId,idempotencyKey:randomUUID(),source:'CHAT_UPLOAD' as const};
  await expect(ingest.import(ctx,{...input,source:'OPEN_MEDIA'})).rejects.toMatchObject({httpStatus:403});
  const first=await ingest.import(ctx,input);
  expect(await ingest.import(ctx,{...input,idempotencyKey:randomUUID()})).toEqual(first);
  const remove=()=>withTenantTransaction(db.db,tenantId,tx=>fileRepository.markDeleted(tx,tenantId,fileId,new Date()));
  expect(await remove()).toBeNull();
  await expect(files.getSignedReadUrl(tenantId,fileId,300,ctx)).rejects.toMatchObject({httpStatus:404});
  const manage=createAssetManagement(db.db);
  await manage.change(ctx,first.assetId,'trash',{revision:1,idempotencyKey:randomUUID()});
  await manage.change(ctx,first.assetId,'purge',{revision:2,idempotencyKey:randomUUID()});
  expect((await adapter.headObject(fileId)).exists).toBe(true);
  await expect(ingest.import(ctx,input)).rejects.toMatchObject({httpStatus:403});
  expect((await admin.pool.query(`select status from ${name}.storage_files where tenant_id=$1 and id=$2`,[tenantId,fileId])).rows[0].status).toBe('DELETED');
  await admin.pool.query(`update ${name}.storage_files set biz_domain='geo',biz_scene='syndicate_media',status='CONFIRMED',source_released_at=null,deleted_at=null
    where tenant_id=$1 and id=$2`,[tenantId,fileId]);
  const output={...input,idempotencyKey:randomUUID(),outputId:randomUUID(),parentIds:[],source:'WORKFLOW_OUTPUT' as const};
  const archive=createWorkflowAssetArchive(db.db,registry,async(tx,tenant,actor,ref)=>{
    const source=await fileRepository.findById(tx,tenant,ref.fileId);
    return source?.bizScene==='syndicate_media'&&source.uploadedBy===actor.userId&&ref.outputId===output.outputId;
  });
  await expect(archive.archiveWorkflowOutputAsset(tenantId,ctx,{...output,outputId:'invalid'})).rejects.toMatchObject({httpStatus:403});
  const archived=await archive.archiveWorkflowOutputAsset(tenantId,ctx,output);
  expect(await archive.archiveWorkflowOutputAsset(tenantId,ctx,output)).toEqual(archived);
  await manage.change(ctx,archived.assetId,'trash',{revision:1,idempotencyKey:randomUUID()});
  await manage.change(ctx,archived.assetId,'purge',{revision:2,idempotencyKey:randomUUID()});
  expect(await remove()).toMatchObject({status:'DELETED'});
  await adapter.deleteObject(fileId);
}
