import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AdminListTenantKbDocsQuerySchema,
  ApiResult,
  CreateKbDocumentBodySchema,
  CreateKbQaBatchBodySchema,
  CreatePlatformKbBodySchema,
  KbDocumentIdSchema,
  KbIdSchema,
  KbPaginationQuerySchema,
  KbParentChunkIdSchema,
  PagedResult,
  PLATFORM_TENANT_ID,
  TenantIdSchema,
  TriggerKbReindexBodySchema,
  KbSearchBodySchema,
  UpdateKbBodySchema,
  UpdateKbChunkBodySchema,
  type TenantContext,
} from '@lingshu/shared';
import type { KbManagementService, KbReindexService, KbSearchService } from '@lingshu/kb';
import type { AuthGuards } from '../../plugins/auth-guard.js';

const KbIdParamsSchema = z.object({ kbId: KbIdSchema });
const KbDocParamsSchema = z.object({ kbId: KbIdSchema, docId: KbDocumentIdSchema });
const KbChunkParamsSchema = z.object({ kbId: KbIdSchema, chunkId: KbParentChunkIdSchema });

function buildPlatformCtx(req: FastifyRequest): TenantContext {
  return {
    traceId: req.traceId,
    tenantId: PLATFORM_TENANT_ID,
    userId: req.tenantContext!.userId,
    role: 'platform_admin',
  };
}

/** 平台管理端官方行业库、跨租户运维观测与 Re-index 路由（挂入 prefix: /api/v1/admin） */
export function registerAdminKbRoutes(
  app: FastifyInstance,
  deps: {
    managementService: KbManagementService;
    reindexService: KbReindexService;
    searchService: KbSearchService;
    guards: AuthGuards;
  },
): void {
  const kbRead = deps.guards.requireAdminAuth({ permission: 'admin.kb.read' });
  const kbManage = deps.guards.requireAdminAuth({ permission: 'admin.kb.manage' });

  app.get('/kb/platform', { preHandler: [kbRead] }, async (req) => {
    const data = await deps.managementService.listPlatformKbsAdmin();
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/platform', { preHandler: [kbManage] }, async (req, reply) => {
    const body = CreatePlatformKbBodySchema.parse(req.body);
    const data = await deps.managementService.createPlatformKbAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      body,
    );
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/kb/platform/:kbId/references', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    const data = await deps.managementService.getPlatformKbReferencesAdmin(kbId);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/kb/platform/:kbId', { preHandler: [kbManage] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    const body = UpdateKbBodySchema.parse(req.body);
    const data = await deps.managementService.updatePlatformKbAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      kbId,
      body,
    );
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/kb/platform/:kbId', { preHandler: [kbManage] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    const data = await deps.managementService.deletePlatformKbAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      kbId,
    );
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/platform/:kbId/documents', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listDocuments(buildPlatformCtx(req), kbId, q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/kb/platform/:kbId/documents', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const body = CreateKbDocumentBodySchema.parse(req.body);
    const data = await deps.managementService.submitDocument(buildPlatformCtx(req), kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.delete('/kb/platform/:kbId/documents/:docId', { preHandler: [kbManage] }, async (req) => {
    const { kbId, docId } = KbDocParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const data = await deps.managementService.deleteDocument(buildPlatformCtx(req), kbId, docId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/platform/:kbId/documents/:docId/chunks', { preHandler: [kbRead] }, async (req) => {
    const { kbId, docId } = KbDocParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listDocChunks(
      buildPlatformCtx(req),
      kbId,
      docId,
      q.page,
      q.pageSize,
    );
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.get('/kb/platform/:kbId/documents/:docId/download-url', { preHandler: [kbRead] }, async (req) => {
    const { kbId, docId } = KbDocParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const data = await deps.managementService.getDocumentDownloadUrl(buildPlatformCtx(req), kbId, docId);
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/platform/:kbId/sandbox/search', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const body = KbSearchBodySchema.parse(req.body);
    const data = await deps.searchService.searchSandbox(buildPlatformCtx(req), {
      query: body.query,
      kbIds: [kbId],
      includePlatformShared: false,
      topK: body.topK,
      scoreThreshold: body.scoreThreshold,
      enableRerank: body.enableRerank,
      maxContextChars: body.maxContextChars,
    });
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/platform/:kbId/documents/:docId/retry', { preHandler: [kbManage] }, async (req) => {
    const { kbId, docId } = KbDocParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const data = await deps.managementService.retryFailedDocument(buildPlatformCtx(req), kbId, docId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/platform/:kbId/qa', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const q = KbPaginationQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listQa(buildPlatformCtx(req), kbId, q.page, q.pageSize);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/kb/platform/:kbId/qa', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const body = CreateKbQaBatchBodySchema.parse(req.body);
    const data = await deps.managementService.submitQaBatch(buildPlatformCtx(req), kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/kb/platform/:kbId/chunks/:chunkId', { preHandler: [kbManage] }, async (req) => {
    const { kbId, chunkId } = KbChunkParamsSchema.parse(req.params);
    await deps.managementService.assertPlatformSharedKb(kbId);
    const body = UpdateKbChunkBodySchema.parse(req.body);
    const data = await deps.managementService.updateChunk(buildPlatformCtx(req), kbId, chunkId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/tenants/overview', { preHandler: [kbRead] }, async (req) => {
    const data = await deps.managementService.getTenantsOverviewAdmin();
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/kb/tenants/documents', { preHandler: [kbRead] }, async (req) => {
    const q = AdminListTenantKbDocsQuerySchema.parse(req.query);
    const { items, total } = await deps.managementService.listTenantDocumentsAdmin(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/kb/tenants/:tenantId/documents/:docId/retry', { preHandler: [kbManage] }, async (req) => {
    const { tenantId, docId } = z
      .object({ tenantId: TenantIdSchema, docId: KbDocumentIdSchema })
      .parse(req.params);
    const data = await deps.managementService.retryTenantDocumentAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId, clientIp: req.ip },
      tenantId,
      docId,
    );
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/:kbId/reindex', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    const body = TriggerKbReindexBodySchema.parse(req.body);
    const data = await deps.reindexService.triggerReindexAdmin({
      traceId: req.traceId,
      actorId: req.tenantContext!.userId,
      clientIp: req.ip,
      kbId,
      targetModelKey: body.targetModelKey,
      targetDimensions: body.targetDimensions,
      billingOwner: body.billingOwner,
    });
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/kb/:kbId/reindex-jobs', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = KbIdParamsSchema.parse(req.params);
    const data = await deps.reindexService.listReindexJobsAdmin(kbId);
    return ApiResult.ok(data, req.traceId);
  });
}
