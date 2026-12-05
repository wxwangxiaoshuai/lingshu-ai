import {
  buildTenantEntitlementsSnapshot,
  mapSubscriptionToTenantStatus,
  resolveTenantQuota,
  type TenantEntitlementsSnapshot,
} from '@lingshu/billing';
import type { TenantTx } from '@lingshu/db';
import type { TenantId } from '@lingshu/shared';
import type { StoreSubscriptionPort } from '../store/store-query.port.js';
import type { TeamSubscriptionPort } from '../team/team-query.port.js';
import type { TenantEntitlementPort } from '../tenant/tenant-query.port.js';
import {
  extractPlanQuotaOverride,
  type CurrentSubscriptionView,
} from './domain/subscription.types.js';
import type { SubscriptionStore } from './subscription.store.js';

export interface EntitlementSyncServiceDeps {
  readonly subStore: SubscriptionStore;
  readonly tenantEntitlementPort: TenantEntitlementPort;
  readonly storeSubscriptionPort: StoreSubscriptionPort;
  readonly teamSubscriptionPort: TeamSubscriptionPort;
}

export type EntitlementSyncService = ReturnType<typeof createEntitlementSyncService>;

/**
 * 984 租户权益中心与权威快照同步服务（FR-09 / FR-10）：
 * 任何订阅状态变更、Add-on 增购/过期/撤销后，必须在同一 PG 事务内原子刷新 tenants.status 与 entitlements_snapshot。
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
    const activeAddons = await deps.subStore.listActiveAddons(tx, tenantId, now);

    const snapshot = buildTenantEntitlementsSnapshot({
      planCode,
      subscriptionStatus,
      planQuotaOverride: extractPlanQuotaOverride(sub?.planSnapshot),
      activeAddons: activeAddons.map((a) => ({ quantity: a.quantity, quotaSnapshot: a.quotaSnapshot })),
      now,
    });

    await deps.tenantEntitlementPort.updateTenantStatusAndEntitlements(tx, tenantId, {
      status: mapSubscriptionToTenantStatus(subscriptionStatus),
      entitlementsSnapshot: snapshot as unknown as Record<string, unknown>,
    });

    return snapshot;
  }

  async function getCurrentSubscriptionView(
    tenantId: TenantId,
    now: Date = new Date(),
  ): Promise<CurrentSubscriptionView> {
    return deps.subStore.runInTenantTx(tenantId, async (tx) => {
      const sub = await deps.subStore.findByTenant(tx, tenantId);
      const activeAddons = await deps.subStore.listActiveAddons(tx, tenantId, now);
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
        activeAddons: activeAddons.map((a) => ({ quantity: a.quantity, quotaSnapshot: a.quotaSnapshot })),
        now,
      });
      const quota = resolveTenantQuota(snapshot as unknown as Record<string, unknown>);

      return {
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
        },
        activeAddons: activeAddons.map((a) => ({
          id: a.id,
          addonCode: a.addonCode,
          skuCode: a.skuCode,
          skuVersion: a.skuVersion,
          quantity: a.quantity,
          unitPriceMicros: a.unitPriceMicros,
          quotaSnapshot: a.quotaSnapshot,
          expiresAt: a.expiresAt.toISOString(),
        })),
        quota,
        usage: {
          activeStores,
          activeSubAccounts,
        },
        nextCreditGrantAt: pendingSchedules[0]?.scheduledAt.toISOString() ?? null,
        pendingCreditScheduleCount: pendingSchedules.length,
      };
    });
  }

  return {
    syncInTx,
    getCurrentSubscriptionView,
  };
}
