import type { TenantTx } from '@lingshu/db';
import type { StoreId, StoreStatus, TenantId, UserId } from '@lingshu/shared';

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

export interface StoreListResult {
  readonly items: readonly StoreManageEntity[];
  readonly activeStoreCount: number;
}

export interface FreezeStoreAtomicResult {
  readonly store: StoreManageEntity;
  readonly affectedUserIds: readonly UserId[];
}

export interface StoreManageItemDto {
  readonly id: StoreId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
  readonly activeMemberCount: number;
  readonly totalMemberCount: number;
  readonly isPrimary: boolean;
  readonly createdAt: string;
}

export interface StoreBasicInfo {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly status: StoreStatus;
}

export interface StoreDataStorePort {
  listStores(tenantId: TenantId): Promise<StoreListResult>;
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
  findStoreBasic(tenantId: TenantId, storeId: StoreId, tx?: TenantTx, protectAssociation?: boolean): Promise<StoreBasicInfo | null>;
  listStoresMap(tenantId: TenantId, tx?: TenantTx): Promise<Map<StoreId, StoreBasicInfo>>;
}
