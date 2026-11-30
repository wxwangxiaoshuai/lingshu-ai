import { bigint, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

/**
 * 订阅与双账本计费领域表定义
 * 金额一律采用 BIGINT 整数微元（1 元 = 1,000,000 微元），积分采用 BIGINT 整数点数
 */

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    planCode: text('plan_code').notNull(),
    billingCycle: text('billing_cycle').notNull().default('MONTHLY'),
    status: text('status').notNull().default('UNVERIFIED'),
    pendingPlanCode: text('pending_plan_code'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).notNull(),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }).notNull(),
    gracePeriodEnd: timestamp('grace_period_end', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_subscriptions_tenant_id').on(t.tenantId),
    index('idx_subscriptions_status').on(t.status),
  ],
);

export const subscriptionAddons = pgTable(
  'subscription_addons',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    subscriptionId: text('subscription_id').notNull(),
    addonCode: text('addon_code').notNull(),
    quantity: integer('quantity').notNull().default(1),
    unitPriceMicros: bigint('unit_price_micros', { mode: 'number' }).notNull(),
    /** 强制与主订阅 current_period_end 同日到期对齐（Co-termination） */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_addons_tenant_sub').on(t.tenantId, t.subscriptionId),
  ],
);

export const creditBuckets = pgTable(
  'credit_buckets',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    /** 扣减优先级：1-TRIAL_GIFT 临期赠分, 2-MONTHLY_GRANT 月赠, 3-TOPUP_PACK 加油包, 4-OVERDRAFT_BUFFER 透支缓冲 */
    bucketType: text('bucket_type').notNull(),
    priority: integer('priority').notNull(),
    totalPoints: bigint('total_points', { mode: 'number' }).notNull(),
    remainingPoints: bigint('remaining_points', { mode: 'number' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_buckets_tenant_priority').on(t.tenantId, t.priority, t.expiresAt),
  ],
);

export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    bucketId: text('bucket_id'),
    idempotencyKey: text('idempotency_key').notNull(),
    meterKey: text('meter_key').notNull(),
    entryType: text('entry_type').notNull(),
    deltaPoints: bigint('delta_points', { mode: 'number' }).notNull(),
    balanceAfterPoints: bigint('balance_after_points', { mode: 'number' }).notNull(),
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
    revenueCnyMicros: bigint('revenue_cny_micros', { mode: 'number' }).notNull().default(0),
    meta: jsonb('meta').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_credit_ledger_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_credit_ledger_tenant_time').on(t.tenantId, t.createdAt),
  ],
);

export const telecomLedger = pgTable(
  'telecom_ledger',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    entryType: text('entry_type').notNull(),
    deltaMicros: bigint('delta_micros', { mode: 'number' }).notNull(),
    balanceAfterMicros: bigint('balance_after_micros', { mode: 'number' }).notNull(),
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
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
    meterKey: text('meter_key').notNull(),
    displayName: text('display_name').notNull(),
    unitName: text('unit_name').notNull(),
    baseCostCnyMicros: bigint('base_cost_cny_micros', { mode: 'number' }).notNull(),
    pointsPerUnit: bigint('points_per_unit', { mode: 'number' }).notNull(),
    markupBps: integer('markup_bps').notNull().default(15000),
    enabled: integer('enabled').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('uq_pricing_meter_key').on(t.meterKey)],
);
