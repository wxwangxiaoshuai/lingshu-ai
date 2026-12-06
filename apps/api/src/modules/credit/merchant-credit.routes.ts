import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  CreditBucketCategorySchema,
  CreditBucketStatusSchema,
  CreditLedgerEntryTypeSchema,
  PageQuerySchema,
  StoreIdSchema,
} from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import { createAsiaShanghaiDateBoundSchema } from '@lingshu/core-domains/credit';
import type { CreditQueryPort } from '@lingshu/core-domains/credit';

const UsageTrendQuerySchema = z.object({
  days: z
    .preprocess((v) => (v === '' || v === undefined ? '7' : String(v)), z.enum(['7', '30']))
    .transform((v): 7 | 30 => (v === '30' ? 30 : 7)),
});

const ListMerchantBucketsQuerySchema = PageQuerySchema.extend({
  bucketCategory: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    CreditBucketCategorySchema.optional(),
  ),
  status: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    CreditBucketStatusSchema.optional(),
  ),
  expiringWithinDays: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : Number(v)),
    z.number().int().min(1).max(365).optional(),
  ),
  sourceDomain: z.string().trim().min(1).max(64).optional(),
  sourceRefId: z.string().trim().min(1).max(128).optional(),
});

const ListMerchantLedgerQuerySchema = PageQuerySchema.extend({
  entryType: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    CreditLedgerEntryTypeSchema.optional(),
  ),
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

/** 商家端积分资产只读路由（挂入 prefix: /api/v1/merchant，校验 billing.view） */
export function registerMerchantCreditRoutes(
  app: FastifyInstance,
  deps: { readonly creditQueryPort: CreditQueryPort; readonly guards: AuthGuards },
): void {
  const guard = [deps.guards.requireMerchantAuth({ permission: 'billing.view' })];

  app.get('/credits/summary', { preHandler: guard }, async (req) => {
    const summary = await deps.creditQueryPort.getAccountSummary(req.tenantContext!);
    return ApiResult.ok(summary, req.traceId);
  });

  app.get('/credits/usage-trend', { preHandler: guard }, async (req) => {
    const { days } = UsageTrendQuerySchema.parse(req.query);
    const trend = await deps.creditQueryPort.getUsageTrend(req.tenantContext!, days);
    return ApiResult.ok(trend, req.traceId);
  });

  app.get('/credits/buckets', { preHandler: guard }, async (req) => {
    const query = ListMerchantBucketsQuerySchema.parse(req.query);
    const res = await deps.creditQueryPort.listBuckets(req.tenantContext!, {
      bucketCategory: query.bucketCategory,
      status: query.status,
      expiringWithinDays: query.expiringWithinDays,
      sourceDomain: query.sourceDomain,
      sourceRefId: query.sourceRefId,
      page: query.page,
      pageSize: query.pageSize,
    });
    return ApiResult.ok(res, req.traceId);
  });

  app.get('/credits/ledger', { preHandler: guard }, async (req) => {
    const query = ListMerchantLedgerQuerySchema.parse(req.query);
    const res = await deps.creditQueryPort.listLedgerEntries(req.tenantContext!, query);
    return ApiResult.ok(res, req.traceId);
  });
}
