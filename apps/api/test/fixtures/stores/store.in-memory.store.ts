import { AppError, IdFactory, type StoreId, type StoreStatus, type TenantId } from '@lingshu/shared';
import type { InMemoryDatabaseState } from '../in-memory-db.js';
import type { TenantQueryPort } from '../../../src/modules/tenant/tenant-query.port.js';
import type { StoreBasicInfo, StoreDataStorePort, StoreManageEntity } from '../../../src/modules/../../src/modules/store/domain/store.types.js';
import type { StoreMemberPort } from '../../../src/modules/../../src/modules/store/store-query.port.js';

function toStoreEntity(
  row: {
    id: StoreId;
    tenantId: TenantId;
    name: string;
    city: string;
    address: string;
    status: StoreStatus;
    createdAt: Date;
  },
  counts: { active: number; total: number } = { active: 0, total: 0 },
): StoreManageEntity {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    city: row.city,
    address: row.address,
    status: row.status,
    activeMemberCount: counts.active,
    totalMemberCount: counts.total,
    createdAt: row.createdAt,
  };
}

export function createInMemoryStoreDataStore(
  state: InMemoryDatabaseState,
  deps: { tenantQuery: TenantQueryPort; storeMember: StoreMemberPort },
): StoreDataStorePort {
  function listActiveCount(tenantId: TenantId): number {
    return [...state.stores.values()].filter(
      (s) => s.tenantId === tenantId && s.deletedAt === null && s.status === 'ACTIVE',
    ).length;
  }

  return {
    async listStoresWithQuota(tenantId) {
      const [{ quota }, statsMap] = await Promise.all([
        deps.tenantQuery.getTenantQuota(tenantId),
        deps.storeMember.countStoreMembersMap(tenantId),
      ]);
      const items = [...state.stores.values()]
        .filter((s) => s.tenantId === tenantId && s.deletedAt === null)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((s) => toStoreEntity(s, statsMap.get(s.id) ?? { active: 0, total: 0 }));
      return {
        items,
        quota,
        activeStoreCount: items.filter((s) => s.status === 'ACTIVE').length,
      };
    },

    async createStoreAtomic(tenantId, input) {
      const { quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId);
      const activeCount = listActiveCount(tenantId);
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
      const statsMap = await deps.storeMember.countStoreMembersMap(tenantId);
      return toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 });
    },

    async freezeStoreAtomic(tenantId, storeId) {
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'FROZEN') {
        const statsMap = await deps.storeMember.countStoreMembersMap(tenantId);
        return {
          store: toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 }),
          affectedUserIds: [],
        };
      }
      if (listActiveCount(tenantId) <= 1) {
        throw AppError.conflict('企业至少需保留 1 家营业中门店，无法执行此操作。', 'LAST_ACTIVE_STORE_PROTECTED');
      }
      target.status = 'FROZEN';
      target.updatedAt = new Date();

      const [affectedUserIds, statsMap] = await Promise.all([
        deps.storeMember.listNonOwnerIdsByStore(tenantId, storeId),
        deps.storeMember.countStoreMembersMap(tenantId),
      ]);
      return {
        store: toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 }),
        affectedUserIds,
      };
    },

    async restoreStoreAtomic(tenantId, storeId) {
      const { quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId);
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'ACTIVE') {
        const statsMap = await deps.storeMember.countStoreMembersMap(tenantId);
        return toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 });
      }
      const activeCount = listActiveCount(tenantId);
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
      const statsMap = await deps.storeMember.countStoreMembersMap(tenantId);
      return toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 });
    },

    async softDeleteStoreAtomic(tenantId, storeId) {
      const target = state.stores.get(storeId);
      if (!target || target.tenantId !== tenantId || target.deletedAt !== null) {
        throw AppError.notFound('目标门店不存在');
      }
      if (target.status === 'ACTIVE' && listActiveCount(tenantId) <= 1) {
        throw AppError.conflict('企业至少需保留 1 家营业中门店，无法执行此操作。', 'LAST_ACTIVE_STORE_PROTECTED');
      }
      const memberCount = await deps.storeMember.countNonOwnerByStore(tenantId, storeId);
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

      await deps.storeMember.reassignOwnerStoreIfMatched(tenantId, storeId, nextActive?.id ?? null);
    },

    async findStoreBasic(tenantId, storeId) {
      const s = state.stores.get(storeId);
      if (!s || s.tenantId !== tenantId || s.deletedAt !== null) return null;
      return { id: s.id, tenantId: s.tenantId, name: s.name, status: s.status };
    },

    async listStoresMap(tenantId) {
      const map = new Map<StoreId, StoreBasicInfo>();
      for (const s of state.stores.values()) {
        if (s.tenantId === tenantId && s.deletedAt === null) {
          map.set(s.id, { id: s.id, tenantId: s.tenantId, name: s.name, status: s.status });
        }
      }
      return map;
    },
  };
}
