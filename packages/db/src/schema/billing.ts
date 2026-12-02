import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  BillingCycle,
  PlanCode,
  SubscriptionStatus,
  TelecomLedgerEntryType,
} from '@lingshu/shared';

/**
 * 订阅、独立通讯余额与平台计价倍率表定义（算力积分五表已独立迁至 schema/credit.ts）
 * 金额一律采用 BIGINT 整数微元（1 元 = 1,000,000 微元）
 */

/** 租户订阅主表（四档套餐与生命周期状态机） */
export const subscriptions = pgTable(
  'subscriptions',
  {
    /** 订阅主键 Branded ID（sub_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（每租户唯一当前主订阅） */
    tenantId: text('tenant_id').notNull(),
    /** 套餐编码：KYB_TRIAL / STARTER / GROWTH / FLAGSHIP */
    planCode: text('plan_code').$type<PlanCode>().notNull(),
    /** 计费周期：MONTHLY / QUARTERLY / YEARLY */
    billingCycle: text('billing_cycle').$type<BillingCycle>().notNull().default('MONTHLY'),
    /** 订阅生命周期状态 */
    status: text('status').$type<SubscriptionStatus>().notNull().default('UNVERIFIED'),
    /** 预约下周期生效的降级目标套餐编码 */
    pendingPlanCode: text('pending_plan_code').$type<PlanCode>(),
    /** 当前计费周期开始时间（UTC） */
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).notNull(),
    /** 当前计费周期结束时间（UTC） */
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }).notNull(),
    /** 欠费宽限期截止时间（UTC） */
    gracePeriodEnd: timestamp('grace_period_end', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_subscriptions_tenant_id').on(t.tenantId),
    index('idx_subscriptions_status').on(t.status),
  ],
);

/** 订阅增购 Add-on 表（强制与主订阅同日到期对齐） */
export const subscriptionAddons = pgTable(
  'subscription_addons',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** 关联主订阅 ID（逻辑外键） */
    subscriptionId: text('subscription_id').notNull(),
    /** 增购资源编码（如 extra_store / extra_desktop_node） */
    addonCode: text('addon_code').notNull(),
    /** 增购数量 */
    quantity: integer('quantity').notNull().default(1),
    /** 增购月单价（微元） */
    unitPriceMicros: bigint('unit_price_micros', { mode: 'number' }).notNull(),
    /** 强制与主订阅 current_period_end 同日到期对齐（Co-termination） */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_addons_tenant_sub').on(t.tenantId, t.subscriptionId),
  ],
);

/** 独立通讯余额复式账本表（外呼 SIP/短信专用，与算力积分物理隔离） */
export const telecomLedger = pgTable(
  'telecom_ledger',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** 全局幂等键（同租户唯一，防止话费重放双扣） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 流水类型：TOPUP / CONSUME / REFUND */
    entryType: text('entry_type').$type<TelecomLedgerEntryType>().notNull(),
    /** 本次变动金额（微元，正为充值负为扣减） */
    deltaMicros: bigint('delta_micros', { mode: 'number' }).notNull(),
    /** 记账后通讯余额结余（微元） */
    balanceAfterMicros: bigint('balance_after_micros', { mode: 'number' }).notNull(),
    /** 通讯运营商底层采购成本（微元） */
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
    /** 话单上下文（通话时长、短信条数、回执单号等） */
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_telecom_ledger_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_telecom_ledger_tenant_time').on(t.tenantId, t.createdAt),
  ],
);

/** 平台级计价倍率热配置表（无 tenant_id，由管理端统一维护） */
export const pricingRateCards = pgTable(
  'pricing_rate_cards',
  {
    id: text('id').primaryKey(),
    /** 全局唯一计量项标识（如 llm.deepseek-chat） */
    meterKey: text('meter_key').notNull(),
    /** 管理端与账单展示名称 */
    displayName: text('display_name').notNull(),
    /** 计量单位名称（如 1K Tokens / 次 / 分钟） */
    unitName: text('unit_name').notNull(),
    /** 平台单位采购成本基准（微元） */
    baseCostCnyMicros: bigint('base_cost_cny_micros', { mode: 'number' }).notNull(),
    /** 每计费单位折算扣除的算力积分点数 */
    pointsPerUnit: bigint('points_per_unit', { mode: 'number' }).notNull(),
    /** 加价基点（10000 = 1.0x，15000 = 1.5x） */
    markupBps: integer('markup_bps').notNull().default(15000),
    /** 是否启用：1-启用, 0-停用 */
    enabled: integer('enabled').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_pricing_meter_key').on(t.meterKey)],
);
