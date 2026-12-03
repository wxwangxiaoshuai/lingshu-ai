import type { ResolvedTenantQuota } from '@lingshu/billing';
import type { PlanCode, StoreId, StoreStatus, TenantId, UserId } from '@lingshu/shared';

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

export interface StoreListWithQuotaResult {
  readonly items: readonly StoreManageEntity[];
  readonly quota: ResolvedTenantQuota;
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

export interface StoreQuotaSummaryDto {
  readonly activeCount: number;
  readonly maxStores: number;
  readonly planCode: PlanCode;
  readonly planName: string;
}

export interface StoreBasicInfo {
  readonly id: StoreId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly status: StoreStatus;
}

export interface StoreDataStorePort {
  listStoresWithQuota(tenantId: TenantId): Promise<StoreListWithQuotaResult>;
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
  findStoreBasic(tenantId: TenantId, storeId: StoreId, tx?: unknown): Promise<StoreBasicInfo | null>;
  listStoresMap(tenantId: TenantId, tx?: unknown): Promise<Map<StoreId, StoreBasicInfo>>;
}
