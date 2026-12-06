import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import type {
  BillingCycle,
  PlanCode,
  SubscriptionCarryoverStatus,
  SubscriptionCreditGrantType,
  SubscriptionCreditScheduleStatus,
  SubscriptionRefundMode,
  SubscriptionRefundRollbackStatus,
  SubscriptionStatus,
  TelecomLedgerEntryType,
} from '@lingshu/shared';

/**
 * 订阅与独立通讯余额表定义（算力积分五表在 schema/credit.ts，商品目录与双轨计量计价表在 schema/catalog-pricing.ts）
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
    /** 套餐编码：TRIAL / LITE / PRO / ENTERPRISE */
    planCode: text('plan_code').$type<PlanCode>().notNull(),
    /** 计费周期：MONTHLY / QUARTERLY / YEARLY */
    billingCycle: text('billing_cycle').$type<BillingCycle>().notNull().default('MONTHLY'),
    /** 订阅生命周期状态 */
    status: text('status').$type<SubscriptionStatus>().notNull().default('INACTIVE'),
    /** 当前绑定商品 SKU 编码 */
    skuCode: text('sku_code'),
    /** 当前绑定商品 SKU 版本号 */
    skuVersion: integer('sku_version'),
    /** 当前生效主套餐权益与配额不可变快照 */
    planSnapshot: jsonb('plan_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    /** 预约下周期生效的降级目标套餐编码 */
    pendingPlanCode: text('pending_plan_code').$type<PlanCode>(),
    /** 已提前续费预约降级的精确生效切换时刻（UTC；null 表示仅预约未续费） */
    pendingEffectiveAt: timestamp('pending_effective_at', { withTimezone: true }),
    /** 已提前续费预约降级的目标计费周期 */
    pendingBillingCycle: text('pending_billing_cycle').$type<BillingCycle>(),
    /** 已提前续费预约降级的目标套餐权益快照 */
    pendingPlanSnapshot: jsonb('pending_plan_snapshot').$type<Record<string, unknown>>(),
    /** 触发预约降级承接的续费订单 ID（逻辑外键） */
    pendingOrderId: text('pending_order_id'),
    /** 当前计费周期开始时间（UTC） */
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }).notNull(),
    /** 当前计费周期结束时间（UTC） */
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }).notNull(),
    /** 欠费宽限期截止时间（UTC） */
    gracePeriodEnd: timestamp('grace_period_end', { withTimezone: true }),
    /** 进入 FROZEN_READONLY 时刻（UTC，供 90 天冷归档守护任务判定） */
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    /** 最近一次驱动生效的 994 订单 ID 或线下人工单号（逻辑外键） */
    lastOrderId: text('last_order_id'),
    /** 是否曾开通或支付过正式主套餐（LITE/PRO/ENTERPRISE），一经置 true 永不回退，用于首月特惠防套利 */
    hasEverSubscribedFormal: boolean('has_ever_subscribed_formal').notNull().default(false),
    /** 当前计费周期生效订单实际实付金额（微元），用于途中升档残值按实付折算 */
    currentPeriodPaidMicros: bigint('current_period_paid_micros', { mode: 'number' }),
    /** 行级乐观锁版本号 */
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_subscriptions_tenant_id').on(t.tenantId),
    index('idx_subscriptions_status').on(t.status),
    index('idx_subscriptions_status_period_end').on(t.status, t.currentPeriodEnd),
    index('idx_subscriptions_pending_effective')
      .on(t.pendingEffectiveAt)
      .where(sql`${t.status} = 'PENDING_DOWNGRADE' AND ${t.pendingEffectiveAt} IS NOT NULL`),
    index('idx_subscriptions_grace_end')
      .on(t.gracePeriodEnd)
      .where(sql`${t.status} = 'GRACE_PERIOD'`),
    index('idx_subscriptions_frozen_at')
      .on(t.frozenAt)
      .where(sql`${t.status} = 'FROZEN_READONLY'`),
  ],
);

/** 正式订阅原始月赠积分 50% 单周期结转处理记录表（每原桶至多评估一次，防竞态与重复发放） */
export const subscriptionCreditCarryovers = pgTable(
  'subscription_credit_carryovers',
  {
    /** 结转处理记录主键 Branded ID（scr_ 前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键，RLS 隔离键） */
    tenantId: text('tenant_id').notNull(),
    /** 来源原始月赠积分桶 ID（逻辑外键，与 tenant_id 复合唯一） */
    sourceBucketId: text('source_bucket_id').notNull(),
    /** 来源订单 ID 或人工开通单号（用于退款联动追溯） */
    sourceOrderId: text('source_order_id').notNull(),
    /** 原桶到期核销时的真实未用过期点数（取自 995 不可变 EXPIRE 流水） */
    expiredPoints: bigint('expired_points', { mode: 'number' }).notNull(),
    /** 结转时刻应用的结转比例基点（如 5000 表示 50%） */
    carryoverRateBps: integer('carryover_rate_bps').notNull(),
    /** 本次实际结转发放点数（SKIPPED 时为 0） */
    carryoverPoints: bigint('carryover_points', { mode: 'number' }).notNull(),
    /** 处理状态：GRANTED / SKIPPED */
    status: text('status').$type<SubscriptionCarryoverStatus>().notNull(),
    /** 跳过原因（如 EXPIRED_ZERO / CARRYOVER_ZERO / SUBSCRIPTION_INELIGIBLE） */
    skipReason: text('skip_reason'),
    /** 995 新建结转积分桶 ID（逻辑外键，GRANTED 时填充） */
    carryoverBucketId: text('carryover_bucket_id'),
    /** 995 结转入账流水 ID（逻辑外键，GRANTED 时填充） */
    creditLedgerId: text('credit_ledger_id'),
    /** 结转处理完成时刻（UTC） */
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_sub_carryover_tenant_source_bucket').on(t.tenantId, t.sourceBucketId),
    index('idx_sub_carryover_tenant_time').on(t.tenantId, t.processedAt),
  ],
);

/** 订阅按月发分与提前续费发分计划表 */
export const subscriptionCreditSchedules = pgTable(
  'subscription_credit_schedules',
  {
    /** 发分计划主键 Branded ID（sgs_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 关联主订阅 ID（逻辑外键） */
    subscriptionId: text('subscription_id').notNull(),
    /** 来源订单 ID 或人工开通单号（逻辑外键，透传 995 sourceRefId） */
    sourceOrderId: text('source_order_id').notNull(),
    /** 计划发分期号（季付 2..3、年付 2..12、提前续费 1..N） */
    periodIndex: integer('period_index').notNull(),
    /** 发分类型：MONTHLY_GRANT / YEARLY_BONUS */
    grantType: text('grant_type').$type<SubscriptionCreditGrantType>().notNull().default('MONTHLY_GRANT'),
    /** 本期计划发放积分点数 */
    grantPoints: bigint('grant_points', { mode: 'number' }).notNull(),
    /** 计划触达发分时刻（UTC） */
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    /** 发放后积分桶到期时刻（UTC） */
    bucketExpiresAt: timestamp('bucket_expires_at', { withTimezone: true }).notNull(),
    /** 计划状态：PENDING / GRANTED / CANCELLED */
    status: text('status').$type<SubscriptionCreditScheduleStatus>().notNull().default('PENDING'),
    /** 确定性发分幂等键（同租户唯一） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 取消该计划的升级或退款订单 ID（支撑升级退款精准恢复原未发计划） */
    cancelledByOrderId: text('cancelled_by_order_id'),
    /** 995 发放成功返回的积分流水 ID（逻辑外键） */
    creditLedgerId: text('credit_ledger_id'),
    /** 实际发分完成时刻（UTC） */
    grantedAt: timestamp('granted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_sub_credit_sched_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_sub_credit_sched_due')
      .on(t.scheduledAt)
      .where(sql`${t.status} = 'PENDING'`),
    index('idx_sub_credit_sched_sub').on(t.tenantId, t.subscriptionId, t.status),
    index('idx_sub_credit_sched_cancelled_by')
      .on(t.tenantId, t.cancelledByOrderId)
      .where(sql`${t.cancelledByOrderId} IS NOT NULL`),
  ],
);

/** 订阅商业退款试算、门禁与客诉折让审计记录表 */
export const subscriptionRefundRecords = pgTable(
  'subscription_refund_records',
  {
    /** 商业退款记录主键 Branded ID（srf_前缀） */
    id: text('id').primaryKey(),
    /** 所属租户 ID（逻辑外键） */
    tenantId: text('tenant_id').notNull(),
    /** 关联 994 商业订单 ID（逻辑外键） */
    orderId: text('order_id').notNull(),
    /** 关联 994 退款单 ID（逻辑外键） */
    refundOrderId: text('refund_order_id'),
    /** 与 994 退款单共享的商业退款幂等键（同租户唯一） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 商业退款模式：STANDARD_REVOKE / GOODWILL_ALLOWANCE */
    refundMode: text('refund_mode').$type<SubscriptionRefundMode>().notNull(),
    /** 本次退款覆盖的订单明细行 ID 列表 */
    targetLineItemIds: jsonb('target_line_item_ids').$type<string[]>().notNull().default([]),
    /** 本次申请退款金额（微元） */
    amountMicros: bigint('amount_micros', { mode: 'number' }).notNull(),
    /** 管理员填写的退款原因说明 */
    reason: text('reason').notNull(),
    /** 退款发起时刻的策略试算快照 */
    calcSnapshot: jsonb('calc_snapshot').$type<Record<string, unknown>>().notNull().default({}),
    /** 逆向回滚状态：PENDING / ROLLED_BACK / SKIPPED_GOODWILL / FAILED */
    rollbackStatus: text('rollback_status').$type<SubscriptionRefundRollbackStatus>().notNull().default('PENDING'),
    /** 发起退款的平台管理员用户 ID */
    operatorUserId: text('operator_user_id').notNull(),
    /** 回滚或跳过完成时刻（UTC） */
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_sub_refund_rec_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_sub_refund_rec_order').on(t.tenantId, t.orderId, t.createdAt),
    index('idx_sub_refund_rec_refund_order')
      .on(t.tenantId, t.refundOrderId)
      .where(sql`${t.refundOrderId} IS NOT NULL`),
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
