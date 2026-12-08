import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  BatchImportPlatformWordsRequestSchema,
  ComplianceDictIdSchema,
  ComplianceDictLayerSchema,
  ComplianceSeveritySchema,
  ComplianceWordIdSchema,
  CreatePlatformDictRequestSchema,
  DecideEvolutionCandidateRequestSchema,
  PagedResult,
  PlatformWordEntryInputSchema,
  RevokeTenantWhitelistRequestSchema,
  RewriteCandidateIdSchema,
  RewriteCandidateStatusSchema,
  TenantIdSchema,
  UpdatePlatformDictRequestSchema,
  UpdatePlatformWordEntryRequestSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { ComplianceAdminService } from './compliance-admin.service.js';

/** HTTP query string 显式布尔解析：严禁使用 z.coerce.boolean()，避免 "false" 被误解析为 true */
const QueryBooleanSchema = z.preprocess((raw) => {
  if (raw === undefined || raw === '') return undefined;
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return raw;
}, z.boolean().optional());

const PagingSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

const ListDictsQuerySchema = PagingSchema.extend({
  layer: ComplianceDictLayerSchema.optional(),
  isActive: QueryBooleanSchema,
});

const ListEntriesQuerySchema = PagingSchema.extend({
  keyword: z.string().trim().max(64).optional(),
  severity: ComplianceSeveritySchema.optional(),
  isActive: QueryBooleanSchema,
});

const ListWhitelistsQuerySchema = PagingSchema.extend({
  tenantId: TenantIdSchema.optional(),
  expiredOnly: QueryBooleanSchema,
});

const ListCandidatesQuerySchema = PagingSchema.extend({
  status: RewriteCandidateStatusSchema.optional(),
});

/** 平台管理端合规治理路由（挂入 prefix: /api/v1/admin） */
export function registerAdminComplianceRoutes(
  app: FastifyInstance,
  deps: { adminService: ComplianceAdminService; guards: AuthGuards },
): void {
  const guard = deps.guards.requireAdminAuth({ permission: 'admin.compliance.manage' });

  app.get('/compliance/dictionaries', { preHandler: [guard] }, async (req) => {
    const q = ListDictsQuerySchema.parse(req.query);
    const { items, total } = await deps.adminService.listDictionaries(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/compliance/dictionaries', { preHandler: [guard] }, async (req, reply) => {
    const body = CreatePlatformDictRequestSchema.parse(req.body);
    const data = await deps.adminService.createDictionary(req.tenantContext!, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/compliance/dictionaries/:dictId', { preHandler: [guard] }, async (req) => {
    const { dictId } = z.object({ dictId: ComplianceDictIdSchema }).parse(req.params);
    const body = UpdatePlatformDictRequestSchema.parse(req.body);
    const data = await deps.adminService.updateDictionary(req.tenantContext!, dictId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/compliance/dictionaries/:dictId/entries', { preHandler: [guard] }, async (req) => {
    const { dictId } = z.object({ dictId: ComplianceDictIdSchema }).parse(req.params);
    const q = ListEntriesQuerySchema.parse(req.query);
    const { items, total } = await deps.adminService.listEntries(dictId, q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/compliance/dictionaries/:dictId/entries', { preHandler: [guard] }, async (req, reply) => {
    const { dictId } = z.object({ dictId: ComplianceDictIdSchema }).parse(req.params);
    const body = PlatformWordEntryInputSchema.parse(req.body);
    const data = await deps.adminService.createEntry(req.tenantContext!, dictId, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.post('/compliance/dictionaries/:dictId/entries/batch-import', { preHandler: [guard] }, async (req) => {
    const { dictId } = z.object({ dictId: ComplianceDictIdSchema }).parse(req.params);
    const body = BatchImportPlatformWordsRequestSchema.parse(req.body);
    const data = await deps.adminService.batchImportEntries(req.tenantContext!, dictId, body.entries);
    return ApiResult.ok(data, req.traceId);
  });

  app.patch('/compliance/entries/:entryId', { preHandler: [guard] }, async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const body = UpdatePlatformWordEntryRequestSchema.parse(req.body);
    const data = await deps.adminService.updateEntry(req.tenantContext!, entryId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/compliance/entries/:entryId', { preHandler: [guard] }, async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const data = await deps.adminService.deleteEntry(req.tenantContext!, entryId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/compliance/tenant-whitelists', { preHandler: [guard] }, async (req) => {
    const q = ListWhitelistsQuerySchema.parse(req.query);
    const { items, total } = await deps.adminService.listTenantWhitelists(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.get(
    '/compliance/tenant-whitelists/:entryId/qualification-download-url',
    { preHandler: [guard] },
    async (req) => {
      const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
      const data = await deps.adminService.getTenantWhitelistQualificationDownloadUrl(
        req.tenantContext!,
        entryId,
      );
      return ApiResult.ok(data, req.traceId);
    },
  );

  app.post('/compliance/tenant-whitelists/:entryId/revoke', { preHandler: [guard] }, async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const body = RevokeTenantWhitelistRequestSchema.parse(req.body);
    const data = await deps.adminService.revokeTenantWhitelist(req.tenantContext!, entryId, body.reason);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/compliance/evolution-candidates', { preHandler: [guard] }, async (req) => {
    const q = ListCandidatesQuerySchema.parse(req.query);
    const { items, total } = await deps.adminService.listEvolutionCandidates(q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/compliance/evolution-candidates/:candidateId/decision', { preHandler: [guard] }, async (req) => {
    const { candidateId } = z.object({ candidateId: RewriteCandidateIdSchema }).parse(req.params);
    const body = DecideEvolutionCandidateRequestSchema.parse(req.body);
    const data = await deps.adminService.decideEvolutionCandidate(
      req.tenantContext!,
      candidateId,
      body.action,
      body.reason,
    );
    return ApiResult.ok(data, req.traceId);
  });
}
