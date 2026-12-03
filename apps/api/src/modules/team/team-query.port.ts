import type { StoreMemberPort } from '../store/store-query.port.js';
import type { TeamDataStorePort } from './domain/team.types.js';

/** 满足门店域 StoreMemberPort 契约的团队查询适配器（经组合根注入 store 模块） */
export function createStoreMemberAdapter(teamStore: TeamDataStorePort): StoreMemberPort {
  return {
    countNonOwnerByStore: (tenantId, storeId, tx) => teamStore.countNonOwnerByStore(tenantId, storeId, tx),
    listNonOwnerIdsByStore: (tenantId, storeId, tx) => teamStore.listNonOwnerIdsByStore(tenantId, storeId, tx),
    reassignOwnerStoreIfMatched: (tenantId, deletedStoreId, nextStoreId, tx) =>
      teamStore.reassignOwnerStoreIfMatched(tenantId, deletedStoreId, nextStoreId, tx),
    countStoreMembersMap: (tenantId, tx) => teamStore.countStoreMembersMap(tenantId, tx),
  };
}
