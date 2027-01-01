import type { StorageProviderRegistry } from '@lingshu/core-domains/infra/storage';
import { sendAssetPreview } from './preview.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssetUnderstandRequestSchema,AssetQuoteRequestSchema, AssetImportSchema, AssetBatchSchema, AssetBatchEditSchema, AssetEmptyTrashSchema, AssetActionSchema, AssetCommandSchema, AssetAnchorsSchema, AssetPatchSchema, BrandAnchorSlotSchema, StoreIdSchema, AppError, ApiResult, AssetPresignSchema, AssetConfirmSchema, AssetIdSchema, AssetListSchema } from '@lingshu/shared';
import { assetModelUnavailable, type createAssetSubmission,type createAssetQuote } from '@lingshu/core-domains/assets';
import type { createAssetManagement, createAssetService, createAssetIngest } from '@lingshu/core-domains/assets';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export function registerMerchantAssetRoutes(
  app: FastifyInstance, guards: AuthGuards, service: ReturnType<typeof createAssetService>,
  manage: ReturnType<typeof createAssetManagement>, registry: StorageProviderRegistry, ingest: ReturnType<typeof createAssetIngest>,
  quote: ReturnType<typeof createAssetQuote>,submit:ReturnType<typeof createAssetSubmission>,
) {
  const write = {preHandler:[guards.requireMerchantAuth({isWriteAction:true})]};
  app.post('/assets/quote',{preHandler:[guards.requireMerchantAuth({isWriteAction:false})]},async req=>
    ApiResult.ok(await quote(req.tenantContext!,AssetQuoteRequestSchema.parse(req.body)),req.traceId));
  app.post('/assets/batch/understand',write,async req=>
    ApiResult.ok(await submit(req.tenantContext!,AssetUnderstandRequestSchema.parse(req.body)),req.traceId));
  for(const action of ['references','trash']) {
    app.post('/assets/batch/'+action,write,async req=>ApiResult.ok(
      await manage.batch(req.tenantContext!,AssetBatchSchema.parse(req.body),action==='references'),req.traceId));
  }
  app.post('/assets/batch/restore',write,async req=>ApiResult.ok(
    await manage.batchRestore(req.tenantContext!,AssetBatchSchema.parse(req.body)),req.traceId));
  app.post('/assets/batch/purge',write,async req=>ApiResult.ok(
    await manage.batchPurge(req.tenantContext!,AssetBatchSchema.parse(req.body)),req.traceId));
  app.post('/assets/batch/edit',write,async req=>ApiResult.ok(
    await manage.batchEdit(req.tenantContext!,AssetBatchEditSchema.parse(req.body)),req.traceId));
  app.post('/assets/trash/empty',write,async req=>ApiResult.ok(
    await manage.emptyTrash(req.tenantContext!,AssetEmptyTrashSchema.parse(req.body)),req.traceId));
  app.post('/assets/import',write,async req=>ApiResult.ok(
    await ingest.import(req.tenantContext!,AssetImportSchema.parse(req.body)),req.traceId));
  app.post('/assets/presign',write,async req=>{
    const input=AssetPresignSchema.parse(req.body);
    if(input.understand)throw assetModelUnavailable();
    if(input.anchorSlot) throw AppError.validation({upload:['当前仅支持存储原件']});
    return ApiResult.ok(await ingest.presign(req.tenantContext!,input),req.traceId);
  });
  app.post('/assets/confirm',write,async req=>{
    const assetId=await ingest.confirm(req.tenantContext!,AssetConfirmSchema.parse(req.body));
    return ApiResult.ok({assetId},req.traceId);
  });
  const options = { preHandler: [guards.requireMerchantAuth()] };
  const assetParams=z.object({id:AssetIdSchema});
  app.get('/assets/anchors',options,async req=>{
    const {storeId}=z.object({storeId:StoreIdSchema.optional()}).strict().parse(req.query);
    return ApiResult.ok(await manage.anchors(req.tenantContext!,storeId),req.traceId);
  });
  app.put('/assets/anchors/:slot',write,async req=>{
    const {slot}=z.object({slot:BrandAnchorSlotSchema}).parse(req.params);
    return ApiResult.ok(await manage.save(req.tenantContext!,slot,AssetAnchorsSchema.parse(req.body)),req.traceId);
  });
  app.get('/assets/:id/references',options,async req=>
    ApiResult.ok(await manage.references(req.tenantContext!,assetParams.parse(req.params).id),req.traceId));
  app.patch('/assets/:id',write,async req=>{
    const {id}=assetParams.parse(req.params);
    return ApiResult.ok(await manage.edit(req.tenantContext!,id,AssetPatchSchema.parse(req.body)),req.traceId);
  });
  for(const action of AssetActionSchema.options) {
    app.post('/assets/:id/'+action,write,async req=>{
      const {id}=assetParams.parse(req.params);
      return ApiResult.ok(await manage.change(req.tenantContext!,id,action,AssetCommandSchema.parse(req.body)),req.traceId);
    });
  }
  app.get('/assets', options, async req => {
    const result = await service.list(req.tenantContext!, AssetListSchema.parse(req.query));
    return ApiResult.ok(result,req.traceId);
  });
  app.get('/assets/quota', options, async req =>
    ApiResult.ok(await service.quota(req.tenantContext!),req.traceId));
  app.get('/assets/:id/download',options,async(req,reply)=>{
    const {id}=assetParams.parse(req.params);
    const source=await service.preview(req.tenantContext!,id,false);
    reply.header('Content-Disposition','attachment');
    return sendAssetPreview(reply,registry,req.headers.range,source);
  });
  app.get('/assets/:id/preview', options, async (req,reply) => {
    const {id} = z.object({id:AssetIdSchema}).parse(req.params);
    const query = z.object({cover:z.literal('1').optional()}).strict().parse(req.query);
    const source = await service.preview(req.tenantContext!,id,query.cover === '1');
    return sendAssetPreview(reply,registry,req.headers.range,source);
  });
  app.get('/assets/:id', options, async req => {
    const { id } = z.object({id:AssetIdSchema}).parse(req.params);
    return ApiResult.ok(await service.detail(req.tenantContext!,id),req.traceId);
  });
}
