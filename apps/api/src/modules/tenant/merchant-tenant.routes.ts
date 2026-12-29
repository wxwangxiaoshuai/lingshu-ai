import type { FastifyInstance } from 'fastify';
import {
  ApiResult,
  AppError,
  TENANT_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRY_LABELS,
  UpdateMerchantTenantProfileBodySchema,
  isValidSubIndustry,
  type TenantIndustry,
  type TenantSubIndustry,
} from '@lingshu/shared';
import {
  geoRepository,
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  getGeoIndustryPlaybook,
  toPublicPlaybookSummary,
  type GeoPublicCachePort,
} from '@lingshu/core-domains/geo';
import type { OfficialKbMountService } from '@lingshu/kb';
import type { AuthGuards } from '../../plugins/auth-guard.js';

export interface MerchantTenantRoutesDeps {
  readonly db: LingShuDb;
  readonly guards: AuthGuards;
  readonly publicCache?: GeoPublicCachePort;
  readonly officialKbMountService?: OfficialKbMountService;
}

/**
 * 933 商家端企业档案与两级行业设置路由（/api/v1/merchant/tenant/profile）
 * - GET：所有登录商家可读当前两级行业与激活行业方案中文摘要（零 Schema.org 英文）
 * - PATCH：严格限定 tenant_owner 可修改，保存后平滑同步名片页行业字段并立即失效公开 SSR Redis 缓存
 */
export function registerMerchantTenantRoutes(
  app: FastifyInstance,
  deps: MerchantTenantRoutesDeps,
): void {
  const { guards } = deps;

  app.get(
    '/tenant/profile',
    { preHandler: [guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      const tenant = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        tenantRepository.findById(tx, ctx.tenantId),
      );
      if (!tenant) {
        throw AppError.notFound('未找到当前企业档案');
      }
      const industry = tenant.industry as TenantIndustry;
      const subIndustry = (tenant.subIndustry ?? null) as TenantSubIndustry | null;
      const playbook = toPublicPlaybookSummary(getGeoIndustryPlaybook(industry, subIndustry));

      return ApiResult.ok(
        {
          id: tenant.id,
          name: tenant.name,
          industry,
          industryLabel: TENANT_INDUSTRY_LABELS[industry] ?? industry,
          subIndustry,
          subIndustryLabel: subIndustry ? (TENANT_SUB_INDUSTRY_LABELS[subIndustry] ?? subIndustry) : null,
          canEditIndustry: ctx.role === 'tenant_owner',
          playbook,
        },
        req.traceId,
      );
    },
  );

  app.patch(
    '/tenant/profile',
    { preHandler: [guards.requireMerchantAuth()] },
    async (req) => {
      const ctx = req.tenantContext!;
      if (ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主理人（老板）可修改全企业行业设置');
      }

      const body = UpdateMerchantTenantProfileBodySchema.parse(req.body ?? {});
      const subIndustry = body.subIndustry ?? null;
      if (subIndustry !== null && !isValidSubIndustry(body.industry, subIndustry)) {
        throw AppError.validation(
          { subIndustry: ['所选细分赛道不属于当前主行业'] },
          '所选细分赛道与主行业不匹配，请重新选择',
        );
      }

      const preloadedPlatformKbs = deps.officialKbMountService
        ? await deps.officialKbMountService.loadPublishedOfficialKbs()
        : [];

      const { updatedTenant, syncedAnchors } = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const before = await tenantRepository.findById(tx, ctx.tenantId);
        if (!before) throw AppError.notFound('未找到当前企业档案');
        const oldIndustry = before.industry as TenantIndustry;
        const t = await tenantRepository.updateIndustryProfile(tx, ctx.tenantId, {
          industry: body.industry,
          subIndustry,
        });
        if (!t) throw AppError.notFound('未找到当前企业档案');
        const anchors = await geoRepository.syncAnchorPagesIndustry(tx, ctx.tenantId, {
          industryCode: body.industry,
          subIndustryCode: subIndustry,
        });
        if (deps.officialKbMountService && oldIndustry !== body.industry) {
          await deps.officialKbMountService.syncOnIndustryChangeInTx(
            tx,
            ctx.tenantId,
            { oldIndustry, newIndustry: body.industry, actorUserId: ctx.userId },
            preloadedPlatformKbs,
          );
        }
        return { updatedTenant: t, syncedAnchors: anchors };
      });

      // 立即失效所有受影响托管名片页的公开 SSR Redis 缓存与名录版本号
      if (deps.publicCache) {
        await Promise.all(
          syncedAnchors.map((a) => deps.publicCache!.invalidateAnchorSlug(a.tenantSlug, a.storeSlug)),
        );
        await deps.publicCache.bumpIndexVersion();
      }

      const playbook = toPublicPlaybookSummary(getGeoIndustryPlaybook(body.industry, subIndustry));
      return ApiResult.ok(
        {
          id: updatedTenant.id,
          name: updatedTenant.name,
          industry: body.industry,
          industryLabel: TENANT_INDUSTRY_LABELS[body.industry],
          subIndustry,
          subIndustryLabel: subIndustry ? TENANT_SUB_INDUSTRY_LABELS[subIndustry] : null,
          syncedAnchorCount: syncedAnchors.length,
          message: '行业配置已更新，已同步至品牌名片页与内容增长方案',
          playbook,
        },
        req.traceId,
      );
    },
  );
}
