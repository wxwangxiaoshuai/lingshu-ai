import { resolveTenantQuota, type ResolvedTenantQuota } from '@lingshu/billing';
import {
  storeRepository,
  tenantRepository,
  userRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  AppError,
  IdFactory,
  type StoreId,
  type StoreStatus,
  type TenantId,
  type UserId,
} from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../../infra/in-memory-db.js';

export interface StoreManageEntity {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly activeMemberCount: number;
  readonly totalMemberCount: number;
  readonly createdAt: Date;
}

export interface StoreListWithQuotaResult {
  readonly items: readonly StoreManageEntity[];
  readonly quota: ResolvedTenantQuota;
  readonly activeStoreCount: number;
}

export interface FreezeStoreAtomicResult {
  readonly store: StoreManageEntity;
  readonly affectedUserIds: readonly UserId[];
}

export interface StoreDataStorePort {
  listStoresWithQuota(tenantId: TenantId): Promise<StoreListWithQuotaResult>;
  createStoreAtomic(
    tenantId: TenantId,
    input: { name: string; city?: string; address?: string },
  ): Promise<StoreManageEntity>;
  updateStore(
    tenantId: TenantId,
    storeId: StoreId,
    input: { name: string; city?: string; address?: string },
  ): Promise<StoreManageEntity>;
  freezeStoreAtomic(tenantId: TenantId, storeId: StoreId): Promise<FreezeStoreAtomicResult>;
  restoreStoreAtomic(tenantId: TenantId, storeId: StoreId): Promise<StoreManageEntity>;
  softDeleteStoreAtomic(tenantId: TenantId, storeId: StoreId): Promise<void>;
}

function toStoreEntity(
  row: {
    id: string;
    tenantId: string;
    name: string;
    city: string;
    address: string;
    status: StoreStatus;
    createdAt: Date;
  },
  counts: { active: number; total: number } = { active: 0, total: 0 },
): StoreManageEntity {
  return {
    id: row.id as StoreId,
    tenantId: row.tenantId as TenantId,
    name: row.name,
    city: row.city,
    address: row.address,
    status: row.status,
    activeMemberCount: counts.active,
    totalMemberCount: counts.total,
    createdAt: row.createdAt,
  };
}

export function createPgStoreDataStore(db: LingShuDb): StoreDataStorePort {
  return {
    async listStoresWithQuota(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [tenant, rows] = await Promise.all([
          tenantRepository.findById(tx, tenantId),
          storeRepository.listWithMemberStats(tx),
        ]);
        const quota = resolveTenantQuota(tenant?.entitlementsSnapshot);
        const items = rows.map((r) =>
          toStoreEntity(r.store, { active: r.activeMemberCount, total: r.totalMemberCount }),
        );
        const activeStoreCount = items.filter((s) => s.status === 'ACTIVE').length;
        return { items, quota, activeStoreCount };
      });
    },

    async createStoreAtomic(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
        const activeCount = await storeRepository.countActive(tx);
        if (activeCount >= quota.maxStores) {
          throw AppError.quotaExceeded({
            resource: 'stores',
            current: activeCount,
            limit: quota.maxStores,
            planCode: quota.planCode,
            message: `当前套餐最多支持 ${quota.maxStores} 家营业中门店，请升级套餐或增购门店配额。`,
          });
        }
        const created = await storeRepository.create(tx, {
          id: IdFactory.store(),
          tenantId,
          name: input.name,
          city: input.city,
          address: input.address,
          status: 'ACTIVE',
        });
        return toStoreEntity(created);
      });
    },

    async updateStore(tenantId, storeId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const updated = await storeRepository.update(tx, storeId, input);
        if (!updated) throw AppError.notFound('目标门店不存在');
        const all = await storeRepository.listWithMemberStats(tx);
        const matched = all.find((r) => r.store.id === storeId);
        return toStoreEntity(updated, {
          active: matched?.activeMemberCount ?? 0,
          total: matched?.totalMemberCount ?? 0,
        });
      });
    },

    async freezeStoreAtomic(tenantId, storeId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        const target = await storeRepository.findById(tx, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');
        if (target.status === 'FROZEN') {
          const all = await storeRepository.listWithMemberStats(tx);
          const matched = all.find((r) => r.store.id === storeId);
          return {
            store: toStoreEntity(target, {
              active: matched?.activeMemberCount ?? 0,
              total: matched?.totalMemberCount ?? 0,
            }),
            affectedUserIds: [],
          };
        }

        const activeCount = await storeRepository.countActive(tx);
        if (activeCount <= 1) {
          throw AppError.conflict(
            '企业至少需保留 1 家营业中门店，无法执行此操作。',
            'LAST_ACTIVE_STORE_PROTECTED',
          );
        }

        const updated = await storeRepository.updateStatus(tx, storeId, 'FROZEN');
        const affectedUserIds = await userRepository.listNonOwnerIdsByStore(tx, storeId);
        const all = await storeRepository.listWithMemberStats(tx);
        const matched = all.find((r) => r.store.id === storeId);
        return {
          store: toStoreEntity(updated ?? target, {
            active: matched?.activeMemberCount ?? 0,
            total: matched?.totalMemberCount ?? 0,
          }),
          affectedUserIds,
        };
      });
    },

    async restoreStoreAtomic(tenantId, storeId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        const target = await storeRepository.findById(tx, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');

        if (target.status === 'ACTIVE') {
          const all = await storeRepository.listWithMemberStats(tx);
          const matched = all.find((r) => r.store.id === storeId);
          return toStoreEntity(target, {
            active: matched?.activeMemberCount ?? 0,
            total: matched?.totalMemberCount ?? 0,
          });
        }

        const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
        const activeCount = await storeRepository.countActive(tx);
        if (activeCount >= quota.maxStores) {
          throw AppError.quotaExceeded({
            resource: 'stores',
            current: activeCount,
            limit: quota.maxStores,
            planCode: quota.planCode,
            message: `当前套餐最多支持 ${quota.maxStores} 家营业中门店，请升级套餐或增购门店配额。`,
          });
        }

        const updated = await storeRepository.updateStatus(tx, storeId, 'ACTIVE');
        const all = await storeRepository.listWithMemberStats(tx);
        const matched = all.find((r) => r.store.id === storeId);
        return toStoreEntity(updated ?? target, {
          active: matched?.activeMemberCount ?? 0,
          total: matched?.totalMemberCount ?? 0,
        });
      });
    },

    async softDeleteStoreAtomic(tenantId, storeId) {
      await withTenantTransaction(db, tenantId, async (tx) => {
        const tenant = await tenantRepository.findByIdForUpdate(tx, tenantId);
        if (!tenant) throw AppError.notFound('企业租户不存在');
        const target = await storeRepository.findById(tx, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');

        if (target.status === 'ACTIVE') {
          const activeCount = await storeRepository.countActive(tx);
          if (activeCount <= 1) {
            throw AppError.conflict(
              '企业至少需保留 1 家营业中门店，无法执行此操作。',
              'LAST_ACTIVE_STORE_PROTECTED',
            );
          }
        }

        const memberCount = await userRepository.countNonOwnerByStore(tx, storeId);
        if (memberCount > 0) {
          throw AppError.conflict(
            `该门店下仍有 ${memberCount} 名关联成员，请先在「团队成员」中将其调整至其他门店后再删除。`,
            'STORE_HAS_MEMBERS',
          );
        }

        await storeRepository.softDelete(tx, storeId);
        const remainingActive = await storeRepository.listActiveByTenant(tx);
        const nextStoreId = (remainingActive[0]?.id as StoreId | undefined) ?? null;
        await userRepository.reassignOwnerStoreIfMatched(tx, storeId, nextStoreId);
      });
    },
  };
}

export function createInMemoryStoreDataStore(state: InMemoryDatabaseState): StoreDataStorePort {
  function countStoreMembers(tenantId: TenantId, storeId: StoreId): { active: number; total: number } {
    let active = 0;
    let total = 0;
    for (const u of state.users.values()) {
      if (u.tenantId !== tenantId || u.storeId !== storeId) continue;
      if (u.role !== 'store_manager' && u.role !== 'store_operator') continue;
      total += 1;
      if (u.status === 'ACTIVE') active += 1;
    }
    return { active, total };
  }

  return {
    async listStoresWithQuota(tenantId) {
      const tenant = state.tenants.get(tenantId);
      const quota = resolveTenantQuota(tenant?.entitlementsSnapshot);
      const items = [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((s) => toStoreEntity(s, countStoreMembers(tenantId, s.id)));
      const activeStoreCount = items.filter((s) => s.status === 'ACTIVE').length;
      return { items, quota, activeStoreCount };
    },

    async createStoreAtomic(tenantId, input) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
      const activeCount = [...state.stores.values()].filter(
        (s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE',
      ).length;
      if (activeCount >= quota.maxStores) {
        throw AppError.quotaExceeded({
          resource: 'stores',
          current: activeCount,
          limit: quota.maxStores,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxStores} 家营业中门店，请升级套餐或增购门店配额。`,
        });
      }
      const now = new Date();
      const rec = {
        id: IdFactory.store(),
        tenantId,
        name: input.name,
        city: input.city ?? '',
        address: input.address ?? '',
        status: 'ACTIVE' as StoreStatus,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      state.stores.set(rec.id, rec);
      return toStoreEntity(rec);
    },

    async updateStore(tenantId, storeId, input) {
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      target.name = input.name;
      target.city = input.city ?? '';
      target.address = input.address ?? '';
      target.updatedAt = new Date();
      return toStoreEntity(target, countStoreMembers(tenantId, storeId));
    },

    async freezeStoreAtomic(tenantId, storeId) {
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'FROZEN') {
        return {
          store: toStoreEntity(target, countStoreMembers(tenantId, storeId)),
          affectedUserIds: [],
        };
      }
      const activeCount = [...state.stores.values()].filter(
        (s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE',
      ).length;
      if (activeCount <= 1) {
        throw AppError.conflict(
          '企业至少需保留 1 家营业中门店，无法执行此操作。',
          'LAST_ACTIVE_STORE_PROTECTED',
        );
      }
      target.status = 'FROZEN';
      target.updatedAt = new Date();

      const affectedUserIds = [...state.users.values()]
        .filter(
          (u) =>
            u.tenantId === tenantId &&
            u.storeId === storeId &&
            (u.role === 'store_manager' || u.role === 'store_operator'),
        )
        .map((u) => u.id);

      return {
        store: toStoreEntity(target, countStoreMembers(tenantId, storeId)),
        affectedUserIds,
      };
    },

    async restoreStoreAtomic(tenantId, storeId) {
      const tenant = state.tenants.get(tenantId);
      if (!tenant || tenant.deletedAt !== null) throw AppError.notFound('企业租户不存在');
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'ACTIVE') {
        return toStoreEntity(target, countStoreMembers(tenantId, storeId));
      }
      const quota = resolveTenantQuota(tenant.entitlementsSnapshot);
      const activeCount = [...state.stores.values()].filter(
        (s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE',
      ).length;
      if (activeCount >= quota.maxStores) {
        throw AppError.quotaExceeded({
          resource: 'stores',
          current: activeCount,
          limit: quota.maxStores,
          planCode: quota.planCode,
          message: `当前套餐最多支持 ${quota.maxStores} 家营业中门店，请升级套餐或增购门店配额。`,
        });
      }
      target.status = 'ACTIVE';
      target.updatedAt = new Date();
      return toStoreEntity(target, countStoreMembers(tenantId, storeId));
    },

    async softDeleteStoreAtomic(tenantId, storeId) {
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'ACTIVE') {
        const activeCount = [...state.stores.values()].filter(
          (s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE',
        ).length;
        if (activeCount <= 1) {
          throw AppError.conflict(
            '企业至少需保留 1 家营业中门店，无法执行此操作。',
            'LAST_ACTIVE_STORE_PROTECTED',
          );
        }
      }
      const memberCount = countStoreMembers(tenantId, storeId).total;
      if (memberCount > 0) {
        throw AppError.conflict(
          `该门店下仍有 ${memberCount} 名关联成员，请先在「团队成员」中将其调整至其他门店后再删除。`,
          'STORE_HAS_MEMBERS',
        );
      }

      const now = new Date();
      target.deletedAt = now;
      target.updatedAt = now;

      const nextActive = [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE')
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];

      for (const u of state.users.values()) {
        if (u.tenantId === tenantId && u.role === 'tenant_owner' && u.storeId === storeId) {
          u.storeId = nextActive?.id ?? null;
          u.updatedAt = now;
        }
      }
    },
  };
}
