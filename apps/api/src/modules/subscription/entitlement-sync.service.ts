import {
  PLAN_CATALOG,
  buildTenantEntitlementsSnapshot,
  mapSubscriptionToTenantStatus,
  resolveTenantQuota,
  type TenantEntitlementsSnapshot,
} from '@lingshu/billing';
import type { TenantTx } from '@lingshu/db';
import type { PlanCode, TenantId } from '@lingshu/shared';
import type { StoreSubscriptionPort } from '../store/store-query.port.js';
import type { TeamSubscriptionPort } from '../team/team-query.port.js';
import type { TenantEntitlementPort } from '../tenant/tenant-query.port.js';
import {
  extractPlanQuotaOverride,
  type AdminSubscriptionDetailView,
  type CurrentSubscriptionView,
  type SubscriptionEntity,
} from './domain/subscription.types.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface EntitlementSyncServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly tenantEntitlementPort: TenantEntitlementPort;
  readonly storeSubscriptionPort: StoreSubscriptionPort;
  readonly teamSubscriptionPort: TeamSubscriptionPort;
}

export type EntitlementSyncService = ReturnType<typeof createEntitlementSyncService>;

/** 优先读取订阅快照中的月赠能量点（兼容大客定制覆写），缺失时兜底取档位目录基线 */
function resolveMonthlyGrantPoints(
  planCode: PlanCode,
  planSnapshot?: Record<string, unknown> | null,
): number {
  const overrideVal = planSnapshot?.monthlyGrantPoints;
  if (typeof overrideVal === 'number' && Number.isInteger(overrideVal) && overrideVal >= 0) {
    return overrideVal;
  }
  return PLAN_CATALOG[planCode].monthlyGrantPoints;
}

/**
 * 984 租户权益中心与权威快照同步服务（FR-05）：
 * 任何订阅状态变更、人工定制覆写或降级切换后，必须在同一 PG 事务内原子刷新 tenants.status 与 entitlements_snapshot。
 */
export function createEntitlementSyncService(deps: EntitlementSyncServiceDeps) {
  async function syncInTx(
    tx: TenantTx,
    tenantId: TenantId,
    now: Date,
  ): Promise<TenantEntitlementsSnapshot> {
    const sub = await deps.subStore.findByTenant(tx, tenantId);
    const planCode = sub?.planCode ?? 'TRIAL';
    const subscriptionStatus = sub?.status ?? 'INACTIVE';

    const snapshot = buildTenantEntitlementsSnapshot({
      planCode,
      subscriptionStatus,
      planQuotaOverride: extractPlanQuotaOverride(sub?.planSnapshot),
      now,
    });

    await deps.tenantEntitlementPort.updateTenantStatusAndEntitlements(tx, tenantId, {
      status: mapSubscriptionToTenantStatus(subscriptionStatus),
      entitlementsSnapshot: snapshot as unknown as Record<string, unknown>,
    });

    return snapshot;
  }

  async function buildBaseSubscriptionViewInTx(
    tx: TenantTx,
    tenantId: TenantId,
    now: Date,
  ): Promise<{ readonly sub: SubscriptionEntity | null; readonly view: CurrentSubscriptionView }> {
    const sub = await deps.subStore.findByTenant(tx, tenantId);
    const pendingSchedules = sub
      ? await deps.subStore.listPendingCreditSchedules(tx, tenantId, sub.id)
      : [];
    const activeStores = await deps.storeSubscriptionPort.countActiveStores(tenantId, tx);
    const activeSubAccounts = await deps.teamSubscriptionPort.countActiveSubAccounts(tenantId, tx);

    const planCode = sub?.planCode ?? 'TRIAL';
    const subscriptionStatus = sub?.status ?? 'INACTIVE';
    const snapshot = buildTenantEntitlementsSnapshot({
      planCode,
      subscriptionStatus,
      planQuotaOverride: extractPlanQuotaOverride(sub?.planSnapshot),
      now,
    });
    const quota = resolveTenantQuota(snapshot as unknown as Record<string, unknown>);

    const view: CurrentSubscriptionView = {
      subscription: {
        id: sub?.id ?? null,
        status: subscriptionStatus,
        planCode,
        billingCycle: sub?.billingCycle ?? 'MONTHLY',
        skuCode: sub?.skuCode ?? null,
        skuVersion: sub?.skuVersion ?? null,
        currentPeriodStart: sub ? sub.currentPeriodStart.toISOString() : null,
        currentPeriodEnd: sub ? sub.currentPeriodEnd.toISOString() : null,
        gracePeriodEnd: sub?.gracePeriodEnd ? sub.gracePeriodEnd.toISOString() : null,
        frozenAt: sub?.frozenAt ? sub.frozenAt.toISOString() : null,
        pendingPlanCode: sub?.pendingPlanCode ?? null,
        pendingEffectiveAt: sub?.pendingEffectiveAt ? sub.pendingEffectiveAt.toISOString() : null,
        pendingBillingCycle: sub?.pendingBillingCycle ?? null,
        hasEverSubscribedFormal: sub?.hasEverSubscribedFormal ?? false,
      },
      quota,
      enabledAgents: snapshot.enabledAgents,
      monthlyGrantPoints: resolveMonthlyGrantPoints(planCode, sub?.planSnapshot),
      usage: {
        activeStores,
        activeSubAccounts,
      },
      nextCreditGrantAt: pendingSchedules[0]?.scheduledAt.toISOString() ?? null,
      pendingCreditScheduleCount: pendingSchedules.length,
    };

    return { sub, view };
  }

  async function getCurrentSubscriptionView(
    tenantId: TenantId,
    now: Date = new Date(),
  ): Promise<CurrentSubscriptionView> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const { view } = await buildBaseSubscriptionViewInTx(tx, tenantId, now);
      return view;
    });
  }

  /** 管理端租户订阅详情扩展视图：同事务补充大客定制标识、合同实收、发分排期与商业退款记录 */
  async function getAdminSubscriptionDetailView(
    tenantId: TenantId,
    now: Date = new Date(),
  ): Promise<AdminSubscriptionDetailView> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const { sub, view } = await buildBaseSubscriptionViewInTx(tx, tenantId, now);
      const [schedules, refunds] = await Promise.all([
        sub ? deps.subStore.listCreditSchedules(tx, tenantId, sub.id, 24) : Promise.resolve([]),
        deps.subStore.listRefundRecords(tx, tenantId, 20),
      ]);

      return {
        ...view,
        isCustomOverride: Boolean(sub?.planSnapshot?._isCustomOverride),
        currentPeriodPaidMicros: sub?.currentPeriodPaidMicros ?? null,
        creditSchedules: schedules.map((item) => ({
          id: item.id,
          sourceOrderId: item.sourceOrderId,
          periodIndex: item.periodIndex,
          grantType: item.grantType,
          grantPoints: item.grantPoints,
          scheduledAt: item.scheduledAt.toISOString(),
          bucketExpiresAt: item.bucketExpiresAt.toISOString(),
          status: item.status,
          grantedAt: item.grantedAt ? item.grantedAt.toISOString() : null,
        })),
        refundRecords: refunds.map((rec) => ({
          id: rec.id,
          orderId: rec.orderId,
          refundOrderId: rec.refundOrderId,
          refundMode: rec.refundMode,
          amountMicros: rec.amountMicros,
          reason: rec.reason,
          rollbackStatus: rec.rollbackStatus,
          settledAt: rec.settledAt ? rec.settledAt.toISOString() : null,
          createdAt: rec.createdAt.toISOString(),
        })),
      };
    });
  }

  return {
    syncInTx,
    getCurrentSubscriptionView,
    getAdminSubscriptionDetailView,
  };
}
