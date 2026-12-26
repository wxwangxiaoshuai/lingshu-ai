import {
  AppError,
  GEO_POI_PLATFORMS,
  type GeoPoiPlatform,
  type StoreId,
  type TenantContext,
} from '@lingshu/shared';
import { getGeoPlanEntitlements } from '@lingshu/billing';
import { geoRepository, withTenantTransaction, type GeoPoiAuditRow } from '@lingshu/db';
import {
  buildPoiSearchQuery,
  decidePoiAudit,
  pickBestPoiHit,
  type GeoPoiStoreFacts,
} from '../domain/geo-poi-audit.js';
import type { GeoSyndicateServiceDeps } from './geo-syndicate.service.js';

/** 先在事务外检索 4 平台公开信息，再落库比对结果，避免长事务占着连接等外部搜索 */
export async function runGeoPoiAudits(
  deps: GeoSyndicateServiceDeps,
  ctx: TenantContext,
  input: { readonly storeId: StoreId; readonly storeName: string; readonly address?: string; readonly platforms?: readonly GeoPoiPlatform[] },
): Promise<GeoPoiAuditRow[]> {
  // 旧版公网盲搜仅作兼容兜底，正式链路已由 /geo/poi-audits/run 委托至 923 MapPoiRadarService（含 TRIAL 2 次配额管控）；此处保留 TRIAL 拦截防绕过
  const sub = await deps.subscriptionReader.getTenantSubscriptionSnapshot(ctx.tenantId);
  if (getGeoPlanEntitlements(sub.planCode).poiAuditScope === 'NONE') {
    throw new AppError({
      code: 'GEO_POI_AUDIT_PLAN_REQUIRED',
      httpStatus: 403,
      message: '体验版不支持旧版盲搜核查，请通过地图雷达接口体验 2 次免费首探或升级套餐',
    });
  }
  if (!deps.poiSearch) {
    throw new AppError({
      code: 'GEO_POI_SEARCH_UNAVAILABLE',
      httpStatus: 503,
      message: '联网检索未开通，暂时无法自动核查地图信息',
    });
  }
  const profile = await deps.profileReader?.readStoreProfile(ctx.tenantId, input.storeId);
  const facts: GeoPoiStoreFacts = {
    storeName: profile?.storeName || input.storeName,
    city: profile?.city,
    address: profile?.address || input.address,
    contactPhone: profile?.contactPhone,
    businessHours: profile?.businessHours,
    mainBusiness: profile?.mainBusiness,
  };
  if (!facts.storeName.trim()) {
    throw new AppError({ code: 'VALIDATION_FAILED', httpStatus: 400, message: '请先完善门店资料' });
  }

  const platforms = input.platforms ?? GEO_POI_PLATFORMS;
  const decisions = await Promise.all(
    platforms.map(async (platform) => {
      const result = await deps.poiSearch!.search({
        query: buildPoiSearchQuery(platform, facts),
        limit: 8,
      });
      const hit = pickBestPoiHit(platform, result.items, facts);
      return { platform, ...decidePoiAudit(facts, hit) };
    }),
  );

  return withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
    const rows: GeoPoiAuditRow[] = [];
    for (const decision of decisions) {
      rows.push(
        await geoRepository.upsertPoiAudit(tx, ctx.tenantId, {
          storeId: input.storeId,
          platform: decision.platform,
          auditStatus: decision.auditStatus,
          diffItemsJson: decision.diffItemsJson,
          fixCopyPack: decision.fixCopyPack,
        }),
      );
    }
    return rows;
  });
}
