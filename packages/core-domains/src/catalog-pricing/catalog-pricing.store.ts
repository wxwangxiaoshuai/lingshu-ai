import {
  catalogPricingRepository,
  withPlatformAdminTransaction,
  type CatalogSkuRow,
  type CatalogSkuVersionRow,
  type LingShuDb,
  type PricingMeterRow,
  type PricingMeterVersionRow,
} from '@lingshu/db';
import {
  AppError,
  removeOrgPlanLimits,
  IdFactory,
  type CatalogSkuEntity,
  type CatalogSkuId,
  type CatalogSkuVersionEntity,
  type CatalogSkuVersionId,
  type PricingMeterEntity,
  type PricingMeterId,
  type PricingMeterVersionEntity,
  type PricingMeterVersionId,
} from '@lingshu/shared';
import type { CatalogPricingStorePort } from './domain/catalog-pricing.types.js';

export function mapSkuRow(row: CatalogSkuRow): CatalogSkuEntity {
  return {
    id: row.id as CatalogSkuId,
    skuCode: row.skuCode,
    skuType: row.skuType,
    planCode: row.planCode ?? null,
    purchaseChannel: row.purchaseChannel,
    displayName: row.displayName,
    description: row.description,
    badgeText: row.badgeText ?? null,
    highlight: row.highlight,
    sortOrder: row.sortOrder,
    status: row.status,
    version: row.version,
    basePriceMicros: Number(row.basePriceMicros),
    cycleDiscounts: row.cycleDiscounts ?? {},
    payload: removeOrgPlanLimits(row.payload ?? {}),
    eligibilityRule: row.eligibilityRule ?? null,
    updatedBy: row.updatedBy,
    changeNote: row.changeNote,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function hydrateDate(val: Date | string): Date {
  return val instanceof Date ? val : new Date(val);
}

function mapSkuVersionRow(row: CatalogSkuVersionRow): CatalogSkuVersionEntity {
  return {
    id: row.id as CatalogSkuVersionId,
    skuId: row.skuId as CatalogSkuId,
    skuCode: row.skuCode,
    version: row.version,
    snapshot: {
      ...row.snapshot,
      payload: removeOrgPlanLimits(row.snapshot.payload ?? {}),
      createdAt: hydrateDate(row.snapshot.createdAt),
      updatedAt: hydrateDate(row.snapshot.updatedAt),
    },
    changeNote: row.changeNote,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function mapMeterRow(row: PricingMeterRow): PricingMeterEntity {
  return {
    id: row.id as PricingMeterId,
    meterKey: row.meterKey,
    displayName: row.displayName,
    mode: row.mode,
    status: row.status,
    version: row.version,
    costConfig: row.costConfig,
    chargeConfig: row.chargeConfig,
    freeOnFailure: row.freeOnFailure,
    planDiscountBps: row.planDiscountBps ?? {},
    updatedBy: row.updatedBy,
    changeNote: row.changeNote,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapMeterVersionRow(row: PricingMeterVersionRow): PricingMeterVersionEntity {
  return {
    id: row.id as PricingMeterVersionId,
    meterId: row.meterId as PricingMeterId,
    meterKey: row.meterKey,
    version: row.version,
    snapshot: {
      ...row.snapshot,
      createdAt: hydrateDate(row.snapshot.createdAt),
      updatedAt: hydrateDate(row.snapshot.updatedAt),
    },
    changeNote: row.changeNote,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

/** 识别 PostgreSQL 23505 唯一约束冲突并映射为业务语义明确的 409 错误 */
function rethrowPgUniqueError(err: unknown): never {
  const pgErr = (err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } }) ?? {};
  const code = pgErr.code ?? pgErr.cause?.code;
  const constraint = pgErr.constraint ?? pgErr.cause?.constraint ?? '';

  if (code === '23505') {
    if (constraint.includes('uq_catalog_skus_active_plan_code')) {
      throw AppError.conflict('同一套餐编码同时仅允许存在一条在售（ACTIVE）商品', 'CATALOG_PLAN_ACTIVE_CONFLICT');
    }
    if (constraint.includes('uq_catalog_skus_code')) {
      throw AppError.conflict('商品编码已存在，请使用其他 skuCode', 'CATALOG_SKU_CODE_CONFLICT');
    }
    if (constraint.includes('uq_pricing_meters_key')) {
      throw AppError.conflict('计量项标识已存在，请使用其他 meterKey', 'PRICING_METER_KEY_CONFLICT');
    }
  }
  throw err;
}

/** PostgreSQL 版本化商品目录与双轨计量计价仓储适配器 */
export function createPgCatalogPricingStore(db: LingShuDb): CatalogPricingStorePort {
  return {
    async findSkuByCode(skuCode) {
      const row = await catalogPricingRepository.findSkuByCode(db, skuCode);
      return row ? mapSkuRow(row) : null;
    },

    async findActiveSkuByPlanCode(planCode) {
      const row = await catalogPricingRepository.findOtherActiveSkuByPlanCode(db, planCode);
      return row ? mapSkuRow(row) : null;
    },

    async listActiveSkus(skuType) {
      const rows = await catalogPricingRepository.listActiveSkus(db, skuType);
      return rows.map(mapSkuRow);
    },

    async listSkusPaged(filter) {
      const res = await catalogPricingRepository.listSkusPaged(db, filter);
      return { items: res.items.map(mapSkuRow), total: res.total };
    },

    async createSkuWithSnapshot(input) {
      try {
        return await withPlatformAdminTransaction(db, async (tx) => {
          if (
            input.status === 'ACTIVE' &&
            input.planCode &&
            (input.skuType === 'PLAN' || input.skuType === 'TRIAL_PACK')
          ) {
            const conflict = await catalogPricingRepository.findOtherActiveSkuByPlanCode(tx, input.planCode);
            if (conflict) {
              throw AppError.conflict(
                `套餐 ${input.planCode} 已存在在售商品 ${conflict.skuCode}，请先下架后再启用`,
                'CATALOG_PLAN_ACTIVE_CONFLICT',
              );
            }
          }
          const inserted = await catalogPricingRepository.insertSku(tx, input);
          const entity = mapSkuRow(inserted);
          await catalogPricingRepository.insertSkuVersion(tx, {
            id: IdFactory.catalogSkuVersion(),
            skuId: entity.id,
            skuCode: entity.skuCode,
            version: entity.version,
            snapshot: entity,
            changeNote: entity.changeNote,
            createdBy: entity.updatedBy,
          });
          return entity;
        });
      } catch (err) {
        rethrowPgUniqueError(err);
      }
    },

    async updateSkuWithSnapshot(skuCode, updater) {
      try {
        return await withPlatformAdminTransaction(db, async (tx) => {
          const locked = await catalogPricingRepository.lockSkuByCode(tx, skuCode);
          if (!locked) {
            throw AppError.of({ code: 'CATALOG_SKU_NOT_FOUND', httpStatus: 404, message: `商品 ${skuCode} 不存在` });
          }
          const current = mapSkuRow(locked);
          const { next, changeNote, actorId } = updater(current);
          if (
            next.status === 'ACTIVE' &&
            current.planCode &&
            (current.skuType === 'PLAN' || current.skuType === 'TRIAL_PACK')
          ) {
            const conflict = await catalogPricingRepository.findOtherActiveSkuByPlanCode(
              tx,
              current.planCode,
              current.skuCode,
            );
            if (conflict) {
              throw AppError.conflict(
                `套餐 ${current.planCode} 已存在在售商品 ${conflict.skuCode}，请先下架后再启用`,
                'CATALOG_PLAN_ACTIVE_CONFLICT',
              );
            }
          }
          const nextVersion = current.version + 1;
          const updated = await catalogPricingRepository.updateSku(tx, skuCode, {
            ...next,
            version: nextVersion,
            updatedBy: actorId,
            changeNote,
          });
          const entity = mapSkuRow(updated);
          await catalogPricingRepository.insertSkuVersion(tx, {
            id: IdFactory.catalogSkuVersion(),
            skuId: entity.id,
            skuCode: entity.skuCode,
            version: entity.version,
            snapshot: entity,
            changeNote,
            createdBy: actorId,
          });
          return entity;
        });
      } catch (err) {
        rethrowPgUniqueError(err);
      }
    },

    async findSkuVersion(skuCode, version) {
      const row = await catalogPricingRepository.findSkuVersion(db, skuCode, version);
      return row ? mapSkuVersionRow(row) : null;
    },

    async listSkuVersionsPaged(skuCode, page, pageSize) {
      const res = await catalogPricingRepository.listSkuVersionsPaged(db, skuCode, page, pageSize);
      return { items: res.items.map(mapSkuVersionRow), total: res.total };
    },

    async findMeterByKey(meterKey) {
      const row = await catalogPricingRepository.findMeterByKey(db, meterKey);
      return row ? mapMeterRow(row) : null;
    },

    async listActiveMeters() {
      const rows = await catalogPricingRepository.listActiveMeters(db);
      return rows.map(mapMeterRow);
    },

    async listMetersPaged(filter) {
      const res = await catalogPricingRepository.listMetersPaged(db, filter);
      return { items: res.items.map(mapMeterRow), total: res.total };
    },

    async createMeterWithSnapshot(input) {
      try {
        return await withPlatformAdminTransaction(db, async (tx) => {
          const inserted = await catalogPricingRepository.insertMeter(tx, input);
          const entity = mapMeterRow(inserted);
          await catalogPricingRepository.insertMeterVersion(tx, {
            id: IdFactory.pricingMeterVersion(),
            meterId: entity.id,
            meterKey: entity.meterKey,
            version: entity.version,
            snapshot: entity,
            changeNote: entity.changeNote,
            createdBy: entity.updatedBy,
          });
          return entity;
        });
      } catch (err) {
        rethrowPgUniqueError(err);
      }
    },

    async updateMeterWithSnapshot(meterKey, updater) {
      try {
        return await withPlatformAdminTransaction(db, async (tx) => {
          const locked = await catalogPricingRepository.lockMeterByKey(tx, meterKey);
          if (!locked) {
            throw AppError.of({
              code: 'PRICING_METER_NOT_FOUND',
              httpStatus: 404,
              message: `计量规则 ${meterKey} 不存在`,
            });
          }
          const current = mapMeterRow(locked);
          const { next, changeNote, actorId } = updater(current);
          const nextVersion = current.version + 1;
          const updated = await catalogPricingRepository.updateMeter(tx, meterKey, {
            ...next,
            version: nextVersion,
            updatedBy: actorId,
            changeNote,
          });
          const entity = mapMeterRow(updated);
          await catalogPricingRepository.insertMeterVersion(tx, {
            id: IdFactory.pricingMeterVersion(),
            meterId: entity.id,
            meterKey: entity.meterKey,
            version: entity.version,
            snapshot: entity,
            changeNote,
            createdBy: actorId,
          });
          return entity;
        });
      } catch (err) {
        rethrowPgUniqueError(err);
      }
    },

    async findMeterVersion(meterKey, version) {
      const row = await catalogPricingRepository.findMeterVersion(db, meterKey, version);
      return row ? mapMeterVersionRow(row) : null;
    },

    async listMeterVersionsPaged(meterKey, page, pageSize) {
      const res = await catalogPricingRepository.listMeterVersionsPaged(db, meterKey, page, pageSize);
      return { items: res.items.map(mapMeterVersionRow), total: res.total };
    },
  };
}
