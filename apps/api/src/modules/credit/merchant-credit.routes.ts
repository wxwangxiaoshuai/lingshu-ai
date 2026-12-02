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
import type { CreditQueryPort } from './credit-query.port.js';

const ListMerchantBucketsQuerySchema = PageQuerySchema.extend({
  bucketCategory: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    CreditBucketCategorySchema.optional(),
  ),
  status: z.preprocess(
    (v) => (v === '' || v === 'all' ? undefined : v),
    CreditBucketStatusSchema.optional(),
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
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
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

  app.get('/credits/buckets', { preHandler: guard }, async (req) => {
    const query = ListMerchantBucketsQuerySchema.parse(req.query);
    const res = await deps.creditQueryPort.listBuckets(req.tenantContext!, query);
    return ApiResult.ok(res, req.traceId);
  });

  app.get('/credits/ledger', { preHandler: guard }, async (req) => {
    const query = ListMerchantLedgerQuerySchema.parse(req.query);
    const res = await deps.creditQueryPort.listLedgerEntries(req.tenantContext!, query);
    return ApiResult.ok(res, req.traceId);
  });
}
