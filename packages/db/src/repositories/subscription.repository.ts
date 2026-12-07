import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, sql } from 'drizzle-orm';
import {
  IdFactory,
  type BillingCycle,
  type BucketId,
  type LedgerId,
  type OrderId,
  type PlanCode,
  type RefundOrderId,
  type SubscriptionCarryoverStatus,
  type SubscriptionCreditGrantType,
  type SubscriptionCreditScheduleId,
  type SubscriptionId,
  type SubscriptionRefundMode,
  type SubscriptionRefundRecordId,
  type SubscriptionRefundRollbackStatus,
  type SubscriptionStatus,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { PlatformTx, TenantTx } from '../client.js';
import {
  subscriptionCreditCarryovers,
  subscriptionCreditSchedules,
  subscriptionRefundRecords,
  subscriptions,
} from '../schema/billing.js';

export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type SubscriptionCreditCarryoverRow = typeof subscriptionCreditCarryovers.$inferSelect;
export type SubscriptionCreditScheduleRow = typeof subscriptionCreditSchedules.$inferSelect;
export type SubscriptionRefundRecordRow = typeof subscriptionRefundRecords.$inferSelect;

export interface UpdateSubscriptionFields {
  readonly planCode?: PlanCode;
  readonly billingCycle?: BillingCycle;
  readonly status?: SubscriptionStatus;
  readonly skuCode?: string | null;
  readonly skuVersion?: number | null;
  readonly planSnapshot?: Record<string, unknown>;
  readonly pendingPlanCode?: PlanCode | null;
  readonly pendingEffectiveAt?: Date | null;
  readonly pendingBillingCycle?: BillingCycle | null;
  readonly pendingPlanSnapshot?: Record<string, unknown> | null;
  readonly pendingOrderId?: string | null;
  readonly currentPeriodStart?: Date;
  readonly currentPeriodEnd?: Date;
  readonly gracePeriodEnd?: Date | null;
  readonly frozenAt?: Date | null;
  readonly lastOrderId?: string | null;
  readonly hasEverSubscribedFormal?: boolean;
  readonly currentPeriodPaidMicros?: number | null;
}

export interface InsertCreditCarryoverInput {
  readonly sourceBucketId: BucketId;
  readonly sourceOrderId: string;
  readonly expiredPoints: number;
  readonly carryoverRateBps: number;
  readonly carryoverPoints: number;
  readonly status: SubscriptionCarryoverStatus;
  readonly skipReason: string | null;
  readonly carryoverBucketId: BucketId | null;
  readonly creditLedgerId: LedgerId | null;
  readonly processedAt: Date;
}

export interface CreateCreditScheduleInput {
  readonly subscriptionId: SubscriptionId;
  readonly sourceOrderId: string;
  readonly periodIndex: number;
  readonly grantType: SubscriptionCreditGrantType;
  readonly grantPoints: number;
  readonly scheduledAt: Date;
  readonly bucketExpiresAt: Date;
  readonly idempotencyKey: string;
}

export interface UpsertRefundRecordInput {
  readonly orderId: OrderId;
  readonly idempotencyKey: string;
  readonly refundMode: SubscriptionRefundMode;
  readonly targetLineItemIds: readonly string[];
  readonly amountMicros: number;
  readonly reason: string;
  readonly calcSnapshot: Record<string, unknown>;
  readonly operatorUserId: UserId;
}

export const subscriptionRepository = {
  async findByTenant(tx: TenantTx, tenantId: TenantId): Promise<SubscriptionRow | null> {
    const rows = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 租户内行锁（FOR UPDATE），确保跨表写事务统一锁序：subscriptions -> schedules -> credit_accounts */
  async ensureAndLockByTenant(tx: TenantTx, tenantId: TenantId, anchorTime: Date): Promise<SubscriptionRow> {
    const existing = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .for('update')
      .limit(1);
    if (existing[0]) return existing[0];

    await tx
      .insert(subscriptions)
      .values({
        id: IdFactory.subscription(),
        tenantId,
        planCode: 'TRIAL',
        billingCycle: 'MONTHLY',
        status: 'INACTIVE',
        planSnapshot: {},
        currentPeriodStart: anchorTime,
        currentPeriodEnd: anchorTime,
      })
      .onConflictDoNothing({ target: subscriptions.tenantId });

    const locked = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .for('update')
      .limit(1);
    return locked[0]!;
  },

  async updateByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    fields: UpdateSubscriptionFields,
  ): Promise<SubscriptionRow> {
    const rows = await tx
      .update(subscriptions)
      .set({
        ...fields,
        version: sql`${subscriptions.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.tenantId, tenantId))
      .returning();
    return rows[0]!;
  },

  /** 批量查询本租户已评估结转过的来源积分桶 ID 集合（含 GRANTED 与 SKIPPED） */
  async findProcessedCarryoverBucketIds(
    tx: TenantTx,
    tenantId: TenantId,
    sourceBucketIds: readonly BucketId[],
  ): Promise<Set<BucketId>> {
    if (sourceBucketIds.length === 0) return new Set();
    const rows = await tx
      .select({ sourceBucketId: subscriptionCreditCarryovers.sourceBucketId })
      .from(subscriptionCreditCarryovers)
      .where(
        and(
          eq(subscriptionCreditCarryovers.tenantId, tenantId),
          inArray(subscriptionCreditCarryovers.sourceBucketId, [...sourceBucketIds]),
        ),
      );
    return new Set(rows.map((r) => r.sourceBucketId as BucketId));
  },

  /** 幂等写入单原桶结转评估记录（依赖 uq_sub_carryover_tenant_source_bucket 防重复） */
  async insertCarryoverRecordIdempotent(
    tx: TenantTx,
    tenantId: TenantId,
    input: InsertCreditCarryoverInput,
  ): Promise<void> {
    await tx
      .insert(subscriptionCreditCarryovers)
      .values({
        id: IdFactory.subscriptionCreditCarryover(),
        tenantId,
        sourceBucketId: input.sourceBucketId,
        sourceOrderId: input.sourceOrderId,
        expiredPoints: input.expiredPoints,
        carryoverRateBps: input.carryoverRateBps,
        carryoverPoints: input.carryoverPoints,
        status: input.status,
        skipReason: input.skipReason,
        carryoverBucketId: input.carryoverBucketId,
        creditLedgerId: input.creditLedgerId,
        processedAt: input.processedAt,
      })
      .onConflictDoNothing({
        target: [subscriptionCreditCarryovers.tenantId, subscriptionCreditCarryovers.sourceBucketId],
      });
  },

  async insertCreditSchedulesIdempotent(
    tx: TenantTx,
    tenantId: TenantId,
    items: readonly CreateCreditScheduleInput[],
  ): Promise<void> {
    if (items.length === 0) return;
    await tx
      .insert(subscriptionCreditSchedules)
      .values(
        items.map((item) => ({
          id: IdFactory.subscriptionCreditSchedule(),
          tenantId,
          subscriptionId: item.subscriptionId,
          sourceOrderId: item.sourceOrderId,
          periodIndex: item.periodIndex,
          grantType: item.grantType,
          grantPoints: item.grantPoints,
          scheduledAt: item.scheduledAt,
          bucketExpiresAt: item.bucketExpiresAt,
          status: 'PENDING' as const,
          idempotencyKey: item.idempotencyKey,
        })),
      )
      .onConflictDoNothing({
        target: [subscriptionCreditSchedules.tenantId, subscriptionCreditSchedules.idempotencyKey],
      });
  },

  async listPendingCreditSchedules(
    tx: TenantTx,
    tenantId: TenantId,
    subscriptionId: SubscriptionId,
  ): Promise<SubscriptionCreditScheduleRow[]> {
    return tx
      .select()
      .from(subscriptionCreditSchedules)
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.subscriptionId, subscriptionId),
          eq(subscriptionCreditSchedules.status, 'PENDING'),
        ),
      )
      .orderBy(asc(subscriptionCreditSchedules.scheduledAt), asc(subscriptionCreditSchedules.periodIndex));
  },

  /** 按租户与订阅查询按月发分排期列表（管理端租户详情展示，显式租户隔离） */
  async listCreditSchedules(
    tx: TenantTx,
    tenantId: TenantId,
    subscriptionId: SubscriptionId,
    limit = 24,
  ): Promise<SubscriptionCreditScheduleRow[]> {
    return tx
      .select()
      .from(subscriptionCreditSchedules)
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.subscriptionId, subscriptionId),
        ),
      )
      .orderBy(asc(subscriptionCreditSchedules.periodIndex), asc(subscriptionCreditSchedules.scheduledAt))
      .limit(limit);
  },

  async updatePendingMonthlyGrantPoints(
    tx: TenantTx,
    tenantId: TenantId,
    subscriptionId: SubscriptionId,
    grantPoints: number,
  ): Promise<void> {
    await tx
      .update(subscriptionCreditSchedules)
      .set({ grantPoints, updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.subscriptionId, subscriptionId),
          eq(subscriptionCreditSchedules.status, 'PENDING'),
          eq(subscriptionCreditSchedules.grantType, 'MONTHLY_GRANT'),
        ),
      );
  },

  async cancelPendingSchedulesBySubscription(
    tx: TenantTx,
    tenantId: TenantId,
    subscriptionId: SubscriptionId,
    cancelledByOrderId: string,
  ): Promise<void> {
    await tx
      .update(subscriptionCreditSchedules)
      .set({ status: 'CANCELLED', cancelledByOrderId, updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.subscriptionId, subscriptionId),
          eq(subscriptionCreditSchedules.status, 'PENDING'),
        ),
      );
  },

  async cancelPendingSchedulesBySourceOrder(
    tx: TenantTx,
    tenantId: TenantId,
    sourceOrderId: string,
    cancelledByOrderId: string,
  ): Promise<void> {
    await tx
      .update(subscriptionCreditSchedules)
      .set({ status: 'CANCELLED', cancelledByOrderId, updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.sourceOrderId, sourceOrderId),
          eq(subscriptionCreditSchedules.status, 'PENDING'),
        ),
      );
  },

  async restoreSchedulesCancelledByOrder(
    tx: TenantTx,
    tenantId: TenantId,
    cancelledByOrderId: string,
  ): Promise<void> {
    await tx
      .update(subscriptionCreditSchedules)
      .set({ status: 'PENDING', cancelledByOrderId: null, updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.cancelledByOrderId, cancelledByOrderId),
          eq(subscriptionCreditSchedules.status, 'CANCELLED'),
        ),
      );
  },

  async markScheduleGranted(
    tx: TenantTx,
    tenantId: TenantId,
    scheduleId: SubscriptionCreditScheduleId,
    creditLedgerId: string,
    grantedAt: Date,
  ): Promise<void> {
    await tx
      .update(subscriptionCreditSchedules)
      .set({ status: 'GRANTED', creditLedgerId, grantedAt, updatedAt: grantedAt })
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.id, scheduleId),
        ),
      );
  },

  async upsertRefundRecordInitiated(
    tx: TenantTx,
    tenantId: TenantId,
    input: UpsertRefundRecordInput,
  ): Promise<SubscriptionRefundRecordRow> {
    const existing = await tx
      .select()
      .from(subscriptionRefundRecords)
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1);
    if (existing[0]) return existing[0];

    const rows = await tx
      .insert(subscriptionRefundRecords)
      .values({
        id: IdFactory.subscriptionRefundRecord(),
        tenantId,
        orderId: input.orderId,
        idempotencyKey: input.idempotencyKey,
        refundMode: input.refundMode,
        targetLineItemIds: [...input.targetLineItemIds],
        amountMicros: input.amountMicros,
        reason: input.reason,
        calcSnapshot: input.calcSnapshot,
        rollbackStatus: 'PENDING',
        operatorUserId: input.operatorUserId,
      })
      .returning();
    return rows[0]!;
  },

  async findRefundRecordByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<SubscriptionRefundRecordRow | null> {
    const rows = await tx
      .select()
      .from(subscriptionRefundRecords)
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listRefundRecordsByOrder(
    tx: TenantTx,
    tenantId: TenantId,
    orderId: OrderId,
  ): Promise<SubscriptionRefundRecordRow[]> {
    return tx
      .select()
      .from(subscriptionRefundRecords)
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.orderId, orderId),
        ),
      )
      .orderBy(asc(subscriptionRefundRecords.createdAt));
  },

  /** 按租户查询近期商业退款记录（管理端租户详情展示，显式租户隔离） */
  async listRefundRecordsByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    limit = 20,
  ): Promise<SubscriptionRefundRecordRow[]> {
    return tx
      .select()
      .from(subscriptionRefundRecords)
      .where(eq(subscriptionRefundRecords.tenantId, tenantId))
      .orderBy(desc(subscriptionRefundRecords.createdAt))
      .limit(limit);
  },

  async bindRefundOrderId(
    tx: TenantTx,
    tenantId: TenantId,
    recordId: SubscriptionRefundRecordId,
    refundOrderId: RefundOrderId,
  ): Promise<void> {
    await tx
      .update(subscriptionRefundRecords)
      .set({ refundOrderId, updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.id, recordId),
        ),
      );
  },

  async updateRefundRecordStatus(
    tx: TenantTx,
    tenantId: TenantId,
    recordId: SubscriptionRefundRecordId,
    status: SubscriptionRefundRollbackStatus,
    extra?: { readonly refundOrderId?: RefundOrderId; readonly settledAt?: Date },
  ): Promise<void> {
    await tx
      .update(subscriptionRefundRecords)
      .set({
        rollbackStatus: status,
        ...(extra?.refundOrderId ? { refundOrderId: extra.refundOrderId } : {}),
        ...(extra?.settledAt ? { settledAt: extra.settledAt } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.id, recordId),
        ),
      );
  },

  async markRefundRecordFailedIfPending(
    tx: TenantTx,
    tenantId: TenantId,
    recordId: SubscriptionRefundRecordId,
  ): Promise<void> {
    await tx
      .update(subscriptionRefundRecords)
      .set({ rollbackStatus: 'FAILED', updatedAt: new Date() })
      .where(
        and(
          eq(subscriptionRefundRecords.tenantId, tenantId),
          eq(subscriptionRefundRecords.id, recordId),
          eq(subscriptionRefundRecords.rollbackStatus, 'PENDING'),
        ),
      );
  },

  // === 平台守护任务跨租户扫描方法（强制 *Platform 后缀） ===

  async listDueCreditScheduleTenantsPlatform(
    tx: PlatformTx,
    now: Date,
    limit = 200,
  ): Promise<Array<{ tenantId: TenantId; scheduleId: SubscriptionCreditScheduleId }>> {
    const rows = await tx
      .select({
        tenantId: subscriptionCreditSchedules.tenantId,
        scheduleId: subscriptionCreditSchedules.id,
      })
      .from(subscriptionCreditSchedules)
      .where(
        and(
          eq(subscriptionCreditSchedules.status, 'PENDING'),
          lte(subscriptionCreditSchedules.scheduledAt, now),
        ),
      )
      .orderBy(asc(subscriptionCreditSchedules.scheduledAt))
      .limit(limit);
    return rows.map((r) => ({
      tenantId: r.tenantId as TenantId,
      scheduleId: r.scheduleId as SubscriptionCreditScheduleId,
    }));
  },

  async listDueDowngradeTenantsPlatform(tx: PlatformTx, now: Date, limit = 200): Promise<TenantId[]> {
    const rows = await tx
      .select({ tenantId: subscriptions.tenantId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.status, 'PENDING_DOWNGRADE'),
          isNotNull(subscriptions.pendingEffectiveAt),
          lte(subscriptions.pendingEffectiveAt, now),
        ),
      )
      .limit(limit);
    return rows.map((r) => r.tenantId as TenantId);
  },

  async listDueLifecycleTenantsPlatform(
    tx: PlatformTx,
    now: Date,
    archiveCutoff: Date,
    limit = 200,
  ): Promise<TenantId[]> {
    const trialDue = await tx
      .select({ tenantId: subscriptions.tenantId })
      .from(subscriptions)
      .where(and(eq(subscriptions.status, 'TRIAL'), lte(subscriptions.currentPeriodEnd, now)))
      .limit(limit);
    const activeDue = await tx
      .select({ tenantId: subscriptions.tenantId })
      .from(subscriptions)
      .where(
        and(
          inArray(subscriptions.status, ['ACTIVE', 'PENDING_DOWNGRADE']),
          isNull(subscriptions.pendingEffectiveAt),
          lte(subscriptions.currentPeriodEnd, now),
        ),
      )
      .limit(limit);
    const graceDue = await tx
      .select({ tenantId: subscriptions.tenantId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.status, 'GRACE_PERIOD'),
          isNotNull(subscriptions.gracePeriodEnd),
          lte(subscriptions.gracePeriodEnd, now),
        ),
      )
      .limit(limit);
    const archiveDue = await tx
      .select({ tenantId: subscriptions.tenantId })
      .from(subscriptions)
      .where(
        and(
          eq(subscriptions.status, 'FROZEN_READONLY'),
          isNotNull(subscriptions.frozenAt),
          lte(subscriptions.frozenAt, archiveCutoff),
        ),
      )
      .limit(limit);
    const set = new Set<TenantId>();
    for (const r of [...trialDue, ...activeDue, ...graceDue, ...archiveDue]) {
      set.add(r.tenantId as TenantId);
    }
    return [...set];
  },

  /** 避免未使用的 ne 警告 */
  async listDueSchedulesForTenant(
    tx: TenantTx,
    tenantId: TenantId,
    now: Date,
  ): Promise<SubscriptionCreditScheduleRow[]> {
    return tx
      .select()
      .from(subscriptionCreditSchedules)
      .where(
        and(
          eq(subscriptionCreditSchedules.tenantId, tenantId),
          eq(subscriptionCreditSchedules.status, 'PENDING'),
          lte(subscriptionCreditSchedules.scheduledAt, now),
          ne(subscriptionCreditSchedules.grantPoints, 0),
        ),
      )
      .orderBy(asc(subscriptionCreditSchedules.scheduledAt), asc(subscriptionCreditSchedules.periodIndex));
  },
};
