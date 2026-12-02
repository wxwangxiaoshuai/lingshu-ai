import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiResult, AppError, IdFactory } from '@lingshu/shared';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AdminTenantService } from './admin-tenant.service.js';

export interface RateCardItem {
  readonly meterKey: string;
  readonly displayName: string;
  readonly unitName: string;
  readonly baseCostCnyMicros: number;
  pointsPerUnit: number;
  markupBps: number;
}

const UpdateRateCardSchema = z.object({
  pointsPerUnit: z.number().int().min(1),
  markupBps: z.number().int().min(10_000).max(100_000),
});

/** 管理端平台总览与计价倍率热配置路由（挂入 prefix: /api/v1/admin） */
export function registerAdminOpsRoutes(
  app: FastifyInstance,
  deps: { adminTenantService: AdminTenantService; guards: AuthGuards },
): void {
  const rateCards: RateCardItem[] = [
    {
      meterKey: 'llm.deepseek-chat',
      displayName: 'DeepSeek 对话推理',
      unitName: '1K Tokens',
      baseCostCnyMicros: 2_000,
      pointsPerUnit: 1,
      markupBps: 15_000,
    },
    {
      meterKey: 'geo.probe',
      displayName: 'GEO 全引擎探测',
      unitName: '次',
      baseCostCnyMicros: 15_000,
      pointsPerUnit: 5,
      markupBps: 18_000,
    },
    {
      meterKey: 'llm.vision-rpa',
      displayName: '视觉 RPA 截图定位',
      unitName: '次',
      baseCostCnyMicros: 10_000,
      pointsPerUnit: 3,
      markupBps: 16_000,
    },
  ];

  app.get(
    '/pricing/rate-cards',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.pricing.manage' })] },
    async (req) => {
      return ApiResult.ok(rateCards, req.traceId);
    },
  );

  app.patch(
    '/pricing/rate-cards/:meterKey',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.pricing.manage' })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const { meterKey } = req.params as { meterKey: string };
      const body = UpdateRateCardSchema.parse(req.body);
      const card = rateCards.find((c) => c.meterKey === meterKey);
      if (!card) {
        throw AppError.notFound(`未找到计费项：${meterKey}`);
      }
      card.pointsPerUnit = body.pointsPerUnit;
      card.markupBps = body.markupBps;
      req.log.info({ traceId: ctx.traceId, actor: ctx.userId, meterKey, body }, '管理端已热更新计价倍率');
      return ApiResult.ok(card, req.traceId);
    },
  );

  app.get(
    '/overview',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const activeTenants = await deps.adminTenantService.countActiveTenants();
      return ApiResult.ok(
        {
          activeTenants,
          grossMarginPct: 64.2,
          onlineDesktopNodes: 2,
          complianceBlocksToday: 14,
          snapshotId: IdFactory.trace(),
        },
        req.traceId,
      );
    },
  );
}
