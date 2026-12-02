import { resolveTenantQuota, type ResolvedTenantQuota } from '@lingshu/billing';
import {
  auditRepository,
  storeRepository,
  tenantRepository,
  userRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  type StoreId,
  type StoreStatus,
  type TenantId,
  type TenantIndustry,
  type TenantStatus,
  type TraceId,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../../infra/in-memory-db.js';

export interface AdminTenantSummaryRecord {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: Date | null;
  readonly frozenReason: string | null;
  readonly ownerMobile: string | null;
  readonly quota: ResolvedTenantQuota;
  readonly storeCount: number;
  readonly memberCount: number;
  readonly creditBalance: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt: Date;
}

export interface AdminTenantDetailRecord {
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: Date | null;
    readonly frozenReason: string | null;
    readonly createdAt: Date;
  };
  readonly quota: ResolvedTenantQuota;
  readonly usage: {
    readonly activeStoreCount: number;
    readonly totalStoreCount: number;
    readonly activeSubAccountCount: number;
    readonly totalMemberCount: number;
  };
  readonly balances: {
    readonly creditPoints: number;
    readonly telecomMicros: number;
  };
  readonly stores: readonly {
    readonly id: StoreId;
    readonly name: string;
    readonly city: string;
    readonly address: string;
    readonly status: StoreStatus;
    readonly createdAt: Date;
  }[];
  readonly members: readonly {
    readonly id: UserId;
    readonly displayName: string;
    readonly mobile: string;
    readonly role: UserRole;
    readonly storeId: StoreId | null;
    readonly storeName: string | null;
    readonly status: UserStatus;
    readonly createdAt: Date;
  }[];
}

export interface AdminTenantListFilter {
  readonly page: number;
  readonly pageSize: number;
  readonly keyword?: string;
  readonly status?: TenantStatus;
  readonly isFrozen?: boolean;
  readonly industry?: TenantIndustry;
}

export interface AdminFreezeResult {
  readonly tenant: {
    readonly id: TenantId;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: Date | null;
    readonly frozenReason: string | null;
  };
  readonly userIds: readonly UserId[];
}

export interface AdminTenantDataStorePort {
  listTenantsFiltered(
    filter: AdminTenantListFilter,
  ): Promise<{ items: readonly AdminTenantSummaryRecord[]; total: number }>;
  getTenantDetail(tenantId: TenantId): Promise<AdminTenantDetailRecord>;
  freezeTenantWithAudit(input: {
    tenantId: TenantId;
    actorUserId: UserId;
    traceId: TraceId;
    reason: string;
  }): Promise<AdminFreezeResult>;
  unfreezeTenantWithAudit(input: {
    tenantId: TenantId;
    actorUserId: UserId;
    traceId: TraceId;
    reason: string;
  }): Promise<AdminFreezeResult['tenant']>;
  countActiveTenants(): Promise<number>;
}

export function createPgAdminTenantDataStore(db: LingShuDb): AdminTenantDataStorePort {
  return {
    async listTenantsFiltered(filter) {
      return withPlatformAdminTransaction(db, async (tx) => {
        const { items: rows, total } = await tenantRepository.listPagedFiltered(tx, filter);
        const ids = rows.map((r) => r.id as TenantId);
        const statsMap = await tenantRepository.listTenantStats(tx, ids);

        const items: AdminTenantSummaryRecord[] = rows.map((t) => {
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
            creditBalance: st?.creditPoints ?? 0,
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
        const [storeRows, userRows, balances] = await Promise.all([
          storeRepository.listByTenant(tx, tenantId),
          userRepository.listByTenant(tx, tenantId),
          tenantRepository.getLedgerBalances(tx, tenantId),
        ]);

        const storeMap = new Map(storeRows.map((s) => [s.id, s]));
        const quota = resolveTenantQuota(tenant.entitlementsSnapshot);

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
            activeStoreCount: storeRows.filter((s) => s.status === 'ACTIVE').length,
            totalStoreCount: storeRows.length,
            activeSubAccountCount: userRows.filter(
              (u) => u.status === 'ACTIVE' && (u.role === 'store_manager' || u.role === 'store_operator'),
            ).length,
            totalMemberCount: userRows.length,
          },
          balances,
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
            storeName: u.role === 'tenant_owner' ? '全部门店' : (u.storeId ? storeMap.get(u.storeId)?.name ?? null : null),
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
        if (tenant.status === 'ARCHIVED') {
          throw AppError.conflict('已归档租户不可执行风控冻结');
        }
        if (tenant.isFrozen) {
          throw AppError.conflict('该租户已处于风控冻结状态');
        }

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
        if (tenant.status === 'ARCHIVED') {
          throw AppError.conflict('已归档租户不可执行解冻操作');
        }
        if (!tenant.isFrozen) {
          throw AppError.conflict('该租户当前未处于风控冻结状态');
        }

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
  };
}

export function createInMemoryAdminTenantDataStore(state: InMemoryDatabaseState): AdminTenantDataStorePort {
  return {
    async listTenantsFiltered(filter) {
      const kw = filter.keyword?.trim().toLowerCase() ?? '';
      const all = [...state.tenants.values()]
        .filter((t) => t.id !== 'tn_platform' && t.deletedAt === null)
        .filter((t) => {
          if (filter.status && t.status !== filter.status) return false;
          if (filter.isFrozen !== undefined && t.isFrozen !== filter.isFrozen) return false;
          if (filter.industry && t.industry !== filter.industry) return false;
          if (kw.length > 0) {
            const owner = [...state.users.values()].find(
              (u) => u.tenantId === t.id && u.role === 'tenant_owner',
            );
            const nameMatch = t.name.toLowerCase().includes(kw);
            const mobileMatch = owner ? owner.mobile.includes(kw) : false;
            if (!nameMatch && !mobileMatch) return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

      const start = Math.max(0, (filter.page - 1) * filter.pageSize);
      const paged = all.slice(start, start + filter.pageSize);

      const items: AdminTenantSummaryRecord[] = paged.map((t) => {
        const tenantStores = [...state.stores.values()].filter(
          (s) => s.tenantId === t.id && s.deletedAt === null,
        );
        const tenantUsers = [...state.users.values()].filter((u) => u.tenantId === t.id);
        const owner = tenantUsers.find((u) => u.role === 'tenant_owner');
        return {
          id: t.id,
          name: t.name,
          industry: t.industry,
          status: t.status,
          isFrozen: t.isFrozen,
          frozenAt: t.frozenAt,
          frozenReason: t.frozenReason,
          ownerMobile: owner?.mobile ?? null,
          quota: resolveTenantQuota(t.entitlementsSnapshot),
          storeCount: tenantStores.length,
          memberCount: tenantUsers.length,
          creditBalance: 0,
          telecomBalanceMicros: 0,
          createdAt: t.createdAt,
        };
      });

      return { items, total: all.length };
    },

    async getTenantDetail(tenantId) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.id === 'tn_platform' || tenant.deletedAt !== null) {
        throw AppError.notFound('目标租户不存在');
      }
      const tenantStores = [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const tenantUsers = [...state.users.values()]
        .filter((u) => u.tenantId === tenantId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const storeMap = new Map(tenantStores.map((s) => [s.id, s]));

      return {
        tenant: {
          id: tenant.id,
          name: tenant.name,
          industry: tenant.industry,
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt,
          frozenReason: tenant.frozenReason,
          createdAt: tenant.createdAt,
        },
        quota: resolveTenantQuota(tenant.entitlementsSnapshot),
        usage: {
          activeStoreCount: tenantStores.filter((s) => s.status === 'ACTIVE').length,
          totalStoreCount: tenantStores.length,
          activeSubAccountCount: tenantUsers.filter(
            (u) => u.status === 'ACTIVE' && (u.role === 'store_manager' || u.role === 'store_operator'),
          ).length,
          totalMemberCount: tenantUsers.length,
        },
        balances: {
          creditPoints: 0,
          telecomMicros: 0,
        },
        stores: tenantStores.map((s) => ({
          id: s.id,
          name: s.name,
          city: s.city,
          address: s.address,
          status: s.status,
          createdAt: s.createdAt,
        })),
        members: tenantUsers.map((u) => ({
          id: u.id,
          displayName: u.displayName,
          mobile: u.mobile,
          role: u.role,
          storeId: u.storeId,
          storeName: u.role === 'tenant_owner' ? '全部门店' : (u.storeId ? storeMap.get(u.storeId)?.name ?? null : null),
          status: u.status,
          createdAt: u.createdAt,
        })),
      };
    },

    async freezeTenantWithAudit(input) {
      const tenant = state.tenants.get(input.tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('目标租户不存在');
      if (tenant.status === 'ARCHIVED') {
        throw AppError.conflict('已归档租户不可执行风控冻结');
      }
      if (tenant.isFrozen) {
        throw AppError.conflict('该租户已处于风控冻结状态');
      }

      const now = new Date();
      const beforeSnapshot = {
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt?.toISOString() ?? null,
        frozenReason: tenant.frozenReason,
      };

      tenant.isFrozen = true;
      tenant.frozenAt = now;
      tenant.frozenReason = input.reason;
      tenant.updatedAt = now;

      state.auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: 'tenant.freeze',
        targetType: 'tenant',
        targetId: input.tenantId,
        traceId: input.traceId,
        beforeSnapshot,
        afterSnapshot: {
          status: tenant.status,
          isFrozen: true,
          frozenAt: now.toISOString(),
          frozenReason: input.reason,
          reason: input.reason,
        },
        createdAt: now,
      });

      const userIds = [...state.users.values()]
        .filter((u) => u.tenantId === input.tenantId)
        .map((u) => u.id);

      return {
        tenant: {
          id: tenant.id,
          status: tenant.status,
          isFrozen: tenant.isFrozen,
          frozenAt: tenant.frozenAt,
          frozenReason: tenant.frozenReason,
        },
        userIds,
      };
    },

    async unfreezeTenantWithAudit(input) {
      const tenant = state.tenants.get(input.tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('目标租户不存在');
      if (tenant.status === 'ARCHIVED') {
        throw AppError.conflict('已归档租户不可执行解冻操作');
      }
      if (!tenant.isFrozen) {
        throw AppError.conflict('该租户当前未处于风控冻结状态');
      }

      const now = new Date();
      const beforeSnapshot = {
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt?.toISOString() ?? null,
        frozenReason: tenant.frozenReason,
      };

      tenant.isFrozen = false;
      tenant.frozenAt = null;
      tenant.frozenReason = null;
      tenant.updatedAt = now;

      state.auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        action: 'tenant.unfreeze',
        targetType: 'tenant',
        targetId: input.tenantId,
        traceId: input.traceId,
        beforeSnapshot,
        afterSnapshot: {
          status: tenant.status,
          isFrozen: false,
          frozenAt: null,
          frozenReason: null,
          reason: input.reason,
        },
        createdAt: now,
      });

      return {
        id: tenant.id,
        status: tenant.status,
        isFrozen: tenant.isFrozen,
        frozenAt: tenant.frozenAt,
        frozenReason: tenant.frozenReason,
      };
    },

    async countActiveTenants() {
      return [...state.tenants.values()].filter(
        (t) => t.id !== 'tn_platform' && t.deletedAt === null && t.status !== 'ARCHIVED',
      ).length;
    },
  };
}
