import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ApiResult,
  AppError,
  assertPermission,
  BillingCycleSchema,
  IdFactory,
  PagedResult,
  PageQuerySchema,
  PlanCodeSchema,
  TenantIdSchema,
  UserIdSchema,
  UserRoleSchema,
  type PlanCode,
  type TenantContext,
  type TenantId,
  type TenantStatus,
} from '@lingshu/shared';
import { calculateUpgradeProration, PLAN_CATALOG } from '@lingshu/billing';
import type { DistributedLockPort } from '@lingshu/redis';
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

/** 从请求头/Cookie 构造当前请求的多租户上下文（M1 开发态 Header 注入，001 切换为 Redis Session） */
function extractTenantContext(req: FastifyRequest): TenantContext {
  const rawTenantId = req.headers['x-tenant-id'];
  const rawUserId = req.headers['x-user-id'];
  const rawRole = req.headers['x-user-role'] ?? 'tenant_owner';

  const tenantParsed = TenantIdSchema.safeParse(rawTenantId);
  const userParsed = UserIdSchema.safeParse(rawUserId);
  const roleParsed = UserRoleSchema.safeParse(typeof rawRole === 'string' ? rawRole.trim() : rawRole);

  if (!tenantParsed.success || !userParsed.success || !roleParsed.success) {
    throw AppError.unauthorized('缺少或无效的租户会话凭证');
  }

  return {
    traceId: req.traceId,
    tenantId: tenantParsed.data,
    userId: userParsed.data,
    role: roleParsed.data,
  };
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

export function registerM1Routes(
  app: FastifyInstance,
  deps: { kybService: ReturnType<typeof createKybService>; lock: DistributedLockPort },
): void {
  // 内存种子数据用于 M1 管理端框架联调演示（接入真实 PG 后替换为 Drizzle Repo）
  const demoTenants: AdminTenantSummary[] = [
    {
      id: 'tn_demo_yuexiang' as TenantId,
      name: '悦享轻食（杭州总店）',
      industry: '本地餐饮',
      planCode: 'GROWTH',
      status: 'ACTIVE',
      creditBalance: 34_820,
      telecomBalanceMicros: 328_500_000,
      createdAt: '2026-11-28T08:00:00.000Z',
    },
    {
      id: 'tn_demo_qingshan' as TenantId,
      name: '青山生态农庄',
      industry: '文旅农业',
      planCode: 'STARTER',
      status: 'KYB_TRIAL',
      creditBalance: 4_850,
      telecomBalanceMicros: 0,
      createdAt: '2026-11-29T10:30:00.000Z',
    },
  ];

  const rateCards: RateCardItem[] = [
    { meterKey: 'llm.deepseek-chat', displayName: 'DeepSeek 对话推理', unitName: '1K Tokens', baseCostCnyMicros: 2_000, pointsPerUnit: 1, markupBps: 15_000 },
    { meterKey: 'geo.probe', displayName: 'GEO 全引擎探测', unitName: '次', baseCostCnyMicros: 15_000, pointsPerUnit: 5, markupBps: 18_000 },
    { meterKey: 'llm.vision-rpa', displayName: '视觉 RPA 截图定位', unitName: '次', baseCostCnyMicros: 10_000, pointsPerUnit: 3, markupBps: 16_000 },
  ];

  // 1. 套餐目录查询
  app.get('/api/v1/billing/plans', async (req) => {
    return ApiResult.ok(Object.values(PLAN_CATALOG), req.traceId);
  });

  // 2. 升级补差预估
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

  // 3. 9.9 元企业 KYB 实名认证提交与查询（同一租户加分布式锁防并发重放刷三方接口）
  app.post('/api/v1/kyb/submit', async (req) => {
    const ctx = extractTenantContext(req);
    assertPermission(ctx, 'kyb.submit', '仅租户主理人可提交企业实名认证');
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
  });

  app.get('/api/v1/kyb/status', async (req) => {
    const ctx = extractTenantContext(req);
    const record = await deps.kybService.getStatus(ctx.tenantId);
    return ApiResult.ok(record, req.traceId);
  });

  // 4. 管理端 Control Plane：租户分页列表（统一 PagedResult<T>）
  app.get('/api/v1/admin/tenants', async (req) => {
    const ctx = extractTenantContext(req);
    assertPermission(ctx, 'admin.tenants.manage', '仅平台管理员可访问租户列表');
    const query = PageQuerySchema.parse(req.query);
    const start = (query.page - 1) * query.pageSize;
    const slice = demoTenants.slice(start, start + query.pageSize);
    return ApiResult.ok(PagedResult.of(slice, { page: query.page, pageSize: query.pageSize, total: demoTenants.length }), req.traceId);
  });

  // 5. 管理端 Control Plane：计价倍率查询与热更新
  app.get('/api/v1/admin/pricing/rate-cards', async (req) => {
    const ctx = extractTenantContext(req);
    assertPermission(ctx, 'admin.pricing.manage', '仅平台管理员可访问计价配置');
    return ApiResult.ok(rateCards, req.traceId);
  });

  app.patch('/api/v1/admin/pricing/rate-cards/:meterKey', async (req) => {
    const ctx = extractTenantContext(req);
    assertPermission(ctx, 'admin.pricing.manage', '仅平台管理员可修改计价倍率');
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
  });

  // 6. 管理端总览指标（供 web-admin 首屏使用）
  app.get('/api/v1/admin/overview', async (req) => {
    const ctx = extractTenantContext(req);
    assertPermission(ctx, 'admin.overview.read', '仅平台管理员可访问观测大盘');
    return ApiResult.ok(
      {
        activeTenants: demoTenants.length,
        grossMarginPct: 64.2,
        onlineDesktopNodes: 2,
        complianceBlocksToday: 14,
        snapshotId: IdFactory.trace(),
      },
      req.traceId,
    );
  });
}
