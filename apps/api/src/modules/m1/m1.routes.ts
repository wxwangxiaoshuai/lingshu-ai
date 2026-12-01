import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  BillingCycleSchema,
  IdFactory,
  PagedResult,
  PageQuerySchema,
  PlanCodeSchema,
  TENANT_INDUSTRY_LABELS,
  type PlanCode,
  type TenantId,
  type TenantIndustry,
  type TenantStatus,
} from '@lingshu/shared';
import { calculateUpgradeProration, PLAN_CATALOG } from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
import type { AuthGuards } from '../../plugins/auth-guard.js';
import type { AuthDataStorePort } from '../auth/auth.store.js';
import type { createKybService } from '../kyb/kyb.service.js';

export interface AdminTenantSummary {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly planCode: PlanCode;
  readonly status: TenantStatus;
  readonly creditBalance: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt: string;
}

export interface RateCardItem {
  readonly meterKey: string;
  readonly displayName: string;
  readonly unitName: string;
  readonly baseCostCnyMicros: number;
  pointsPerUnit: number;
  markupBps: number;
}

const KybSubmitSchema = z.object({
  companyName: z.string().trim().min(2, '请输入完整企业名称'),
  creditCode: z.string().trim().min(8, '请输入有效统一社会信用代码'),
  legalPersonName: z.string().trim().min(2, '请输入法人姓名'),
  huiyanToken: z.string().trim().min(1, '缺少慧眼核身令牌'),
});

const ProrationPreviewSchema = z.object({
  fromPlan: PlanCodeSchema,
  toPlan: PlanCodeSchema,
  cycle: BillingCycleSchema.default('MONTHLY'),
  remainingDays: z.number().int().min(1).max(365),
  totalDays: z.number().int().min(1).max(365).default(30),
});

const UpdateRateCardSchema = z.object({
  pointsPerUnit: z.number().int().min(1),
  markupBps: z.number().int().min(10_000).max(100_000),
});

function formatIndustryLabel(industry: string): string {
  return TENANT_INDUSTRY_LABELS[industry as TenantIndustry] ?? industry;
}

export function registerM1Routes(
  app: FastifyInstance,
  deps: {
    kybService: ReturnType<typeof createKybService>;
    lock: DistributedLockPort;
    guards: AuthGuards;
    dataStore: AuthDataStorePort;
  },
): void {
  const rateCards: RateCardItem[] = [
    { meterKey: 'llm.deepseek-chat', displayName: 'DeepSeek 对话推理', unitName: '1K Tokens', baseCostCnyMicros: 2_000, pointsPerUnit: 1, markupBps: 15_000 },
    { meterKey: 'geo.probe', displayName: 'GEO 全引擎探测', unitName: '次', baseCostCnyMicros: 15_000, pointsPerUnit: 5, markupBps: 18_000 },
    { meterKey: 'llm.vision-rpa', displayName: '视觉 RPA 截图定位', unitName: '次', baseCostCnyMicros: 10_000, pointsPerUnit: 3, markupBps: 16_000 },
  ];

  // 1. 套餐目录查询（公开）
  app.get('/api/v1/billing/plans', async (req) => {
    return ApiResult.ok(Object.values(PLAN_CATALOG), req.traceId);
  });

  // 2. 升级补差预估（公开）
  app.post('/api/v1/billing/proration-preview', async (req) => {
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

  // 3. 9.9 元企业 KYB 实名认证提交与查询（CHG-01：全面切换真实 Cookie Session 鉴权）
  app.post(
    '/api/v1/kyb/submit',
    { preHandler: [deps.guards.requireMerchantAuth({ permission: 'kyb.submit', isWriteAction: true })] },
    async (req) => {
      const ctx = req.tenantContext!;
      const body = KybSubmitSchema.parse(req.body);
      const record = await deps.lock.withLock(
        {
          target: { scope: 'tenant', tenantId: ctx.tenantId, resource: 'kyb:submit' },
          ttlMs: 15_000,
          conflictMessage: '实名认证正在核验中，请勿重复提交',
          traceId: ctx.traceId,
        },
        () => deps.kybService.submitVerification(ctx, body),
      );
      return ApiResult.ok(record, req.traceId);
    },
  );

  app.get(
    '/api/v1/kyb/status',
    { preHandler: [deps.guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      const record = await deps.kybService.getStatus(ctx.tenantId);
      return ApiResult.ok(record, req.traceId);
    },
  );

  // 4. 管理端 Control Plane：租户分页列表（CHG-02：查 PG16 真库）
  app.get(
    '/api/v1/admin/tenants',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.tenants.manage' })] },
    async (req) => {
      const query = PageQuerySchema.parse(req.query);
      const { items, total } = await deps.dataStore.listTenantsPagedPlatform(query.page, query.pageSize);
      const summaries: AdminTenantSummary[] = items.map((t) => ({
        id: t.id,
        name: t.name,
        industry: formatIndustryLabel(t.industry),
        planCode: t.status === 'UNVERIFIED' || t.status === 'KYB_TRIAL' ? 'KYB_TRIAL' : 'GROWTH',
        status: t.status,
        creditBalance: 0,
        telecomBalanceMicros: 0,
        createdAt: t.createdAt.toISOString(),
      }));
      return ApiResult.ok(
        PagedResult.of(summaries, { page: query.page, pageSize: query.pageSize, total }),
        req.traceId,
      );
    },
  );

  // 5. 管理端 Control Plane：计价倍率查询与热更新
  app.get(
    '/api/v1/admin/pricing/rate-cards',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.pricing.manage' })] },
    async (req) => {
      return ApiResult.ok(rateCards, req.traceId);
    },
  );

  app.patch(
    '/api/v1/admin/pricing/rate-cards/:meterKey',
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

  // 6. 管理端总览指标（CHG-02：活跃租户数查 PG16 真库）
  app.get(
    '/api/v1/admin/overview',
    { preHandler: [deps.guards.requireAdminAuth({ permission: 'admin.overview.read' })] },
    async (req) => {
      const activeTenants = await deps.dataStore.countActiveTenantsPlatform();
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
