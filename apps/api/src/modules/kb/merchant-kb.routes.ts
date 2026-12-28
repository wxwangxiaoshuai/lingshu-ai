import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  CreateKbBodySchema,
  CreateKbDocumentBodySchema,
  CreateKbDocumentsBatchBodySchema,
  CreateKbQaBatchBodySchema,
  KbChunkAssetIdSchema,
  KbDocumentIdSchema,
  KbIdSchema,
  KbPaginationQuerySchema,
  KbParentChunkIdSchema,
  KbSandboxAskBodySchema,
  KbSearchBodySchema,
  OverrideKbDocumentBodySchema,
  PagedResult,
  UpdateKbBodySchema,
  UpdateKbChunkBodySchema,
  UpdateKbDocumentBodySchema,
} from '@lingshu/shared';
import type { KbAssetService, KbManagementService, KbSearchService } from '@lingshu/kb';
import type { AuthGuards } from '../../plugins/auth-guard.js';

/** 商家端知识库、文档、Q&A、切片与混合检索路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantKbRoutes(
  app: FastifyInstance,
  deps: {
    managementService: KbManagementService;
    searchService: KbSearchService;
    assetService: KbAssetService;
    guards: AuthGuards;
  },
): void {
  const authRead = deps.guards.requireMerchantAuth();
  const authCompute = deps.guards.requireMerchantAuth({ isWriteAction: true });
  const manageRead = deps.guards.requireMerchantAuth({ permission: 'kb.manage' });
  const manageWrite = deps.guards.requireMerchantAuth({ permission: 'kb.manage', isWriteAction: true });

  // ==================== 知识库与平台目录 ====================
  app.get('/kb', { preHandler: [authRead] }, async (req) => {
    const data = await deps.managementService.listMerchantKbs(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb', { preHandler: [manageWrite] }, async (req, reply) => {
    const body = CreateKbBodySchema.parse(req.body);
    const data = await deps.managementService.createMerchantKb(req.tenantContext!, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/kb/platform-catalog', { preHandler: [authRead] }, async (req) => {
    const data = await deps.managementService.listPlatformCatalog(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/platform-catalog/:kbId/mount', { preHandler: [manageWrite] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    await deps.managementService.mountPlatformKb(req.tenantContext!, kbId);
    return ApiResult.ok({ mounted: true, kbId }, req.traceId);
  });

  app.delete('/kb/platform-catalog/:kbId/mount', { preHandler: [manageWrite] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    await deps.managementService.unmountPlatformKb(req.tenantContext!, kbId);
    return ApiResult.ok({ mounted: false, kbId }, req.traceId);
  });

  app.get('/kb/assets/:assetId/download-url', { preHandler: [authRead] }, async (req) => {
    const { assetId } = z.object({ assetId: KbChunkAssetIdSchema }).parse(req.params);
    const data = await deps.assetService.getControlledAssetDownloadUrl(req.tenantContext!, assetId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/search', { preHandler: [authCompute] }, async (req) => {
    const body = KbSearchBodySchema.parse(req.body);
    const data = await deps.searchService.search(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/sandbox/search', { preHandler: [manageWrite] }, async (req) => {
    const body = KbSearchBodySchema.parse(req.body);
    const data = await deps.searchService.searchSandbox(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/sandbox/ask', { preHandler: [manageWrite] }, async (req) => {
    const body = KbSandboxAskBodySchema.parse(req.body);
    const data = await deps.searchService.askSandbox(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/analytics/overview', { preHandler: [manageRead] }, async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(30).default(7) }).parse(req.query);
    const data = await deps.managementService.getMerchantAnalyticsOverview(req.tenantContext!, days);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/:kbId/references', { preHandler: [manageRead] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const data = await deps.managementService.getMerchantKbReferences(req.tenantContext!, kbId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/:kbId', { preHandler: [authRead] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const data = await deps.managementService.getKbDetail(req.tenantContext!, kbId);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/kb/:kbId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = UpdateKbBodySchema.parse(req.body);
    const data = await deps.managementService.updateMerchantKb(req.tenantContext!, kbId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/kb/:kbId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    await deps.managementService.deleteMerchantKb(req.tenantContext!, kbId);
    return ApiResult.ok({ deleted: true, kbId }, req.traceId);
  });

  // ==================== 文档与版本覆盖 ====================
  app.get('/kb/:kbId/documents', { preHandler: [authRead] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listDocuments(req.tenantContext!, kbId, q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/kb/:kbId/documents', { preHandler: [manageWrite] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = CreateKbDocumentBodySchema.parse(req.body);
    const data = await deps.managementService.submitDocument(req.tenantContext!, kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/kb/:kbId/documents/batch', { preHandler: [manageWrite] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = CreateKbDocumentsBatchBodySchema.parse(req.body);
    const data = await deps.managementService.submitDocumentsBatch(req.tenantContext!, kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/kb/:kbId/documents/:docId/override', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    const body = OverrideKbDocumentBodySchema.parse(req.body);
    const data = await deps.managementService.overrideDocument(req.tenantContext!, kbId, docId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/kb/:kbId/documents/:docId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    const body = UpdateKbDocumentBodySchema.parse(req.body);
    const data = await deps.managementService.updateDocumentMeta(req.tenantContext!, kbId, docId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/:kbId/documents/:docId/retry', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    const data = await deps.managementService.retryFailedDocument(req.tenantContext!, kbId, docId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/:kbId/documents/:docId/download-url', { preHandler: [authRead] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    const data = await deps.managementService.getDocumentDownloadUrl(req.tenantContext!, kbId, docId);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/kb/:kbId/documents/:docId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    await deps.managementService.deleteDocument(req.tenantContext!, kbId, docId);
    return ApiResult.ok({ deleted: true, docId }, req.traceId);
  });

  // ==================== Q&A 与切片 ====================
  app.get('/kb/:kbId/qa', { preHandler: [authRead] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listQa(
      req.tenantContext!,
      kbId,
      q.page,
      q.pageSize,
      q.keyword,
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/kb/:kbId/qa', { preHandler: [manageWrite] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = CreateKbQaBatchBodySchema.parse(req.body);
    const data = await deps.managementService.submitQaBatch(req.tenantContext!, kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/kb/:kbId/qa/export', { preHandler: [authRead] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const { format } = z.object({ format: z.enum(['json', 'csv']).default('json') }).parse(req.query);
    const exported = await deps.managementService.exportQa(req.tenantContext!, kbId, format);
    return reply.header('Content-Type', exported.contentType).send(exported.body);
  });

  app.get('/kb/:kbId/documents/:docId/chunks', { preHandler: [authRead] }, async (req) => {
    const { kbId, docId } = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema }).parse(req.params);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listDocChunks(
      req.tenantContext!,
      kbId,
      docId,
      q.page,
      q.pageSize,
      { keyword: q.keyword, enabled: q.enabled },
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.patch('/kb/:kbId/chunks/:chunkId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, chunkId } = z.object({ kbId: KbIdSchema, chunkId: KbParentChunkIdSchema }).parse(req.params);
    const body = UpdateKbChunkBodySchema.parse(req.body);
    const data = await deps.managementService.updateChunk(req.tenantContext!, kbId, chunkId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/kb/:kbId/chunks/:chunkId', { preHandler: [manageWrite] }, async (req) => {
    const { kbId, chunkId } = z.object({ kbId: KbIdSchema, chunkId: KbParentChunkIdSchema }).parse(req.params);
    await deps.managementService.deleteQaChunk(req.tenantContext!, kbId, chunkId);
    return ApiResult.ok({ deleted: true, chunkId }, req.traceId);
  });
}
