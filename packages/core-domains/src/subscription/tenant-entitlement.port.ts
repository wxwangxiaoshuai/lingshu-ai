import {
  buildTenantEntitlementsSnapshot,
  mapSubscriptionToTenantStatus,
  type TenantEntitlementsSnapshot,
} from '@lingshu/billing';
import {
  tenantRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { AppError, type TenantId, type TenantStatus } from '@lingshu/shared';
import { extractPlanQuotaOverride } from './domain/subscription.types.js';
import type { SubscriptionStore } from './subscription.store.js';

/** 订阅域消费的租户权益与基础事实窄端口（显式 tenantId 过滤，严禁跨表直查 tenants） */
export interface TenantEntitlementPort {
  getTenantRegisteredAt(tenantId: TenantId, tx?: TenantTx): Promise<{
    readonly registeredAt: Date;
    readonly kybApproved: boolean;
  }>;
  updateTenantStatusAndEntitlements(
    tx: TenantTx,
    tenantId: TenantId,
    input: { readonly status: TenantStatus; readonly entitlementsSnapshot: Record<string, unknown> },
  ): Promise<void>;
}

export function createPgTenantEntitlementPort(db: LingShuDb): TenantEntitlementPort {
  return {
    async getTenantRegisteredAt(tenantId, tx) {
      const exec = async (curTx: TenantTx) => {
        const tenant = await tenantRepository.findById(curTx, tenantId);
        if (!tenant) {
          throw AppError.of({ code: 'TENANT_NOT_FOUND', httpStatus: 404, message: '目标租户不存在' });
        }
        return {
          registeredAt: tenant.createdAt,
          kybApproved: tenant.kybStatus === 'APPROVED',
        };
      };
      return tx ? exec(tx) : withTenantTransaction(db, tenantId, exec);
    },

    async updateTenantStatusAndEntitlements(tx, tenantId, input) {
      await tenantRepository.updateStatusAndEntitlements(tx, tenantId, input);
    },
  };
}

/** 供订阅生命周期守护任务与 API 权益同步服务共用的最小事务同步接口 */
export interface EntitlementSyncTxPort {
  syncInTx(tx: TenantTx, tenantId: TenantId, now: Date): Promise<TenantEntitlementsSnapshot>;
}

/** 在同一 PG 事务内原子刷新 tenants.status 与 entitlements_snapshot */
export async function syncTenantEntitlementsInTx(
  deps: {
    readonly subStore: SubscriptionStore;
    readonly tenantEntitlementPort: TenantEntitlementPort;
  },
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

export function createTenantEntitlementSyncer(deps: {
  readonly subStore: SubscriptionStore;
  readonly tenantEntitlementPort: TenantEntitlementPort;
}): EntitlementSyncTxPort {
  return {
    syncInTx(tx, tenantId, now) {
      return syncTenantEntitlementsInTx(deps, tx, tenantId, now);
    },
  };
}
