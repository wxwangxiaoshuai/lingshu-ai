import { DEFAULT_CATALOG_SKUS, DEFAULT_PRICING_METERS } from '@lingshu/billing';
import type { LingShuDb } from '@lingshu/db';
import { IdFactory, type Logger } from '@lingshu/shared';
import {
  createPgCatalogPricingStore,
  type CatalogPricingCachePort,
} from '@lingshu/core-domains/catalog-pricing';

export interface SeedCatalogPricingResult {
  readonly insertedSkus: number;
  readonly upgradedSkus: number;
  readonly skippedSkus: number;
  readonly insertedMeters: number;
  readonly skippedMeters: number;
}

const SEED_ACTOR_ID = 'usr_system_seed';
const LEGACY_LEGAL_PACKAGED_METER_KEYS = [
  'legal.contract_review',
  'legal.contract_diff',
  'legal.company_risk_check',
  'legal.marketing_audit',
  'llm.vision-rpa',
  'media.video-remix',
] as const;
const PLAN_SKU_CODES = new Set(['TRIAL_PACK_990', 'PLAN_LITE', 'PLAN_PRO', 'PLAN_ENTERPRISE']);
const CREDIT_PACK_SKU_CODES = new Set(['CREDIT_PACK_100', 'CREDIT_PACK_500', 'CREDIT_PACK_2000']);

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * 985/907 幂等初始化与平滑同步 Seed：
 * - 新 SKU / 计价项插入 version=1 与不可变快照；
 * - 4 个套餐 SKU 同步刷新 payload.enabledAgents / features / tempHireableAgents: [] / allowTempHire: false，
 *   100% 保留管理端人工改过的价格、折扣与展示名；纯系统种子同时刷新文案；
 * - 3 个积分加油包纯系统种子若含旧词「能量点」，平滑刷新为「积分」；
 * - 变更落库后若传入 cache 端口，主动失效 Redis 活跃目录缓存，确保在役老租户实时生效。
 */
export async function seedCatalogAndPricing(
  db: LingShuDb,
  logger: Logger,
  cache?: Partial<Pick<CatalogPricingCachePort, 'invalidateSku' | 'invalidateMeter'>>,
): Promise<SeedCatalogPricingResult> {
  const store = createPgCatalogPricingStore(db);
  let insertedSkus = 0;
  let upgradedSkus = 0;
  let skippedSkus = 0;
  let insertedMeters = 0;
  let skippedMeters = 0;
  const insertedMeterKeys: string[] = [];
  const mutatedSkuCodes: string[] = [];

  for (const sku of DEFAULT_CATALOG_SKUS) {
    const existing = await store.findSkuByCode(sku.skuCode);
    if (existing) {
      const isPureSeed = existing.updatedBy === SEED_ACTOR_ID;

      if (PLAN_SKU_CODES.has(sku.skuCode)) {
        const targetEnabledAgents = Array.isArray(sku.payload.enabledAgents)
          ? sku.payload.enabledAgents
          : [];
        const targetFeatures = Array.isArray(sku.payload.features) ? sku.payload.features : [];
        const currentEnabledAgents = Array.isArray(existing.payload.enabledAgents)
          ? existing.payload.enabledAgents
          : null;
        const currentFeatures = Array.isArray(existing.payload.features)
          ? existing.payload.features
          : [];
        const currentTempHireable = Array.isArray(existing.payload.tempHireableAgents)
          ? existing.payload.tempHireableAgents
          : null;

        const needsPolicySync =
          stableJson(currentEnabledAgents) !== stableJson(targetEnabledAgents) ||
          stableJson(currentFeatures) !== stableJson(targetFeatures) ||
          stableJson(currentTempHireable) !== stableJson([]) ||
          existing.payload.allowTempHire !== false;
        const needsCopySync = isPureSeed && existing.description !== sku.description;

        if (needsPolicySync || needsCopySync) {
          const changeNote = '907 套餐全员放开 8 位正式数字员工与去临时雇佣平滑同步';
          const actorId = isPureSeed ? SEED_ACTOR_ID : existing.updatedBy;
          await store.updateSkuWithSnapshot(sku.skuCode, (prev) => ({
            next: {
              purchaseChannel: prev.purchaseChannel,
              displayName: prev.displayName,
              description: isPureSeed ? sku.description : prev.description,
              badgeText: prev.badgeText,
              highlight: prev.highlight,
              sortOrder: prev.sortOrder,
              status: prev.status,
              basePriceMicros: prev.basePriceMicros,
              cycleDiscounts: prev.cycleDiscounts,
              payload: {
                ...prev.payload,
                enabledAgents: [...targetEnabledAgents],
                features: [...targetFeatures],
                tempHireableAgents: [],
                allowTempHire: false,
              },
              eligibilityRule: prev.eligibilityRule,
              updatedBy: actorId,
              changeNote,
            },
            changeNote,
            actorId,
          }));
          upgradedSkus += 1;
          mutatedSkuCodes.push(sku.skuCode);
          continue;
        }
      } else if (
        CREDIT_PACK_SKU_CODES.has(sku.skuCode) &&
        isPureSeed &&
        (existing.displayName.includes('能量点') || existing.description.includes('能量点'))
      ) {
        const changeNote = '907 积分加油包文案口径统一刷新';
        await store.updateSkuWithSnapshot(sku.skuCode, (prev) => ({
          next: {
            purchaseChannel: prev.purchaseChannel,
            displayName: sku.displayName,
            description: sku.description,
            badgeText: prev.badgeText,
            highlight: prev.highlight,
            sortOrder: prev.sortOrder,
            status: prev.status,
            basePriceMicros: prev.basePriceMicros,
            cycleDiscounts: prev.cycleDiscounts,
            payload: prev.payload,
            eligibilityRule: prev.eligibilityRule,
            updatedBy: SEED_ACTOR_ID,
            changeNote,
          },
          changeNote,
          actorId: SEED_ACTOR_ID,
        }));
        upgradedSkus += 1;
        mutatedSkuCodes.push(sku.skuCode);
        continue;
      }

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
    mutatedSkuCodes.push(sku.skuCode);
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
    insertedMeterKeys.push(meter.meterKey);
  }

  // 903/900 存量库平滑归档旧打包固定价法务规则及零运行期调用的废弃计价项（保留历史快照，不物理删除）
  const archivedMeterKeys: string[] = [];
  for (const legacyKey of LEGACY_LEGAL_PACKAGED_METER_KEYS) {
    const existing = await store.findMeterByKey(legacyKey);
    if (existing && existing.status !== 'ARCHIVED') {
      const note =
        legacyKey.startsWith('legal.')
          ? 'Feature 903：全站统一按量计费收口，归档旧打包固定价规则'
          : 'Feature 900：归档无运行期调用的废弃预设规则';
      await store.updateMeterWithSnapshot(legacyKey, (prev) => ({
        next: {
          displayName: prev.displayName,
          status: 'ARCHIVED',
          costConfig: prev.costConfig,
          chargeConfig: prev.chargeConfig,
          freeOnFailure: prev.freeOnFailure,
          planDiscountBps: prev.planDiscountBps,
          updatedBy: SEED_ACTOR_ID,
          changeNote: note,
        },
        changeNote: note,
        actorId: SEED_ACTOR_ID,
      }));
      archivedMeterKeys.push(legacyKey);
    }
  }

  if (mutatedSkuCodes.length > 0 && cache?.invalidateSku) {
    await Promise.all(
      mutatedSkuCodes.map((skuCode) =>
        cache.invalidateSku!(skuCode).catch((err: unknown) => {
          logger.warn(
            { skuCode, err: err instanceof Error ? err.message : String(err) },
            'seedCatalogAndPricing 主动失效 Redis SKU 缓存失败，将等待 TTL 自然过期',
          );
        }),
      ),
    );
  }

  const metersToInvalidate = Array.from(new Set([...archivedMeterKeys, ...insertedMeterKeys]));
  if (metersToInvalidate.length > 0 && cache?.invalidateMeter) {
    await Promise.all(
      metersToInvalidate.map((meterKey) =>
        cache.invalidateMeter!(meterKey).catch((err: unknown) => {
          logger.warn(
            { meterKey, err: err instanceof Error ? err.message : String(err) },
            'seedCatalogAndPricing 主动失效计价项缓存失败，将等待 TTL 自然过期',
          );
        }),
      ),
    );
  }

  logger.info(
    { insertedSkus, upgradedSkus, skippedSkus, insertedMeters, skippedMeters },
    '商品目录与双轨计量计价规则幂等 Seed 完成',
  );
  return { insertedSkus, upgradedSkus, skippedSkus, insertedMeters, skippedMeters };
}
