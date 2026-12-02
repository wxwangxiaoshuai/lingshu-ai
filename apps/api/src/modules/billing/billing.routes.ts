import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { calculateUpgradeProration, PLAN_CATALOG } from '@lingshu/billing';
import { ApiResult, BillingCycleSchema, PlanCodeSchema } from '@lingshu/shared';

const ProrationPreviewSchema = z.object({
  fromPlan: PlanCodeSchema,
  toPlan: PlanCodeSchema,
  cycle: BillingCycleSchema.default('MONTHLY'),
  remainingDays: z.number().int().min(1).max(365),
  totalDays: z.number().int().min(1).max(365).default(30),
});

/** 公开套餐目录与补差预估路由（挂入 prefix: /api/v1/public） */
export function registerPublicBillingRoutes(app: FastifyInstance): void {
  app.get('/billing/plans', async (req) => {
    return ApiResult.ok(Object.values(PLAN_CATALOG), req.traceId);
  });

  app.post('/billing/proration-preview', async (req) => {
    const body = ProrationPreviewSchema.parse(req.body);
    const preview = calculateUpgradeProration({
      fromPlan: body.fromPlan,
      toPlan: body.toPlan,
      cycle: body.cycle,
      remainingDays: body.remainingDays,
      totalDays: body.totalDays,
    });
    return ApiResult.ok(preview, req.traceId);
  });
}
