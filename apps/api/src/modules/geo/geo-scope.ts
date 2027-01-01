import { AppError, type StoreId, type TenantContext } from '@lingshu/shared';
import type { MerchantGeoRoutesDeps } from './merchant-geo.routes.js';

/** 宿主已解析并核对活动门店。正文和查询不得覆盖当前门店。 */
export function activeStore(ctx: TenantContext, requested?: StoreId | null) {
  if (requested && requested !== ctx.storeId) {
    throw AppError.forbidden('门店选择已变化，请刷新后重试');
  }
  if (!ctx.storeId && ctx.role !== 'tenant_owner') {
    throw AppError.forbidden('请先选择所属门店');
  }
  return ctx.storeId;
}

export function scopedPages<T extends { storeId: string | null }>(ctx: TenantContext, rows: T[]) {
  if (ctx.role === 'tenant_owner') return rows;
  return rows.filter((row) => !!ctx.storeId && row.storeId === ctx.storeId);
}

export async function scopedContent(deps: MerchantGeoRoutesDeps, ctx: TenantContext) {
  const items = await deps.syndicateService.listSyndicateContents(ctx);
  if (ctx.role === 'tenant_owner') return items;
  const terms = await deps.probeService.listKeywords(ctx);
  const ids = new Set(terms.filter((k) => k.storeId === ctx.storeId).map((k) => k.id));
  return items.filter((i) => ids.has(i.keywordId));
}

export type GeoResourceKind = 'page' | 'term' | 'content' | 'audit' | 'execution';

/** 批量核对多个 GEO 资源所属门店（单次加载集合，消除批量接口 O(N) 全表扫描 · D-11） */
export async function assertGeoResources(
  deps: MerchantGeoRoutesDeps,
  ctx: TenantContext,
  kind: GeoResourceKind,
  ids: readonly string[],
): Promise<void> {
  activeStore(ctx);
  if (ids.length === 0) return;

  let allowedIds: Set<string>;
  switch (kind) {
    case 'page':
      allowedIds = new Set(
        (await deps.anchorService.listAnchorPages(ctx))
          .filter((p) => p.storeId === (ctx.storeId ?? null))
          .map((p) => p.id),
      );
      break;
    case 'term':
      allowedIds = new Set(
        (await deps.probeService.listKeywords(ctx))
          .filter((k) => k.storeId === (ctx.storeId ?? null))
          .map((k) => k.id),
      );
      break;
    case 'audit':
      allowedIds = new Set((await deps.syndicateService.listPoiAudits(ctx, ctx.storeId)).map((a) => a.id));
      break;
    case 'content':
      allowedIds = new Set((await scopedContent(deps, ctx)).map((c) => c.id));
      break;
    case 'execution':
      allowedIds = new Set(
        (await scopedContent(deps, ctx))
          .map((c) => c.desktopExecutionId)
          .filter((execId): execId is string => typeof execId === 'string' && execId.length > 0),
      );
      break;
  }

  for (const id of ids) {
    if (!allowedIds.has(id)) {
      throw AppError.forbidden('无法访问该门店资源');
    }
  }
}

/** 单条 GEO 资源门店归属校验（委托批量实现保持口径唯一） */
export async function assertGeoResource(
  deps: MerchantGeoRoutesDeps,
  ctx: TenantContext,
  kind: GeoResourceKind,
  id: string,
): Promise<void> {
  await assertGeoResources(deps, ctx, kind, [id]);
}
