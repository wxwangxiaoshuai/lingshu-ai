import { sql } from 'drizzle-orm';
import {
  bigint,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  BillingCycle,
  PlanCode,
  RefundPlanAllocationItem,
  RefundPlanMode,
  RefundPlanReplayOutcome,
  RefundPlanStatus,
  SegmentEventType,
  SubscriptionSegmentState,
} from '@lingshu/shared';

export interface SegmentPurchasePricesSnapshot {
  readonly standardMonthlyMicros: number;
  readonly standardQuarterlyMicros: number;
}

/** 订阅服务段独立表：承载跨多笔订单的服务期编排、中间撤销重排与退款暂停追踪 */
export const subscriptionSegments = pgTable(
  'subscription_segments',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    subscriptionId: text('subscription_id').notNull(),
    orderId: text('order_id').notNull(),
    periodSeq: integer('period_seq').notNull().default(1),
    planCode: text('plan_code').$type<PlanCode>().notNull(),
    billingCycle: text('billing_cycle').$type<BillingCycle>().notNull(),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    anchorAt: timestamp('anchor_at', { withTimezone: true }).notNull(),
    monthCount: integer('month_count').notNull(),
    state: text('state').$type<SubscriptionSegmentState>().notNull().default('ACTIVE'),
    revision: integer('revision').notNull().default(1),
    activeRefundPlanId: text('active_refund_plan_id'),
    pausedAt: timestamp('paused_at', { withTimezone: true }),
    paidMicros: bigint('paid_micros', { mode: 'number' }).notNull().default(0),
    purchasePrices: jsonb('purchase_prices').$type<SegmentPurchasePricesSnapshot | null>(),
    monthlyGrantPoints: integer('monthly_grant_points').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_sub_segments_tenant_order_seq').on(t.tenantId, t.orderId, t.periodSeq),
    index('idx_sub_segments_tenant_start').on(t.tenantId, t.startAt),
    index('idx_sub_segments_tenant_state').on(t.tenantId, t.state),
    index('idx_sub_segments_tenant_plan')
      .on(t.tenantId, t.activeRefundPlanId)
      .where(sql`${t.activeRefundPlanId} IS NOT NULL`),
    index('idx_sub_segments_tenant_sub').on(t.tenantId, t.subscriptionId),
  ],
);

/** 服务段资金来源与继承上限表：追溯升级抵扣价值流并防止多次抵扣突破原支付硬上限 */
export const segmentSources = pgTable(
  'segment_sources',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    segmentId: text('segment_id').notNull(),
    paymentId: text('payment_id').notNull(),
    parentSourceId: text('parent_source_id'),
    sourcePath: text('source_path').notNull(),
    contributionMicros: bigint('contribution_micros', { mode: 'number' }).notNull(),
    cashCapMicros: bigint('cash_cap_micros', { mode: 'number' }).notNull(),
    creditBatchRef: text('credit_batch_ref'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_segment_sources_tenant_seg_path').on(t.tenantId, t.segmentId, t.sourcePath),
    index('idx_segment_sources_tenant_seg').on(t.tenantId, t.segmentId),
    index('idx_segment_sources_tenant_pay').on(t.tenantId, t.paymentId),
    index('idx_segment_sources_tenant_parent')
      .on(t.tenantId, t.parentSourceId)
      .where(sql`${t.parentSourceId} IS NOT NULL`),
  ],
);

/** 跨订单退款计划与预约退款主表 */
export const refundPlans = pgTable(
  'refund_plans',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    orderId: text('order_id').notNull(),
    quoteId: text('quote_id'),
    mode: text('mode').$type<RefundPlanMode>().notNull(),
    scopeSegmentIds: jsonb('scope_segment_ids').$type<string[]>().notNull().default([]),
    cutoffAt: timestamp('cutoff_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    floorMicros: bigint('floor_micros', { mode: 'number' }).notNull().default(0),
    expectedAmountMicros: bigint('expected_amount_micros', { mode: 'number' }).notNull(),
    actualAmountMicros: bigint('actual_amount_micros', { mode: 'number' }),
    factsHash: text('facts_hash').notNull(),
    allocations: jsonb('allocations').$type<RefundPlanAllocationItem[]>().notNull().default([]),
    snapshotPayload: jsonb('snapshot_payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').$type<RefundPlanStatus>().notNull().default('SCHEDULED'),
    revision: integer('revision').notNull().default(1),
    operatorUserId: text('operator_user_id').notNull(),
    reason: text('reason').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    lastReplayedAt: timestamp('last_replayed_at', { withTimezone: true }),
    replayOutcome: jsonb('replay_outcome').$type<RefundPlanReplayOutcome | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_refund_plans_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_refund_plans_due_scan')
      .on(t.status, t.cutoffAt)
      .where(sql`${t.status} = 'SCHEDULED'`),
    index('idx_refund_plans_tenant_order').on(t.tenantId, t.orderId),
    index('idx_refund_plans_tenant_status').on(t.tenantId, t.status),
  ],
);

/** 服务段不可变事件日志表：支撑预约退款离线精确回放 */
export const segmentEvents = pgTable(
  'segment_events',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    segmentId: text('segment_id').notNull(),
    eventSeq: bigint('event_seq', { mode: 'number' }).notNull(),
    eventType: text('event_type').$type<SegmentEventType>().notNull(),
    prevRevision: integer('prev_revision').notNull().default(0),
    nextRevision: integer('next_revision').notNull().default(1),
    sourceKey: text('source_key').notNull(),
    effectiveAt: timestamp('effective_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    uniqueIndex('uq_segment_events_tenant_seg_type_key').on(
      t.tenantId,
      t.segmentId,
      t.eventType,
      t.sourceKey,
    ),
    index('idx_segment_events_tenant_seg_eff').on(t.tenantId, t.segmentId, t.effectiveAt),
    index('idx_segment_events_tenant_seq').on(t.tenantId, t.eventSeq),
  ],
);
