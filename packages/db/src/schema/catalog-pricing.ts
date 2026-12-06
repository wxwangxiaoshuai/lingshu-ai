import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  CatalogCycleDiscounts,
  CatalogPurchaseChannel,
  CatalogSkuEntity,
  CatalogSkuPayload,
  CatalogSkuType,
  CatalogStatus,
  PlanCode,
  PlanDiscountBpsMap,
  PricingChargeConfig,
  PricingCostConfig,
  PricingMeterEntity,
  PricingMeterMode,
  PricingMeterStatus,
  SkuEligibilityRule,
} from '@lingshu/shared';

/**
 * 985 商品目录、计价引擎与用量计量中心表定义（平台级全局配置表，无 tenant_id，严禁物理外键 DDL）
 * 金额与进价一律采用 BIGINT 整数微元（1 元 = 1,000,000 微元）
 */

/** 平台商品 SKU 主表（当前生效态 + 版本号递增） */
export const catalogSkus = pgTable(
  'catalog_skus',
  {
    /** 商品 SKU 主键 Branded ID（sku_ 前缀） */
    id: text('id').primaryKey(),
    /** 全局唯一商品编码（如 PLAN_LITE / PLAN_PRO / PLAN_ENTERPRISE / CREDIT_PACK_500） */
    skuCode: text('sku_code').notNull(),
    /** 商品分类：PLAN / TRIAL_PACK / CREDIT_PACK */
    skuType: text('sku_type').$type<CatalogSkuType>().notNull(),
    /** 绑定套餐编码（仅 PLAN / TRIAL_PACK 填写，支持部分唯一约束） */
    planCode: text('plan_code').$type<PlanCode>(),
    /** 销售渠道：SELF_SERVE-商家自助购买, CONTACT_SALES-大客户联系销售线下签约 */
    purchaseChannel: text('purchase_channel')
      .$type<CatalogPurchaseChannel>()
      .notNull()
      .default('SELF_SERVE'),
    /** 对外展示名称 */
    displayName: text('display_name').notNull(),
    /** 商品简述 */
    description: text('description').notNull().default(''),
    /** 主推短角标（<=8 字，可空） */
    badgeText: text('badge_text'),
    /** 是否主推高亮 */
    highlight: boolean('highlight').notNull().default(false),
    /** 通用展示排序权重（ASC） */
    sortOrder: integer('sort_order').notNull().default(100),
    /** 商品状态：DRAFT / ACTIVE / ARCHIVED */
    status: text('status').$type<CatalogStatus>().notNull().default('DRAFT'),
    /** 当前生效版本号（>=1，每次实质更新 +1） */
    version: integer('version').notNull().default(1),
    /** 基础标价（整数微元，允许 >=0 以支持 0 元体验包） */
    basePriceMicros: bigint('base_price_micros', { mode: 'number' }).notNull(),
    /** 周期折扣与年付赠分配置（JSONB） */
    cycleDiscounts: jsonb('cycle_discounts').$type<CatalogCycleDiscounts>().notNull().default({}),
    /** 按 skuType 区分的权益/积分配置 Payload（JSONB） */
    payload: jsonb('payload').$type<CatalogSkuPayload>().notNull().default({}),
    /** 可选声明式购买资格规则（JSONB，可空） */
    eligibilityRule: jsonb('eligibility_rule').$type<SkuEligibilityRule | null>(),
    /** 最后操作人 ID */
    updatedBy: text('updated_by').notNull(),
    /** 最近一次变更说明 */
    changeNote: text('change_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_catalog_skus_code').on(t.skuCode),
    uniqueIndex('uq_catalog_skus_active_plan_code')
      .on(t.planCode)
      .where(sql`status = 'ACTIVE' AND plan_code IS NOT NULL AND sku_type IN ('PLAN', 'TRIAL_PACK')`),
    index('idx_catalog_skus_type_status_sort').on(t.skuType, t.status, t.sortOrder),
  ],
);

/** 商品 SKU 不可变历史快照表（append-only，逻辑外键 sku_id 建索引） */
export const catalogSkuVersions = pgTable(
  'catalog_sku_versions',
  {
    /** 快照主键 Branded ID（skuv_ 前缀） */
    id: text('id').primaryKey(),
    /** 逻辑关联 catalog_skus.id */
    skuId: text('sku_id').notNull(),
    /** 商品编码（与 version 复合唯一） */
    skuCode: text('sku_code').notNull(),
    /** 不可变快照版本号 */
    version: integer('version').notNull(),
    /** 完整不可变 SKU 快照（JSONB） */
    snapshot: jsonb('snapshot').$type<CatalogSkuEntity>().notNull(),
    /** 本版本变更说明 */
    changeNote: text('change_note').notNull().default(''),
    /** 快照创建操作人 ID */
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_catalog_sku_versions_code_ver').on(t.skuCode, t.version),
    index('idx_catalog_sku_versions_sku_id').on(t.skuId, t.version),
  ],
);

/** 平台双轨用量计量计价规则主表（当前生效态 + 版本号递增） */
export const pricingMeters = pgTable(
  'pricing_meters',
  {
    /** 计量规则主键 Branded ID（mtr_ 前缀） */
    id: text('id').primaryKey(),
    /** 全局唯一计量项标识（如 llm.deepseek-chat / geo.probe） */
    meterKey: text('meter_key').notNull(),
    /** 管理端与账单展示名称 */
    displayName: text('display_name').notNull(),
    /** 计费形态：LLM_TOKEN / FLAT_UNIT */
    mode: text('mode').$type<PricingMeterMode>().notNull(),
    /** 规则状态：DRAFT / ACTIVE / ARCHIVED */
    status: text('status').$type<PricingMeterStatus>().notNull().default('DRAFT'),
    /** 当前生效版本号（>=1，每次实质更新 +1） */
    version: integer('version').notNull().default(1),
    /** COGS 真实进价成本配置（JSONB） */
    costConfig: jsonb('cost_config').$type<PricingCostConfig>().notNull(),
    /** 对外扣分策略配置（JSONB） */
    chargeConfig: jsonb('charge_config').$type<PricingChargeConfig>().notNull(),
    /** 调用失败是否允许免扣释放 */
    freeOnFailure: boolean('free_on_failure').notNull().default(true),
    /** 按 PlanCode 映射的套餐折扣基点（缺省 10000 原价） */
    planDiscountBps: jsonb('plan_discount_bps').$type<PlanDiscountBpsMap>().notNull().default({}),
    /** 最后操作人 ID */
    updatedBy: text('updated_by').notNull(),
    /** 最近一次变更说明 */
    changeNote: text('change_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_pricing_meters_key').on(t.meterKey),
    index('idx_pricing_meters_status').on(t.status),
  ],
);

/** 计量计价规则不可变历史快照表（append-only，逻辑外键 meter_id 建索引） */
export const pricingMeterVersions = pgTable(
  'pricing_meter_versions',
  {
    /** 快照主键 Branded ID（mtrv_ 前缀） */
    id: text('id').primaryKey(),
    /** 逻辑关联 pricing_meters.id */
    meterId: text('meter_id').notNull(),
    /** 计量项标识（与 version 复合唯一） */
    meterKey: text('meter_key').notNull(),
    /** 不可变快照版本号 */
    version: integer('version').notNull(),
    /** 完整不可变计量规则快照（JSONB） */
    snapshot: jsonb('snapshot').$type<PricingMeterEntity>().notNull(),
    /** 本版本变更说明 */
    changeNote: text('change_note').notNull().default(''),
    /** 快照创建操作人 ID */
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_pricing_meter_versions_key_ver').on(t.meterKey, t.version),
    index('idx_pricing_meter_versions_meter_id').on(t.meterId, t.version),
  ],
);
