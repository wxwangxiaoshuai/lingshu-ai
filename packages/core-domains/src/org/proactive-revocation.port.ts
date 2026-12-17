import type { TenantTx } from '@lingshu/db';
import type { StoreId, TenantId, UserId, UserRole } from '@lingshu/shared';

/**
 * 人事与门店状态变动同事务联动暂停失权主动托管任务窄端口（D6）
 * 注入到 org Store 层的 withTenantTransaction 内，保证成员停用/降级/门店冻结与托管任务暂停原子一致。
 */
export interface ProactiveRoutineRevocationPort {
  /** 成员停用、角色降级或变更所属门店时，同事务暂停失权托管任务并投递 COPY-11 播报 */
  revokeOnMemberChangeInTx(
    tx: TenantTx,
    tenantId: TenantId,
    input: {
      readonly userId: UserId;
      readonly changeKind: 'DISABLED' | 'ROLE_CHANGED' | 'STORE_CHANGED';
      readonly newRole?: UserRole;
      readonly newStoreId?: StoreId | null;
    },
  ): Promise<{ readonly pausedCount: number }>;

  /** 门店冻结时，同事务暂停该门店下全部 ACTIVE 托管任务并投递 COPY-11 播报 */
  revokeOnStoreFrozenInTx(
    tx: TenantTx,
    tenantId: TenantId,
    storeId: StoreId,
  ): Promise<{ readonly pausedCount: number }>;
}
