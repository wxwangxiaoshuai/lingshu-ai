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
  countNonOwnerByStore(tenantId: TenantId, storeId: StoreId, tx?: TenantTx): Promise<number>;
  listNonOwnerIdsByStore(tenantId: TenantId, storeId: StoreId, tx?: TenantTx): Promise<UserId[]>;
  reassignOwnerStoreIfMatched(
    tenantId: TenantId,
    deletedStoreId: StoreId,
    nextStoreId: StoreId | null,
    tx?: TenantTx,
  ): Promise<void>;
  countStoreMembersMap(
    tenantId: TenantId,
    tx?: TenantTx,
  ): Promise<Map<StoreId, { active: number; total: number }>>;
}

/** 门店域对外暴露的只读查询端口（供 team 等上游域单向消费） */
export interface StoreQueryPort {
  findStoreBasic(tenantId: TenantId, storeId: StoreId, tx?: TenantTx, protectAssociation?: boolean): Promise<StoreBasicInfo | null>;
  listStoresMap(tenantId: TenantId, tx?: TenantTx): Promise<Map<StoreId, StoreBasicInfo>>;
}

export function createStoreQueryPort(storeStore: StoreDataStorePort): StoreQueryPort {
  return {
    findStoreBasic: (tenantId, storeId, tx, protectAssociation) => storeStore.findStoreBasic(tenantId, storeId, tx, protectAssociation),
    listStoresMap: (tenantId, tx) => storeStore.listStoresMap(tenantId, tx),
  };
}

/** 984 订阅域消费的 996 门店占用只读窄端口（商业模式 v2 降级无损，无冻结方法） */
export interface StoreSubscriptionPort {
  countActiveStores(tenantId: TenantId, tx?: TenantTx): Promise<number>;
}

export function createPgStoreSubscriptionPort(
  db: LingShuDb,
  _storeMemberPort?: StoreMemberPort,
): StoreSubscriptionPort {
  return {
    async countActiveStores(tenantId, tx) {
      return tx
        ? storeRepository.countActive(tx, tenantId)
        : withTenantTransaction(db, tenantId, (curTx) => storeRepository.countActive(curTx, tenantId));
    },
  };
}
