import {
  userRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { TenantId } from '@lingshu/shared';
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

/** 984 订阅域消费的 996 团队子账号占用只读窄端口（不含 tenant_owner，商业模式 v2 降级无损） */
export interface TeamSubscriptionPort {
  countActiveSubAccounts(tenantId: TenantId, tx?: TenantTx): Promise<number>;
}

export function createPgTeamSubscriptionPort(db: LingShuDb): TeamSubscriptionPort {
  return {
    async countActiveSubAccounts(tenantId, tx) {
      return tx
        ? userRepository.countActiveSubAccounts(tx, tenantId)
        : withTenantTransaction(db, tenantId, (curTx) => userRepository.countActiveSubAccounts(curTx, tenantId));
    },
  };
}
