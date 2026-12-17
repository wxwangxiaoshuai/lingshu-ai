import {
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import { AppError, IdFactory, type StoreId, type StoreStatus, type TenantId } from '@lingshu/shared';
import type { TenantQueryPort } from './tenant-query.port.js';
import type { StoreBasicInfo, StoreDataStorePort, StoreManageEntity } from './domain/store.types.js';
import type { StoreMemberPort } from './store-query.port.js';
import type { ProactiveRoutineRevocationPort } from './proactive-revocation.port.js';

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

export function createPgStoreDataStore(
  db: LingShuDb,
  deps: {
    tenantQuery: TenantQueryPort;
    storeMember: StoreMemberPort;
    proactiveRevocation?: ProactiveRoutineRevocationPort;
  },
): StoreDataStorePort {
  async function attachMemberCounts(
    tx: TenantTx,
    tenantId: TenantId,
    rows: readonly {
      id: string;
      tenantId: string;
      name: string;
      city: string;
      address: string;
      status: StoreStatus;
      createdAt: Date;
    }[],
  ): Promise<StoreManageEntity[]> {
    const statsMap = await deps.storeMember.countStoreMembersMap(tenantId, tx);
    return rows.map((r) => toStoreEntity(r, statsMap.get(r.id as StoreId) ?? { active: 0, total: 0 }));
  }

  return {
    async listStoresWithQuota(tenantId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const [{ quota }, rows] = await Promise.all([
          deps.tenantQuery.getTenantQuota(tenantId, tx),
          storeRepository.listByTenant(tx, tenantId),
        ]);
        const items = await attachMemberCounts(tx, tenantId, rows);
        return {
          items,
          quota,
          activeStoreCount: items.filter((s) => s.status === 'ACTIVE').length,
        };
      });
    },

    async createStoreAtomic(tenantId, input) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const { quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId, tx);
        const activeCount = await storeRepository.countActive(tx, tenantId);
        if (activeCount >= quota.maxStores) {
          throw AppError.quotaExceeded({
            resource: 'stores',
            current: activeCount,
            limit: quota.maxStores,
            planCode: quota.planCode,
            message: '已达系统防滥用上限，如需扩容请联系客服',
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
        const updated = await storeRepository.update(tx, tenantId, storeId, input);
        if (!updated) throw AppError.notFound('目标门店不存在');
        const statsMap = await deps.storeMember.countStoreMembersMap(tenantId, tx);
        return toStoreEntity(updated, statsMap.get(storeId) ?? { active: 0, total: 0 });
      });
    },

    async freezeStoreAtomic(tenantId, storeId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        await deps.tenantQuery.getTenantQuotaForUpdate(tenantId, tx);
        const target = await storeRepository.findById(tx, tenantId, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');
        if (target.status === 'FROZEN') {
          const statsMap = await deps.storeMember.countStoreMembersMap(tenantId, tx);
          return {
            store: toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 }),
            affectedUserIds: [],
          };
        }

        const activeCount = await storeRepository.countActive(tx, tenantId);
        if (activeCount <= 1) {
          throw AppError.conflict('企业至少需保留 1 家营业中门店，无法执行此操作。', 'LAST_ACTIVE_STORE_PROTECTED');
        }

        const updated = await storeRepository.updateStatus(tx, tenantId, storeId, 'FROZEN');
        if (deps.proactiveRevocation) {
          await deps.proactiveRevocation.revokeOnStoreFrozenInTx(tx, tenantId, storeId);
        }
        const [affectedUserIds, statsMap] = await Promise.all([
          deps.storeMember.listNonOwnerIdsByStore(tenantId, storeId, tx),
          deps.storeMember.countStoreMembersMap(tenantId, tx),
        ]);
        return {
          store: toStoreEntity(updated ?? target, statsMap.get(storeId) ?? { active: 0, total: 0 }),
          affectedUserIds,
        };
      });
    },

    async restoreStoreAtomic(tenantId, storeId) {
      return withTenantTransaction(db, tenantId, async (tx) => {
        const { quota } = await deps.tenantQuery.getTenantQuotaForUpdate(tenantId, tx);
        const target = await storeRepository.findById(tx, tenantId, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');
        if (target.status === 'ACTIVE') {
          const statsMap = await deps.storeMember.countStoreMembersMap(tenantId, tx);
          return toStoreEntity(target, statsMap.get(storeId) ?? { active: 0, total: 0 });
        }

        const activeCount = await storeRepository.countActive(tx, tenantId);
        if (activeCount >= quota.maxStores) {
          throw AppError.quotaExceeded({
            resource: 'stores',
            current: activeCount,
            limit: quota.maxStores,
            planCode: quota.planCode,
            message: '已达系统防滥用上限，如需扩容请联系客服',
          });
        }
        const updated = await storeRepository.updateStatus(tx, tenantId, storeId, 'ACTIVE');
        const statsMap = await deps.storeMember.countStoreMembersMap(tenantId, tx);
        return toStoreEntity(updated ?? target, statsMap.get(storeId) ?? { active: 0, total: 0 });
      });
    },

    async softDeleteStoreAtomic(tenantId, storeId) {
      await withTenantTransaction(db, tenantId, async (tx) => {
        await deps.tenantQuery.getTenantQuotaForUpdate(tenantId, tx);
        const target = await storeRepository.findById(tx, tenantId, storeId);
        if (!target) throw AppError.notFound('目标门店不存在');
        if (target.status === 'ACTIVE' && (await storeRepository.countActive(tx, tenantId)) <= 1) {
          throw AppError.conflict('企业至少需保留 1 家营业中门店，无法执行此操作。', 'LAST_ACTIVE_STORE_PROTECTED');
        }

        const memberCount = await deps.storeMember.countNonOwnerByStore(tenantId, storeId, tx);
        if (memberCount > 0) {
          throw AppError.conflict(
            `该门店下仍有 ${memberCount} 名关联成员，请先在「团队成员」中将其调整至其他门店后再删除。`,
            'STORE_HAS_MEMBERS',
          );
        }

        await storeRepository.softDelete(tx, tenantId, storeId);
        const remainingActive = await storeRepository.listActiveByTenant(tx, tenantId);
        const nextStoreId = (remainingActive[0]?.id as StoreId | undefined) ?? null;
        await deps.storeMember.reassignOwnerStoreIfMatched(tenantId, storeId, nextStoreId, tx);
      });
    },

    async findStoreBasic(tenantId, storeId, tx) {
      const exec = async (curTx: TenantTx) => {
        const row = await storeRepository.findById(curTx, tenantId, storeId);
        if (!row) return null;
        return { id: row.id as StoreId, tenantId: row.tenantId as TenantId, name: row.name, status: row.status };
      };
      return tx ? exec(tx as TenantTx) : withTenantTransaction(db, tenantId, exec);
    },

    async listStoresMap(tenantId, tx) {
      const exec = async (curTx: TenantTx) => {
        const rows = await storeRepository.listByTenant(curTx, tenantId);
        const map = new Map<StoreId, StoreBasicInfo>();
        for (const row of rows) {
          map.set(row.id as StoreId, {
            id: row.id as StoreId,
            tenantId: row.tenantId as TenantId,
            name: row.name,
            status: row.status,
          });
        }
        return map;
      };
      return tx ? exec(tx as TenantTx) : withTenantTransaction(db, tenantId, exec);
    },
  };
}
