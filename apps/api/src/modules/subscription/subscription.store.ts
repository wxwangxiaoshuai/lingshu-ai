import type { AddonQuotaDelta } from '@lingshu/billing';
import {
  auditRepository,
  subscriptionRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type CreateAddonInput,
  type CreateCreditScheduleInput,
  type LingShuDb,
  type SubscriptionAddonRow,
  type SubscriptionCreditScheduleRow,
  type SubscriptionRefundRecordRow,
  type SubscriptionRow,
  type TenantTx,
  type UpdateSubscriptionFields,
  type UpsertRefundRecordInput,
} from '@lingshu/db';
import {
  type OrderId,
  type RefundOrderId,
  type SubscriptionAddonId,
  type SubscriptionAddonStatus,
  type SubscriptionCreditScheduleId,
  type SubscriptionId,
  type SubscriptionRefundRecordId,
  type SubscriptionRefundRollbackStatus,
  type TenantId,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type {
  SubscriptionAddonEntity,
  SubscriptionCreditScheduleEntity,
  SubscriptionEntity,
  SubscriptionRefundRecordEntity,
} from './domain/subscription.types.js';

function mapSubscription(row: SubscriptionRow): SubscriptionEntity {
  return {
    id: row.id as SubscriptionId,
    tenantId: row.tenantId as TenantId,
    planCode: row.planCode,
    billingCycle: row.billingCycle,
    status: row.status,
    skuCode: row.skuCode,
    skuVersion: row.skuVersion,
    planSnapshot: row.planSnapshot ?? {},
    pendingPlanCode: row.pendingPlanCode,
    pendingEffectiveAt: row.pendingEffectiveAt,
    pendingBillingCycle: row.pendingBillingCycle,
    pendingPlanSnapshot: row.pendingPlanSnapshot ?? null,
    pendingOrderId: row.pendingOrderId,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    gracePeriodEnd: row.gracePeriodEnd,
    frozenAt: row.frozenAt,
    lastOrderId: row.lastOrderId,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapAddon(row: SubscriptionAddonRow): SubscriptionAddonEntity {
  return {
    id: row.id as SubscriptionAddonId,
    tenantId: row.tenantId as TenantId,
    subscriptionId: row.subscriptionId as SubscriptionId,
    addonCode: row.addonCode,
    skuCode: row.skuCode,
    skuVersion: row.skuVersion,
    quantity: row.quantity,
    unitPriceMicros: Number(row.unitPriceMicros),
    status: row.status,
    sourceOrderId: row.sourceOrderId,
    quotaSnapshot: (row.quotaSnapshot ?? {}) as AddonQuotaDelta,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapSchedule(row: SubscriptionCreditScheduleRow): SubscriptionCreditScheduleEntity {
  return {
    id: row.id as SubscriptionCreditScheduleId,
    tenantId: row.tenantId as TenantId,
    subscriptionId: row.subscriptionId as SubscriptionId,
    sourceOrderId: row.sourceOrderId,
    periodIndex: row.periodIndex,
    grantType: row.grantType,
    grantPoints: Number(row.grantPoints),
    scheduledAt: row.scheduledAt,
    bucketExpiresAt: row.bucketExpiresAt,
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    cancelledByOrderId: row.cancelledByOrderId,
    creditLedgerId: row.creditLedgerId,
    grantedAt: row.grantedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapRefundRecord(row: SubscriptionRefundRecordRow): SubscriptionRefundRecordEntity {
  return {
    id: row.id as SubscriptionRefundRecordId,
    tenantId: row.tenantId as TenantId,
    orderId: row.orderId as OrderId,
    refundOrderId: (row.refundOrderId as RefundOrderId | null) ?? null,
    idempotencyKey: row.idempotencyKey,
    refundMode: row.refundMode,
    targetLineItemIds: row.targetLineItemIds ?? [],
    amountMicros: Number(row.amountMicros),
    reason: row.reason,
    calcSnapshot: row.calcSnapshot ?? {},
    rollbackStatus: row.rollbackStatus,
    operatorUserId: row.operatorUserId as UserId,
    settledAt: row.settledAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export type SubscriptionStore = ReturnType<typeof createPgSubscriptionStore>;

/**
 * 984 订阅域 PG 数据存储适配层：
 * 所有租户侧方法显式要求 tenantId: TenantId，跨租户守护任务扫描一律后缀 Platform。
 */
export function createPgSubscriptionStore(db: LingShuDb) {
  return {
    runInTenantTx<T>(tenantId: TenantId, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
      return withTenantTransaction(db, tenantId, fn);
    },

    runInPlatformTx<T>(fn: (tx: TenantTx) => Promise<T>): Promise<T> {
      return withPlatformAdminTransaction(db, fn);
    },

    async findByTenant(tx: TenantTx, tenantId: TenantId): Promise<SubscriptionEntity | null> {
      const row = await subscriptionRepository.findByTenant(tx, tenantId);
      return row ? mapSubscription(row) : null;
    },

    async ensureAndLockSubscription(
      tx: TenantTx,
      tenantId: TenantId,
      anchorTime: Date,
    ): Promise<SubscriptionEntity> {
      const row = await subscriptionRepository.ensureAndLockByTenant(tx, tenantId, anchorTime);
      return mapSubscription(row);
    },

    async updateSubscription(
      tx: TenantTx,
      tenantId: TenantId,
      fields: UpdateSubscriptionFields,
    ): Promise<SubscriptionEntity> {
      const row = await subscriptionRepository.updateByTenant(tx, tenantId, fields);
      return mapSubscription(row);
    },

    async listActiveAddons(tx: TenantTx, tenantId: TenantId, now: Date): Promise<SubscriptionAddonEntity[]> {
      const rows = await subscriptionRepository.listActiveAddons(tx, tenantId, now);
      return rows.map(mapAddon);
    },

    async listAddonsBySourceOrder(
      tx: TenantTx,
      tenantId: TenantId,
      sourceOrderId: string,
    ): Promise<SubscriptionAddonEntity[]> {
      const rows = await subscriptionRepository.listAddonsBySourceOrder(tx, tenantId, sourceOrderId);
      return rows.map(mapAddon);
    },

    async insertAddon(
      tx: TenantTx,
      tenantId: TenantId,
      input: CreateAddonInput,
    ): Promise<SubscriptionAddonEntity> {
      const row = await subscriptionRepository.insertAddon(tx, tenantId, input);
      return mapAddon(row);
    },

    updateAddonsExpiresAt(
      tx: TenantTx,
      tenantId: TenantId,
      addonIds: readonly SubscriptionAddonId[],
      expiresAt: Date,
    ): Promise<void> {
      return subscriptionRepository.updateAddonsExpiresAt(tx, tenantId, addonIds, expiresAt);
    },

    updateAddonsStatus(
      tx: TenantTx,
      tenantId: TenantId,
      addonIds: readonly SubscriptionAddonId[],
      status: SubscriptionAddonStatus,
      revokedAt?: Date,
    ): Promise<void> {
      return subscriptionRepository.updateAddonsStatus(tx, tenantId, addonIds, status, revokedAt);
    },

    async expireDueAddons(tx: TenantTx, tenantId: TenantId, now: Date): Promise<SubscriptionAddonEntity[]> {
      const rows = await subscriptionRepository.expireDueAddons(tx, tenantId, now);
      return rows.map(mapAddon);
    },

    insertCreditSchedulesIdempotent(
      tx: TenantTx,
      tenantId: TenantId,
      items: readonly CreateCreditScheduleInput[],
    ): Promise<void> {
      return subscriptionRepository.insertCreditSchedulesIdempotent(tx, tenantId, items);
    },

    async listPendingCreditSchedules(
      tx: TenantTx,
      tenantId: TenantId,
      subscriptionId: SubscriptionId,
    ): Promise<SubscriptionCreditScheduleEntity[]> {
      const rows = await subscriptionRepository.listPendingCreditSchedules(tx, tenantId, subscriptionId);
      return rows.map(mapSchedule);
    },

    async listDueSchedulesForTenant(
      tx: TenantTx,
      tenantId: TenantId,
      now: Date,
    ): Promise<SubscriptionCreditScheduleEntity[]> {
      const rows = await subscriptionRepository.listDueSchedulesForTenant(tx, tenantId, now);
      return rows.map(mapSchedule);
    },

    updatePendingMonthlyGrantPoints(
      tx: TenantTx,
      tenantId: TenantId,
      subscriptionId: SubscriptionId,
      grantPoints: number,
    ): Promise<void> {
      return subscriptionRepository.updatePendingMonthlyGrantPoints(tx, tenantId, subscriptionId, grantPoints);
    },

    cancelPendingSchedulesBySubscription(
      tx: TenantTx,
      tenantId: TenantId,
      subscriptionId: SubscriptionId,
      cancelledByOrderId: string,
    ): Promise<void> {
      return subscriptionRepository.cancelPendingSchedulesBySubscription(
        tx,
        tenantId,
        subscriptionId,
        cancelledByOrderId,
      );
    },

    cancelPendingSchedulesBySourceOrder(
      tx: TenantTx,
      tenantId: TenantId,
      sourceOrderId: string,
      cancelledByOrderId: string,
    ): Promise<void> {
      return subscriptionRepository.cancelPendingSchedulesBySourceOrder(
        tx,
        tenantId,
        sourceOrderId,
        cancelledByOrderId,
      );
    },

    restoreSchedulesCancelledByOrder(
      tx: TenantTx,
      tenantId: TenantId,
      cancelledByOrderId: string,
    ): Promise<void> {
      return subscriptionRepository.restoreSchedulesCancelledByOrder(tx, tenantId, cancelledByOrderId);
    },

    markScheduleGranted(
      tx: TenantTx,
      tenantId: TenantId,
      scheduleId: SubscriptionCreditScheduleId,
      creditLedgerId: string,
      grantedAt: Date,
    ): Promise<void> {
      return subscriptionRepository.markScheduleGranted(tx, tenantId, scheduleId, creditLedgerId, grantedAt);
    },

    async upsertRefundRecordInitiated(
      tenantId: TenantId,
      input: UpsertRefundRecordInput,
    ): Promise<SubscriptionRefundRecordEntity> {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const row = await subscriptionRepository.upsertRefundRecordInitiated(tx, tenantId, input);
        return mapRefundRecord(row);
      });
    },

    async findRefundRecordByIdempotencyKey(
      tx: TenantTx,
      tenantId: TenantId,
      idempotencyKey: string,
    ): Promise<SubscriptionRefundRecordEntity | null> {
      const row = await subscriptionRepository.findRefundRecordByIdempotencyKey(tx, tenantId, idempotencyKey);
      return row ? mapRefundRecord(row) : null;
    },

    async listRefundRecordsByOrder(
      tenantId: TenantId,
      orderId: OrderId,
      tx?: TenantTx,
    ): Promise<SubscriptionRefundRecordEntity[]> {
      const run = async (curTx: TenantTx) => {
        const rows = await subscriptionRepository.listRefundRecordsByOrder(curTx, tenantId, orderId);
        return rows.map(mapRefundRecord);
      };
      return tx ? run(tx) : withTenantTransaction(db, tenantId, run);
    },

    async bindRefundOrderId(
      tenantId: TenantId,
      recordId: SubscriptionRefundRecordId,
      refundOrderId: RefundOrderId,
    ): Promise<void> {
      await withTenantTransaction(db, tenantId, (tx) =>
        subscriptionRepository.bindRefundOrderId(tx, tenantId, recordId, refundOrderId),
      );
    },

    updateRefundRecordStatus(
      tx: TenantTx,
      tenantId: TenantId,
      recordId: SubscriptionRefundRecordId,
      status: SubscriptionRefundRollbackStatus,
      extra?: { readonly refundOrderId?: RefundOrderId; readonly settledAt?: Date },
    ): Promise<void> {
      return subscriptionRepository.updateRefundRecordStatus(tx, tenantId, recordId, status, extra);
    },

    async markRefundRecordFailedIfPending(
      tenantId: TenantId,
      recordId: SubscriptionRefundRecordId,
    ): Promise<void> {
      await withTenantTransaction(db, tenantId, (tx) =>
        subscriptionRepository.markRefundRecordFailedIfPending(tx, tenantId, recordId),
      );
    },

    async appendAudit(
      tx: TenantTx,
      input: {
        readonly tenantId: TenantId;
        readonly actorUserId: UserId;
        readonly action: string;
        readonly targetType: string;
        readonly targetId: string;
        readonly traceId: TraceId;
        readonly beforeSnapshot?: Record<string, unknown>;
        readonly afterSnapshot?: Record<string, unknown>;
      },
    ): Promise<void> {
      await auditRepository.append(tx, {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        traceId: input.traceId,
        beforeSnapshot: input.beforeSnapshot,
        afterSnapshot: input.afterSnapshot,
      });
    },

    listDueCreditScheduleTenantsPlatform(now: Date, limit = 200) {
      return withPlatformAdminTransaction(db, (tx) =>
        subscriptionRepository.listDueCreditScheduleTenantsPlatform(tx, now, limit),
      );
    },

    listDueDowngradeTenantsPlatform(now: Date, limit = 200) {
      return withPlatformAdminTransaction(db, (tx) =>
        subscriptionRepository.listDueDowngradeTenantsPlatform(tx, now, limit),
      );
    },

    listDueLifecycleTenantsPlatform(now: Date, archiveCutoff: Date, limit = 200) {
      return withPlatformAdminTransaction(db, (tx) =>
        subscriptionRepository.listDueLifecycleTenantsPlatform(tx, now, archiveCutoff, limit),
      );
    },
  };
}
