import {
  storeRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { StoreId, TenantId, UserId } from '@lingshu/shared';
import type { StoreBasicInfo, StoreDataStorePort } from './domain/store.types.js';

/**
 * 门店域声明的成员关联依赖倒置端口（DIP）：
 * 由 app.ts 组合根注入 team 模块实现，保证 store 永不反向 import team，彻底杜绝循环依赖。
 */
export interface StoreMemberPort {
  countNonOwnerByStore(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<number>;
  listNonOwnerIdsByStore(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<UserId[]>;
  reassignOwnerStoreIfMatched(
    tenantId: TenantId,
    deletedStoreId: StoreId,
    nextStoreId: StoreId | null,
    tx?: unknown,
  ): Promise<void>;
  countStoreMembersMap(
    tenantId: TenantId,
    tx?: unknown,
  ): Promise<Map<StoreId, { active: number; total: number }>>;
}

/** 门店域对外暴露的只读查询端口（供 team 等上游域单向消费） */
export interface StoreQueryPort {
  findStoreBasic(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<StoreBasicInfo | null>;
  listStoresMap(tenantId: TenantId, tx?: unknown): Promise<Map<StoreId, StoreBasicInfo>>;
}

export function createStoreQueryPort(storeStore: StoreDataStorePort): StoreQueryPort {
  return {
    findStoreBasic: (tenantId, storeId, tx) => storeStore.findStoreBasic(tenantId, storeId, tx),
    listStoresMap: (tenantId, tx) => storeStore.listStoresMap(tenantId, tx),
  };
}

/** 984 订阅域消费的 996 门店配额占用与降级倒序冻结窄端口 */
export interface StoreSubscriptionPort {
  countActiveStores(tenantId: TenantId, tx?: TenantTx): Promise<number>;
  /** 按创建时间倒序冻结超额门店（强制保留最早 1 家总店，零数据删除），返回受影响非老板用户 ID */
  freezeExcessStoresDesc(
    tx: TenantTx,
    tenantId: TenantId,
    maxStores: number,
  ): Promise<{ readonly frozenStoreIds: StoreId[]; readonly affectedUserIds: UserId[] }>;
}

export function createPgStoreSubscriptionPort(
  db: LingShuDb,
  storeMemberPort: StoreMemberPort,
): StoreSubscriptionPort {
  return {
    async countActiveStores(tenantId, tx) {
      return tx
        ? storeRepository.countActive(tx, tenantId)
        : withTenantTransaction(db, tenantId, (curTx) => storeRepository.countActive(curTx, tenantId));
    },

    async freezeExcessStoresDesc(tx, tenantId, maxStores) {
      const toFreeze = await storeRepository.freezeExcessStoresDesc(tx, tenantId, maxStores);
      if (toFreeze.length === 0) {
        return { frozenStoreIds: [], affectedUserIds: [] };
      }

      const affectedSet = new Set<UserId>();
      for (const sid of toFreeze) {
        const uids = await storeMemberPort.listNonOwnerIdsByStore(tenantId, sid, tx);
        for (const uid of uids) affectedSet.add(uid);
      }
      return { frozenStoreIds: toFreeze, affectedUserIds: [...affectedSet] };
    },
  };
}
