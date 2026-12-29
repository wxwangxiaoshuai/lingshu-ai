import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  ComplianceCheckRequestSchema,
  ComplianceRewriteFeedbackRequestSchema,
  ComplianceRewriteRequestSchema,
  ComplianceSeveritySchema,
  ComplianceWordIdSchema,
  CreateTenantWordEntryRequestSchema,
  PagedResult,
  TenantComplianceDictLayerSchema,
  TenantIndustrySchema,
  UpdateTenantCompliancePolicyRequestSchema,
  UpdateTenantWordEntryRequestSchema,
  hasAnyPermission,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { ComplianceMerchantService } from './compliance-merchant.service.js';

/** HTTP query string 显式布尔解析：严禁使用 z.coerce.boolean()，避免 "false" 被误解析为 true */
const QueryBooleanSchema = z.preprocess((raw) => {
  if (raw === undefined || raw === '') return undefined;
  if (raw === true || raw === 'true') return true;
  if (raw === false || raw === 'false') return false;
  return raw;
}, z.boolean().optional());

const ListTenantEntriesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  layer: TenantComplianceDictLayerSchema.optional(),
  keyword: z.string().trim().max(64).optional(),
  severity: ComplianceSeveritySchema.optional(),
  isActive: QueryBooleanSchema,
});

/** 商家端合规词库、触达策略、自检、分层改写与反馈路由（挂入 prefix: /api/v1/merchant） */
export function registerMerchantComplianceRoutes(
  app: FastifyInstance,
  deps: { merchantService: ComplianceMerchantService; guards: AuthGuards },
): void {
  const manageRead = deps.guards.requireMerchantAuth({ permission: 'compliance.manage' });
  const manageWrite = deps.guards.requireMerchantAuth({
    permission: 'compliance.manage',
    isWriteAction: true,
  });
  const useAuth = deps.guards.requireMerchantAuth();
  const useWriteAuth = deps.guards.requireMerchantAuth({ isWriteAction: true });

  function assertCheckOrRewritePerm(role: Parameters<typeof hasAnyPermission>[0]): void {
    if (!hasAnyPermission(role, ['workspace.chat', 'content.generate'])) {
      throw AppError.forbidden('当前账号无权调用合规检查或改写接口');
    }
  }

  function assertComplianceReadPerm(role: Parameters<typeof hasAnyPermission>[0]): void {
    if (!hasAnyPermission(role, ['compliance.manage', 'legal.marketing.audit'])) {
      throw AppError.forbidden('当前账号无权查看企业合规词库');
    }
  }

  app.get('/compliance/whitelistable-words', { preHandler: [useAuth] }, async (req) => {
    assertComplianceReadPerm(req.tenantContext!.role);
    const industry = resolveAuthoritativeIndustry(req.authTenant?.industry);
    const data = await deps.merchantService.listWhitelistableWords(req.tenantContext!, industry);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/compliance/entries', { preHandler: [useAuth] }, async (req) => {
    assertComplianceReadPerm(req.tenantContext!.role);
    const q = ListTenantEntriesQuerySchema.parse(req.query);
    const { items, total } = await deps.merchantService.listEntries(req.tenantContext!, q);
    return ApiResult.ok(PagedResult.of(items, { page: q.page, pageSize: q.pageSize, total }), req.traceId);
  });

  app.post('/compliance/entries', { preHandler: [manageWrite] }, async (req, reply) => {
    const body = CreateTenantWordEntryRequestSchema.parse(req.body);
    const data = await deps.merchantService.createEntry(req.tenantContext!, body);
    return reply.status(201).send(ApiResult.ok(data, req.traceId));
  });

  app.patch('/compliance/entries/:entryId', { preHandler: [manageWrite] }, async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const body = UpdateTenantWordEntryRequestSchema.parse(req.body);
    const data = await deps.merchantService.updateEntry(req.tenantContext!, entryId, body);
    return ApiResult.ok(data, req.traceId);
  });

  app.delete('/compliance/entries/:entryId', { preHandler: [manageWrite] }, async (req) => {
    const { entryId } = z.object({ entryId: ComplianceWordIdSchema }).parse(req.params);
    const data = await deps.merchantService.deleteEntry(req.tenantContext!, entryId);
    return ApiResult.ok(data, req.traceId);
  });

  app.get('/compliance/policy', { preHandler: [manageRead] }, async (req) => {
    const data = await deps.merchantService.getPolicy(req.tenantContext!);
    return ApiResult.ok(data, req.traceId);
  });

  app.put('/compliance/policy', { preHandler: [manageWrite] }, async (req) => {
    const body = UpdateTenantCompliancePolicyRequestSchema.parse(req.body);
    const data = await deps.merchantService.updatePolicy(req.tenantContext!, body);
    return ApiResult.ok(data, req.traceId);
  });

  function resolveAuthoritativeIndustry(
    reqIndustry: string | undefined,
    fallback?: ReturnType<typeof TenantIndustrySchema.parse>,
  ) {
    const parsed = TenantIndustrySchema.safeParse(reqIndustry);
    return parsed.success ? parsed.data : fallback;
  }

  app.post('/compliance/check', { preHandler: [useWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertCheckOrRewritePerm(ctx.role);
    const body = ComplianceCheckRequestSchema.parse(req.body);
    // CR-01：强制优先绑定鉴权态租户权威行业，防止省略或篡改 industry 绕过平台行业词库
    const industry = resolveAuthoritativeIndustry(req.authTenant?.industry, body.industry);
    const data = await deps.merchantService.check(ctx, { ...body, industry });
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/compliance/rewrite', { preHandler: [useWriteAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertCheckOrRewritePerm(ctx.role);
    const body = ComplianceRewriteRequestSchema.parse(req.body);
    const industry = resolveAuthoritativeIndustry(req.authTenant?.industry, body.industry);
    const data = await deps.merchantService.rewrite(ctx, { ...body, industry });
    return ApiResult.ok(data, req.traceId);
  });

  app.post('/compliance/rewrite-feedback', { preHandler: [useAuth] }, async (req) => {
    const ctx = req.tenantContext!;
    assertCheckOrRewritePerm(ctx.role);
    const body = ComplianceRewriteFeedbackRequestSchema.parse(req.body);
    const industry = resolveAuthoritativeIndustry(req.authTenant?.industry);
    const data = await deps.merchantService.submitRewriteFeedback(ctx, body, industry);
    return ApiResult.ok(data, req.traceId);
  });
}
