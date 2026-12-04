import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  CreditAccountStatusSchema,
  CreditBucketCategorySchema,
  CreditBucketStatusSchema,
  CreditHoldStatusSchema,
  CreditLedgerEntryTypeSchema,
  PageQuerySchema,
  StoreIdSchema,
  TenantIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import { createAsiaShanghaiDateBoundSchema } from './credit-date-filter.js';
import type { CreditMaintenanceJobs } from './credit-maintenance.jobs.js';
import type { CreditQueryPort } from './credit-query.port.js';
import type { CreditService } from './credit.service.js';

const ListAdminAccountsQuerySchema = PageQuerySchema.extend({
  tenantId: z.preprocess((v) => (v === '' ? undefined : v), TenantIdSchema.optional()),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CreditAccountStatusSchema.optional()),
  hasOverdraft: z
    .enum(['true', 'false', 'all'])
    .optional()
    .transform((v) => (v === 'true' ? true : v === 'false' ? false : undefined)),
});

const ListAdminBucketsQuerySchema = PageQuerySchema.extend({
  tenantId: z.preprocess((v) => (v === '' ? undefined : v), TenantIdSchema.optional()),
  bucketCategory: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CreditBucketCategorySchema.optional()),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CreditBucketStatusSchema.optional()),
  sortBy: z.enum(['deduction_order', 'created_desc']).optional(),
  sourceDomain: z.string().trim().min(1).max(64).optional(),
  sourceRefId: z.string().trim().min(1).max(128).optional(),
});

const ListAdminLedgerQuerySchema = PageQuerySchema.extend({
  tenantId: z.preprocess((v) => (v === '' ? undefined : v), TenantIdSchema.optional()),
  entryType: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CreditLedgerEntryTypeSchema.optional()),
  meterKey: z.string().trim().min(1).max(128).optional(),
  storeId: z.preprocess((v) => (v === '' ? undefined : v), StoreIdSchema.optional()),
  sourceDomain: z.string().trim().min(1).max(64).optional(),
  sourceRefId: z.string().trim().min(1).max(128).optional(),
  from: createAsiaShanghaiDateBoundSchema('start'),
  to: createAsiaShanghaiDateBoundSchema('end'),
}).superRefine((val, ctx) => {
  if (val.from && val.to && val.from.getTime() > val.to.getTime()) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['from'],
      message: '开始日期不能晚于结束日期',
    });
  }
});

const ListAdminHoldsQuerySchema = PageQuerySchema.extend({
  tenantId: z.preprocess((v) => (v === '' ? undefined : v), TenantIdSchema.optional()),
  status: z.preprocess((v) => (v === '' || v === 'all' ? undefined : v), CreditHoldStatusSchema.optional()),
  meterKey: z.string().trim().min(1).max(128).optional(),
});

const AdjustCreditsBodySchema = z.object({
  tenantId: TenantIdSchema,
  deltaPoints: z.number().int().refine((n) => n !== 0, '调账点数不能为 0'),
  reason: z.string().trim().min(2, '调账原因需为 2~200 字').max(200, '调账原因需为 2~200 字'),
  idempotencyKey: z.string().trim().min(4).max(128),
  bucketCategory: CreditBucketCategorySchema.optional(),
  priority: z.number().int().min(1).max(100).optional(),
  expiresAt: z.coerce.date().nullable().optional(),
  refundable: z.boolean().optional(),
  unitValueMicros: z.number().int().min(0).optional(),
});

const UpdateStatusBodySchema = z.object({
  status: CreditAccountStatusSchema,
  reason: z.string().trim().min(2, '操作原因需为 2~200 字').max(200, '操作原因需为 2~200 字'),
});

const RunJobBodySchema = z
  .object({
    tenantId: TenantIdSchema.optional(),
    batchSize: z.number().int().min(1).max(1000).optional(),
  })
  .optional();

/** 平台管理端积分运维控制面路由（挂入 prefix: /api/v1/admin） */
export function registerAdminCreditRoutes(
  app: FastifyInstance,
  deps: {
    readonly creditService: CreditService;
    readonly creditQueryPort: CreditQueryPort;
    readonly jobs: CreditMaintenanceJobs;
    readonly guards: AuthGuards;
  },
): void {
  const readGuard = [deps.guards.requireAdminAuth({ anyPermissions: ['admin.overview.read', 'admin.billing.adjust'] })];
  const writeGuard = [deps.guards.requireAdminAuth({ permission: 'admin.billing.adjust' })];

  app.get('/credits/accounts', { preHandler: readGuard }, async (req) => {
    const query = ListAdminAccountsQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.creditQueryPort.listAccountsAdmin(query), req.traceId);
  });

  app.get('/credits/accounts/:tenantId', { preHandler: readGuard }, async (req) => {
    const { tenantId } = z.object({ tenantId: TenantIdSchema }).parse(req.params);
    return ApiResult.ok(await deps.creditQueryPort.getAccountSummaryByTenantId(tenantId), req.traceId);
  });

  app.get('/credits/buckets', { preHandler: readGuard }, async (req) => {
    const query = ListAdminBucketsQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.creditQueryPort.listBucketsAdmin(query), req.traceId);
  });

  app.get('/credits/ledger', { preHandler: readGuard }, async (req) => {
    const query = ListAdminLedgerQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.creditQueryPort.listLedgerAdmin(query), req.traceId);
  });

  app.get('/credits/holds', { preHandler: readGuard }, async (req) => {
    const query = ListAdminHoldsQuerySchema.parse(req.query);
    return ApiResult.ok(await deps.creditQueryPort.listHoldsAdmin(query), req.traceId);
  });

  app.post('/credits/adjust', { preHandler: writeGuard }, async (req) => {
    const body = AdjustCreditsBodySchema.parse(req.body);
    const res = await deps.creditService.adjustCredits(req.tenantContext!, body);
    return ApiResult.ok(res, req.traceId);
  });

  app.patch('/credits/accounts/:tenantId/status', { preHandler: writeGuard }, async (req) => {
    const { tenantId } = z.object({ tenantId: TenantIdSchema }).parse(req.params);
    const body = UpdateStatusBodySchema.parse(req.body);
    const res = await deps.creditService.updateAccountStatus(req.tenantContext!, {
      tenantId,
      status: body.status,
      reason: body.reason,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/credits/accounts/:tenantId/reconcile', { preHandler: writeGuard }, async (req) => {
    const { tenantId } = z.object({ tenantId: TenantIdSchema }).parse(req.params);
    const res = await deps.creditService.reconcileAccount(req.tenantContext!, tenantId, { writeAudit: true });
    return ApiResult.ok(res, req.traceId);
  });

  app.post('/credits/jobs/:jobName/run', { preHandler: writeGuard }, async (req) => {
    const { jobName } = z.object({ jobName: z.string() }).parse(req.params);
    const body = RunJobBodySchema.parse(req.body) ?? {};
    const opts = { tenantId: body.tenantId, batchSize: body.batchSize, traceId: req.traceId };
    if (jobName === 'hold-expiry') {
      return ApiResult.ok(await deps.jobs.holdExpirySweepJob.runOnce(opts), req.traceId);
    }
    if (jobName === 'bucket-expiry') {
      return ApiResult.ok(await deps.jobs.bucketExpirySweepJob.runOnce(opts), req.traceId);
    }
    if (jobName === 'reconciliation') {
      return ApiResult.ok(await deps.jobs.reconciliationJob.runOnce(opts), req.traceId);
    }
    throw AppError.validation({ jobName: ['不支持的任务名，仅支持 hold-expiry / bucket-expiry / reconciliation'] });
  });
}
