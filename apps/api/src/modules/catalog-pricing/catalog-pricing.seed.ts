import { DEFAULT_CATALOG_SKUS, DEFAULT_PRICING_METERS } from '@lingshu/billing';
import type { LingShuDb } from '@lingshu/db';
import { IdFactory, type Logger } from '@lingshu/shared';
import { createPgCatalogPricingStore } from '@lingshu/core-domains/catalog-pricing';

export interface SeedCatalogPricingResult {
  readonly insertedSkus: number;
  readonly skippedSkus: number;
  readonly insertedMeters: number;
  readonly skippedMeters: number;
}

const SEED_ACTOR_ID = 'usr_system_seed';

/**
 * 985 幂等初始化 Seed（FR-09, AC-10）：
 * 仅当 skuCode / meterKey 尚未落库时插入 version=1 与不可变快照；
 * 已存在则跳过，严禁覆盖管理端已热修改的线上价格与配置。
 */
export async function seedCatalogAndPricing(
  db: LingShuDb,
  logger: Logger,
): Promise<SeedCatalogPricingResult> {
  const store = createPgCatalogPricingStore(db);
  let insertedSkus = 0;
  let skippedSkus = 0;
  let insertedMeters = 0;
  let skippedMeters = 0;

  for (const sku of DEFAULT_CATALOG_SKUS) {
    const existing = await store.findSkuByCode(sku.skuCode);
    if (existing) {
      skippedSkus += 1;
      continue;
    }
    await store.createSkuWithSnapshot({
      id: IdFactory.catalogSku(),
      skuCode: sku.skuCode,
      skuType: sku.skuType,
      planCode: sku.planCode ?? null,
      purchaseChannel: sku.purchaseChannel,
      displayName: sku.displayName,
      description: sku.description,
      badgeText: sku.badgeText ?? null,
      highlight: sku.highlight,
      sortOrder: sku.sortOrder,
      status: sku.status,
      version: 1,
      basePriceMicros: sku.basePriceMicros,
      cycleDiscounts: sku.cycleDiscounts,
      payload: sku.payload,
      eligibilityRule: sku.eligibilityRule ?? null,
      updatedBy: SEED_ACTOR_ID,
      changeNote: sku.changeNote || '系统初始化 Seed',
    });
    insertedSkus += 1;
  }

  for (const meter of DEFAULT_PRICING_METERS) {
    const existing = await store.findMeterByKey(meter.meterKey);
    if (existing) {
      skippedMeters += 1;
      continue;
    }
    await store.createMeterWithSnapshot({
      id: IdFactory.pricingMeter(),
      meterKey: meter.meterKey,
      displayName: meter.displayName,
      mode: meter.mode,
      status: meter.status,
      version: 1,
      costConfig: meter.costConfig,
      chargeConfig: meter.chargeConfig,
      freeOnFailure: meter.freeOnFailure,
      planDiscountBps: meter.planDiscountBps,
      updatedBy: SEED_ACTOR_ID,
      changeNote: meter.changeNote || '系统初始化 Seed',
    });
    insertedMeters += 1;
  }

  logger.info(
    { insertedSkus, skippedSkus, insertedMeters, skippedMeters },
    '商品目录与双轨计量计价规则幂等 Seed 完成',
  );
  return { insertedSkus, skippedSkus, insertedMeters, skippedMeters };
}
