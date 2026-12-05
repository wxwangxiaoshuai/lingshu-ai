import {
  userRepository,
  withTenantTransaction,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import type { TenantId, UserId } from '@lingshu/shared';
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

/** 984 订阅域消费的 996 团队子账号配额占用与降级倒序停用窄端口（不含 tenant_owner） */
export interface TeamSubscriptionPort {
  countActiveSubAccounts(tenantId: TenantId, tx?: TenantTx): Promise<number>;
  /** 按创建时间倒序停用超额非老板活跃子账号（store_manager/store_operator），绝不影响 tenant_owner */
  disableExcessSubAccountsDesc(
    tx: TenantTx,
    tenantId: TenantId,
    maxSubAccounts: number,
  ): Promise<{ readonly disabledUserIds: UserId[] }>;
}

export function createPgTeamSubscriptionPort(db: LingShuDb): TeamSubscriptionPort {
  return {
    async countActiveSubAccounts(tenantId, tx) {
      return tx
        ? userRepository.countActiveSubAccounts(tx, tenantId)
        : withTenantTransaction(db, tenantId, (curTx) => userRepository.countActiveSubAccounts(curTx, tenantId));
    },

    async disableExcessSubAccountsDesc(tx, tenantId, maxSubAccounts) {
      const disabledUserIds = await userRepository.disableExcessSubAccountsDesc(tx, tenantId, maxSubAccounts);
      return { disabledUserIds };
    },
  };
}
