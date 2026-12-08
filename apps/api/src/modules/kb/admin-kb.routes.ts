import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  AdminListTenantKbDocsQuerySchema,
  ApiResult,
  CreateKbDocumentBodySchema,
  CreateKbQaBatchBodySchema,
  CreatePlatformKbBodySchema,
  KbDocumentIdSchema,
  KbIdSchema,
  PagedResult,
  PLATFORM_TENANT_ID,
  TenantIdSchema,
  TriggerKbReindexBodySchema,
  UpdateKbBodySchema,
  type TenantContext,
} from '@lingshu/shared';
import type { KbManagementService, KbReindexService } from '@lingshu/kb';
import type { AuthGuards } from '../../plugins/auth-guard.js';

/** 平台管理端官方行业库、跨租户运维观测与 Re-index 路由（挂入 prefix: /api/v1/admin） */
export function registerAdminKbRoutes(
  app: FastifyInstance,
  deps: {
    managementService: KbManagementService;
    reindexService: KbReindexService;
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
      { traceId: req.traceId, actorId: req.tenantContext!.userId },
      body,
    );
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/kb/platform/:kbId', { preHandler: [kbManage] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = UpdateKbBodySchema.parse(req.body);
    const data = await deps.managementService.updatePlatformKbAdmin(
      { traceId: req.traceId, actorId: req.tenantContext!.userId },
      kbId,
      body,
    );
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/platform/:kbId/documents', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = CreateKbDocumentBodySchema.parse(req.body);
    const platformCtx: TenantContext = {
      traceId: req.traceId,
      tenantId: PLATFORM_TENANT_ID,
      userId: req.tenantContext!.userId,
      role: 'platform_admin',
    };
    const data = await deps.managementService.submitDocument(platformCtx, kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/kb/platform/:kbId/qa', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = CreateKbQaBatchBodySchema.parse(req.body);
    const platformCtx: TenantContext = {
      traceId: req.traceId,
      tenantId: PLATFORM_TENANT_ID,
      userId: req.tenantContext!.userId,
      role: 'platform_admin',
    };
    const data = await deps.managementService.submitQaBatch(platformCtx, kbId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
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
      { traceId: req.traceId, actorId: req.tenantContext!.userId },
      tenantId,
      docId,
    );
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/kb/:kbId/reindex', { preHandler: [kbManage] }, async (req, reply) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const body = TriggerKbReindexBodySchema.parse(req.body);
    const data = await deps.reindexService.triggerReindexAdmin({
      traceId: req.traceId,
      actorId: req.tenantContext!.userId,
      kbId,
      targetModelKey: body.targetModelKey,
      targetDimensions: body.targetDimensions,
      billingOwner: body.billingOwner,
    });
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.get('/kb/:kbId/reindex-jobs', { preHandler: [kbRead] }, async (req) => {
    const { kbId } = z.object({ kbId: KbIdSchema }).parse(req.params);
    const data = await deps.reindexService.listReindexJobsAdmin(kbId);
    return ApiResult.ok(data, req.traceId);
  });
}
