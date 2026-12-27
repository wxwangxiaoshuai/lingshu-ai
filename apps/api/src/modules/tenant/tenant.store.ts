import { resolveTenantQuota } from '@lingshu/billing';
import {
  auditRepository,
  quotaPlatform,
  authRepository,
  storeRepository,
  tenantRepository,
  userRepository,
  withPlatformAdminTransaction,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  AppError,
  type StoreId,
  type TenantId,
  type TenantIndustry,
  type TenantSubIndustry,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type {
  AuthIdentityStore,
  AuthIdentityTenant,
  AuthIdentityUser,
} from '../../infra/session/auth-identity.js';
import type {
  TenantDetailRecord,
  TenantFreezeResult,
  TenantListFilter,
  TenantSummaryRecord,
} from './domain/tenant.types.js';

export interface TenantStorePort {
  listTenantsFiltered(
    filter: TenantListFilter,
  ): Promise<{ items: readonly TenantSummaryRecord[]; total: number }>;
  getTenantDetail(tenantId: TenantId): Promise<TenantDetailRecord>;
  freezeTenantWithAudit(input: {
    tenantId: TenantId;
    actorUserId: UserId;
    traceId: TraceId;
    clientIp?: string | null;
    reason: string;
  }): Promise<TenantFreezeResult>;
  unfreezeTenantWithAudit(input: {
    tenantId: TenantId;
    actorUserId: UserId;
    traceId: TraceId;
    clientIp?: string | null;
    reason: string;
  }): Promise<TenantFreezeResult['tenant']>;
  countActiveTenants(): Promise<number>;
  readTenantName(
    tenantId: TenantId,
    forUpdate: boolean,
    tx?: TenantTx,
  ): Promise<string>;
  existsTenantByName(companyName: string): Promise<boolean>;
  provisionMerchantTenant(input: {
    mobile: string;
    passwordHash: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
    subIndustry?: TenantSubIndustry | null;
    entitlementsSnapshot?: Record<string, unknown>;
  }): Promise<{
    tenant: AuthIdentityTenant;
    store: AuthIdentityStore;
    user: AuthIdentityUser;
  }>;
}

export function createPgTenantStore(db: LingShuDb): TenantStorePort {
  return {
    async listTenantsFiltered(filter) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const { items: rows, total } = await tenantRepository.listPagedFiltered(tx, { ...filter, searchDirectory: true });
        const ids = rows.map((r) => r.id as TenantId);
        const statsMap = await tenantRepository.listTenantStats(tx, ids);

        const items: TenantSummaryRecord[] = rows.map((t) => {
          const st = statsMap.get(t.id);
          return {
            id: t.id as TenantId,
            name: t.name,
            industry: t.industry,
            status: t.status,
            isFrozen: t.isFrozen,
            frozenAt: t.frozenAt,
            frozenReason: t.frozenReason,
            ownerMobile: st?.ownerMobile ?? null,
            quota: resolveTenantQuota(t.entitlementsSnapshot),
            storeCount: st?.storeCount ?? 0,
            memberCount: st?.memberCount ?? 0,
            telecomBalanceMicros: st?.telecomMicros ?? 0,
            createdAt: t.createdAt,
          };
        });
        return { items, total };
      });
    },

    async getTenantDetail(tenantId) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const tenant = await tenantRepository.findById(tx, tenantId);
        if (!tenant || tenant.id === 'tn_platform') {
          throw AppError.notFound('目标租户不存在');
        }
        const [storeRows, userRows, telecomMicros, assetBytes] = await Promise.all([
          storeRepository.listByTenant(tx, tenantId),
          userRepository.listByTenant(tx, tenantId),
          tenantRepository.getTelecomBalance(tx, tenantId),
          quotaPlatform(tx,tenantId),
        ]);
        const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
        const storeMap = new Map(storeRows.map((s) => [s.id, s]));
        return {
          tenant: {
            id: tenant.id as TenantId,
            name: tenant.name,
            industry: tenant.industry,
            status: tenant.status,
            isFrozen: tenant.isFrozen,
            frozenAt: tenant.frozenAt,
            frozenReason: tenant.frozenReason,
            createdAt: tenant.createdAt,
          },
          quota,
          usage: {
            assetCapacity:{usedBytes:Number(assetBytes),quotaBytes:quota.freeStorageGb*1024**3},
            activeStoreCount: storeRows.filter((s) => s.status === 'ACTIVE').length,
            totalStoreCount: storeRows.length,
            activeSubAccountCount: userRows.filter(
              (u) => u.status === 'ACTIVE' && (u.role === 'store_manager' || u.role === 'store_operator'),
            ).length,
            totalMemberCount: userRows.length,
          },
          telecomMicros,
          stores: storeRows.map((s) => ({
            id: s.id as StoreId,
            name: s.name,
            city: s.city,
            address: s.address,
            status: s.status,
            createdAt: s.createdAt,
          })),
          members: userRows.map((u) => ({
            id: u.id as UserId,
            displayName: u.displayName,
            mobile: u.mobile,
            role: u.role,
            storeId: (u.storeId as StoreId | null) ?? null,
            storeName: u.role === 'tenant_owner' ? '全部门店' : u.storeId ? storeMap.get(u.storeId)?.name ?? null : null,
            status: u.status,
            createdAt: u.createdAt,
          })),
        };
      });
    },

    async freezeTenantWithAudit(input) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, input.tenantId);
        if (!tenant) throw AppError.notFound('目标租户不存在');
        if (tenant.status === 'ARCHIVED') throw AppError.conflict('已归档租户不可执行风控冻结');
        if (tenant.isFrozen) throw AppError.conflict('该租户已处于风控冻结状态');

        const now = new Date();
        const beforeSnapshot = {
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt?.toISOString() ?? null,
          frozenReason: tenant.frozenReason,
        };
        const updated =
          (await tenantRepository.updateFreezeState(tx, input.tenantId, {
            isFrozen: true,
            frozenAt: now,
            frozenReason: input.reason,
          })) ?? tenant;

        await auditRepository.append(tx, {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          action: 'tenant.freeze',
          targetType: 'tenant',
          targetId: input.tenantId,
          traceId: input.traceId,
          clientIp: input.clientIp ?? null,
          beforeSnapshot,
          afterSnapshot: {
            status: updated.status,
            isFrozen: updated.isFrozen,
            frozenAt: updated.frozenAt?.toISOString() ?? null,
            frozenReason: updated.frozenReason,
            reason: input.reason,
          },
        });
        const userRows = await userRepository.listByTenant(tx, input.tenantId);
        return {
          tenant: {
            id: updated.id as TenantId,
            status: updated.status,
            isFrozen: updated.isFrozen,
            frozenAt: updated.frozenAt,
            frozenReason: updated.frozenReason,
          },
          userIds: userRows.map((u) => u.id as UserId),
        };
      });
    },

    async unfreezeTenantWithAudit(input) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, input.tenantId);
        if (!tenant) throw AppError.notFound('目标租户不存在');
        if (tenant.status === 'ARCHIVED') throw AppError.conflict('已归档租户不可执行解冻操作');
        if (!tenant.isFrozen) throw AppError.conflict('该租户当前未处于风控冻结状态');

        const beforeSnapshot = {
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt?.toISOString() ?? null,
          frozenReason: tenant.frozenReason,
        };
        const updated =
          (await tenantRepository.updateFreezeState(tx, input.tenantId, {
            isFrozen: false,
            frozenAt: null,
            frozenReason: null,
          })) ?? tenant;

        await auditRepository.append(tx, {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          action: 'tenant.unfreeze',
          targetType: 'tenant',
          targetId: input.tenantId,
          traceId: input.traceId,
          clientIp: input.clientIp ?? null,
          beforeSnapshot,
          afterSnapshot: {
            status: updated.status,
            isFrozen: updated.isFrozen,
            frozenAt: null,
            frozenReason: null,
            reason: input.reason,
          },
        });
        return {
          id: updated.id as TenantId,
          status: updated.status,
          isFrozen: updated.isFrozen,
          frozenAt: updated.frozenAt,
          frozenReason: updated.frozenReason,
        };
      });
    },

    async countActiveTenants() {
      return withPlatformAdminTransaction(db, async (tx) => tenantRepository.countActive(tx));
    },

    async readTenantName(tenantId, forUpdate, tx) {
      const exec = async (curTx: TenantTx) => {
        const tenant = forUpdate
          ? await tenantRepository.findByIdForUpdate(curTx, tenantId)
          : await tenantRepository.findById(curTx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        return tenant.name;
      };
      if (tx) return exec(tx);
      return withTenantTransaction(db, tenantId, exec);
    },

    existsTenantByName: (companyName) => authRepository.existsTenantByName(db, companyName),

    async provisionMerchantTenant(input) {
      const res = await authRepository.registerMerchantAtomic(db, input);
      return {
        tenant: {
          ...res.tenant,
          id: res.tenant.id as TenantId,
          entitlementsSnapshot: res.tenant.entitlementsSnapshot ?? {},
        },
        store: {
          ...res.store,
          id: res.store.id as StoreId,
          tenantId: res.store.tenantId as TenantId,
        },
        user: {
          ...res.user,
          id: res.user.id as UserId,
          tenantId: res.user.tenantId as TenantId,
          storeId: (res.user.storeId as StoreId | null) ?? null,
        },
      };
    },
  };
}
