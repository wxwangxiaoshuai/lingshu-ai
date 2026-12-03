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
