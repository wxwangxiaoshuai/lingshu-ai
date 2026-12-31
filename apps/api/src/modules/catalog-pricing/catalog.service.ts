import {
  calculateDynamicUpgradeProration,
  calculateSkuCycleQuote,
  type DynamicUpgradeProrationResult,
  type SkuCycleQuoteResult,
} from '@lingshu/billing';
import {
  AppError,
  IdFactory,
  PagedResult,
  type CatalogSkuEntity,
  type CatalogSkuType,
  type CatalogSkuVersionEntity,
  type CatalogStatus,
  type CreateCatalogSkuInput,
  type Logger,
  type MerchantCatalogQuoteInput,
  type PlanCode,
  type PublicCatalogSkuDto,
  type UpdateCatalogSkuInput,
  type UpdateCatalogStatusInput,
} from '@lingshu/shared';
import {
  toPublicCatalogSkuDto,
  type CatalogAdminContext,
  type CatalogPricingCachePort,
  type CatalogPricingStorePort,
  appendCatalogAudit,
} from '@lingshu/core-domains/catalog-pricing';
import type { LingShuDb } from '@lingshu/db';

export interface CatalogServiceDeps {
  readonly store: CatalogPricingStorePort;
  readonly cache: CatalogPricingCachePort;
  readonly logger: Logger;
  readonly db?: LingShuDb;
}

export type CatalogService = ReturnType<typeof createCatalogService>;
export type MerchantCatalogQuoteResult =
  | ({ readonly quoteType: 'CYCLE' } & SkuCycleQuoteResult)
  | ({ readonly quoteType: 'UPGRADE_PRORATION' } & DynamicUpgradeProrationResult);

/**
 * 985 商品目录领域服务：
 * - 管理端提供版本化 CRUD、上下架切换与不可变历史快照追溯；
 * - 商家端与下游订阅中心提供 Redis 热缓存加速的在售目录查询与动态商业化算价。
 */
export function createCatalogService(deps: CatalogServiceDeps) {
  async function loadSkuCached(skuCode: string): Promise<CatalogSkuEntity | null> {
    const cached = await deps.cache.getSku(skuCode);
    if (cached) return cached;
    const found = await deps.store.findSkuByCode(skuCode);
    if (found) await deps.cache.setSku(skuCode, found);
    return found;
  }

  async function loadAllActiveSkusCached(): Promise<CatalogSkuEntity[]> {
    const cached = await deps.cache.getActiveSkus();
    if (cached) return cached;
    const expectedVersion = deps.cache.getActiveSkusVersion
      ? await deps.cache.getActiveSkusVersion()
      : undefined;
    const list = await deps.store.listActiveSkus();
    await deps.cache.setActiveSkus(list, expectedVersion);
    return list;
  }

  async function getActiveSkuByCode(skuCode: string): Promise<CatalogSkuEntity> {
    const sku = await loadSkuCached(skuCode);
    if (!sku || sku.status !== 'ACTIVE') {
      throw AppError.of({
        code: 'CATALOG_SKU_NOT_FOUND',
        httpStatus: 404,
        message: `在售商品 ${skuCode} 不存在或已下架`,
      });
    }
    return sku;
  }

  return {
    getActiveSkuByCode,

    async getActiveSkuByPlanCode(planCode: PlanCode): Promise<CatalogSkuEntity> {
      // P2-4：loadAllActiveSkusCached 已全量加载所有 ACTIVE 商品，未命中直接 404 不穿透回源 PG
      const list = await loadAllActiveSkusCached();
      const hit = list.find(
        (s) => s.planCode === planCode && (s.skuType === 'PLAN' || s.skuType === 'TRIAL_PACK'),
      );
      if (!hit) {
        throw AppError.of({
          code: 'CATALOG_SKU_NOT_FOUND',
          httpStatus: 404,
          message: `套餐 ${planCode} 暂无在售商品`,
        });
      }
      return hit;
    },

    async getSkuVersionSnapshot(skuCode: string, version: number): Promise<CatalogSkuVersionEntity> {
      const ver = await deps.store.findSkuVersion(skuCode, version);
      if (!ver) {
        throw AppError.of({
          code: 'CATALOG_VERSION_NOT_FOUND',
          httpStatus: 404,
          message: `商品 ${skuCode} 的版本 v${version} 快照不存在`,
        });
      }
      return ver;
    },

    async listPublicActiveSkus(skuType?: CatalogSkuType): Promise<PublicCatalogSkuDto[]> {
      const list = await loadAllActiveSkusCached();
      const filtered = skuType ? list.filter((s) => s.skuType === skuType) : list;
      return filtered.map(toPublicCatalogSkuDto);
    },

    async getPublicActiveSkuByCode(skuCode: string): Promise<PublicCatalogSkuDto> {
      const sku = await getActiveSkuByCode(skuCode);
      return toPublicCatalogSkuDto(sku);
    },

    async quotePrice(input: MerchantCatalogQuoteInput): Promise<MerchantCatalogQuoteResult> {
      const assertSelfServe = (sku: CatalogSkuEntity) => {
        if (sku.purchaseChannel === 'CONTACT_SALES') {
          throw AppError.of({
            code: 'CATALOG_CONTACT_SALES_ONLY',
            httpStatus: 403,
            message: '企业定制版仅支持联系销售线下签约，暂不支持商家端自助试算',
          });
        }
      };

      if (input.quoteType === 'CYCLE') {
        const sku = await getActiveSkuByCode(input.skuCode);
        assertSelfServe(sku);
        return { quoteType: 'CYCLE', ...calculateSkuCycleQuote(sku, input.cycle) };
      }
      const [fromSku, toSku] = await Promise.all([
        getActiveSkuByCode(input.fromSkuCode),
        getActiveSkuByCode(input.toSkuCode),
      ]);
      assertSelfServe(fromSku);
      assertSelfServe(toSku);
      return {
        quoteType: 'UPGRADE_PRORATION',
        ...calculateDynamicUpgradeProration({
          fromSku,
          toSku,
          cycle: input.cycle,
          remainingDays: input.remainingDays,
          totalDays: input.totalDays,
        }),
      };
    },

    async listSkusAdmin(filter: {
      readonly skuType?: CatalogSkuType;
      readonly status?: CatalogStatus;
      readonly keyword?: string;
      readonly page: number;
      readonly pageSize: number;
    }): Promise<PagedResult<CatalogSkuEntity>> {
      const res = await deps.store.listSkusPaged(filter);
      return PagedResult.of(res.items, { page: filter.page, pageSize: filter.pageSize, total: res.total });
    },

    async getSkuAdmin(skuCode: string): Promise<CatalogSkuEntity> {
      const sku = await deps.store.findSkuByCode(skuCode);
      if (!sku) {
        throw AppError.of({
          code: 'CATALOG_SKU_NOT_FOUND',
          httpStatus: 404,
          message: `商品 ${skuCode} 不存在`,
        });
      }
      return sku;
    },

    async createSkuAdmin(ctx: CatalogAdminContext, input: CreateCatalogSkuInput): Promise<CatalogSkuEntity> {
      const isPlanLike = input.skuType === 'PLAN' || input.skuType === 'TRIAL_PACK';
      if (isPlanLike && !input.planCode) {
        throw AppError.validation({ planCode: ['PLAN 与 TRIAL_PACK 类型商品必须绑定 planCode'] });
      }
      if (!isPlanLike && input.planCode) {
        throw AppError.validation(
          { planCode: ['非 PLAN / TRIAL_PACK 类型商品禁止绑定 planCode'] },
          '非 PLAN / TRIAL_PACK 类型商品禁止绑定 planCode',
        );
      }
      const created = await deps.store.createSkuWithSnapshot({
        id: IdFactory.catalogSku(),
        skuCode: input.skuCode,
        skuType: input.skuType,
        planCode: input.planCode ?? null,
        purchaseChannel: input.purchaseChannel,
        displayName: input.displayName,
        description: input.description,
        badgeText: input.badgeText ?? null,
        highlight: input.highlight,
        sortOrder: input.sortOrder,
        status: input.status,
        version: 1,
        basePriceMicros: input.basePriceMicros,
        cycleDiscounts: input.cycleDiscounts,
        payload: input.payload,
        eligibilityRule: input.eligibilityRule ?? null,
        updatedBy: ctx.actorId,
        changeNote: input.changeNote,
      });
      await deps.cache.invalidateSku(created.skuCode);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          skuCode: created.skuCode,
          version: created.version,
          status: created.status,
          changeNote: created.changeNote,
        },
        '管理端创建商品 SKU 成功',
      );
      return created;
    },

    async updateSkuAdmin(
      ctx: CatalogAdminContext,
      skuCode: string,
      input: UpdateCatalogSkuInput,
    ): Promise<CatalogSkuEntity> {
      let fromVersion = 0;
      let beforePrice: number | undefined;
      const updated = await deps.store.updateSkuWithSnapshot(skuCode, (current) => {
        fromVersion = current.version;
        beforePrice = current.basePriceMicros;
        return {
          next: {
            purchaseChannel: input.purchaseChannel ?? current.purchaseChannel,
            displayName: input.displayName ?? current.displayName,
            description: input.description ?? current.description,
            badgeText: input.badgeText !== undefined ? input.badgeText : current.badgeText,
            highlight: input.highlight ?? current.highlight,
            sortOrder: input.sortOrder ?? current.sortOrder,
            status: current.status,
            basePriceMicros: input.basePriceMicros ?? current.basePriceMicros,
            cycleDiscounts: input.cycleDiscounts ?? current.cycleDiscounts,
            payload: input.payload ?? current.payload,
            eligibilityRule: input.eligibilityRule !== undefined ? input.eligibilityRule : current.eligibilityRule,
            updatedBy: ctx.actorId,
            changeNote: input.changeNote,
          },
          changeNote: input.changeNote,
          actorId: ctx.actorId,
        };
      });
      await deps.cache.invalidateSku(updated.skuCode);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          skuCode: updated.skuCode,
          fromVersion,
          toVersion: updated.version,
          changeNote: updated.changeNote,
        },
        '管理端更新商品 SKU 成功',
      );
      await appendCatalogAudit(deps.db, ctx, {
        action: 'catalog.sku.updated',
        targetType: 'catalog_sku',
        targetId: skuCode,
        beforeSnapshot: { skuCode, basePriceMicros: beforePrice },
        afterSnapshot: { skuCode, basePriceMicros: updated.basePriceMicros },
      });
      return updated;
    },

    async updateSkuStatusAdmin(
      ctx: CatalogAdminContext,
      skuCode: string,
      input: UpdateCatalogStatusInput,
    ): Promise<CatalogSkuEntity> {
      let fromVersion = 0;
      let beforeStatus: string | undefined;
      const updated = await deps.store.updateSkuWithSnapshot(skuCode, (current) => {
        fromVersion = current.version;
        beforeStatus = current.status;
        return {
          next: {
            purchaseChannel: current.purchaseChannel,
            displayName: current.displayName,
            description: current.description,
            badgeText: current.badgeText,
            highlight: current.highlight,
            sortOrder: current.sortOrder,
            status: input.status,
            basePriceMicros: current.basePriceMicros,
            cycleDiscounts: current.cycleDiscounts,
            payload: current.payload,
            eligibilityRule: current.eligibilityRule,
            updatedBy: ctx.actorId,
            changeNote: input.changeNote,
          },
          changeNote: input.changeNote,
          actorId: ctx.actorId,
        };
      });
      await deps.cache.invalidateSku(updated.skuCode);
      deps.logger.info(
        {
          traceId: ctx.traceId,
          actorId: ctx.actorId,
          skuCode: updated.skuCode,
          fromVersion,
          toVersion: updated.version,
          status: updated.status,
          changeNote: updated.changeNote,
        },
        '管理端切换商品 SKU 状态成功',
      );
      await appendCatalogAudit(deps.db, ctx, {
        action: 'catalog.sku.status_changed',
        targetType: 'catalog_sku',
        targetId: skuCode,
        beforeSnapshot: { skuCode, status: beforeStatus },
        afterSnapshot: { skuCode, status: updated.status },
      });
      return updated;
    },

    async listSkuVersionsAdmin(
      skuCode: string,
      page: number,
      pageSize: number,
    ): Promise<PagedResult<CatalogSkuVersionEntity>> {
      const res = await deps.store.listSkuVersionsPaged(skuCode, page, pageSize);
      return PagedResult.of(res.items, { page, pageSize, total: res.total });
    },
  };
}
