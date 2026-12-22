import type { AssetCapacity } from '@lingshu/shared';
import type { ResolvedTenantQuota } from '@lingshu/billing';
import type {
  PlanCode,
  StoreId,
  StoreStatus,
  TenantId,
  TenantIndustry,
  TenantStatus,
  UserId,
  UserRole,
  UserStatus,
} from '@lingshu/shared';

export interface TenantSummaryRecord {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: Date | null;
  readonly frozenReason: string | null;
  readonly ownerMobile: string | null;
  readonly quota: ResolvedTenantQuota;
  readonly storeCount: number;
  readonly memberCount: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt: Date;
}

export interface TenantDetailRecord {
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: Date | null;
    readonly frozenReason: string | null;
    readonly createdAt: Date;
  };
  readonly quota: ResolvedTenantQuota;
  readonly usage: {
    readonly assetCapacity?: AssetCapacity;
    readonly activeStoreCount: number;
    readonly totalStoreCount: number;
    readonly activeSubAccountCount: number;
    readonly totalMemberCount: number;
  };
  readonly telecomMicros: number;
  readonly stores: readonly {
    readonly id: StoreId;
    readonly name: string;
    readonly city: string;
    readonly address: string;
    readonly status: StoreStatus;
    readonly createdAt: Date;
  }[];
  readonly members: readonly {
    readonly id: UserId;
    readonly displayName: string;
    readonly mobile: string;
    readonly role: UserRole;
    readonly storeId: StoreId | null;
    readonly storeName: string | null;
    readonly status: UserStatus;
    readonly createdAt: Date;
  }[];
}

export interface TenantListFilter {
  readonly page: number;
  readonly pageSize: number;
  readonly keyword?: string;
  readonly status?: TenantStatus;
  readonly isFrozen?: boolean;
  readonly industry?: TenantIndustry;
}

export interface TenantFreezeResult {
  readonly tenant: {
    readonly id: TenantId;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: Date | null;
    readonly frozenReason: string | null;
  };
  readonly userIds: readonly UserId[];
}

export interface AdminTenantSummaryDto {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly industryCode: string;
  readonly ownerMobile: string | null;
  readonly planCode: PlanCode;
  readonly planName: string;
  readonly status: TenantStatus;
  readonly isFrozen: boolean;
  readonly frozenAt: string | null;
  readonly frozenReason: string | null;
  readonly storeCount: number;
  readonly memberCount: number;
  readonly creditBalance: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt: string;
}

export interface AdminTenantDetailDto {
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly industryCode: string;
    readonly status: TenantStatus;
    readonly isFrozen: boolean;
    readonly frozenAt: string | null;
    readonly frozenReason: string | null;
    readonly createdAt: string;
  };
  readonly quota: ResolvedTenantQuota;
  readonly usage: {
    readonly assetCapacity?: AssetCapacity;
    readonly activeStoreCount: number;
    readonly totalStoreCount: number;
    readonly activeSubAccountCount: number;
    readonly totalMemberCount: number;
  };
  readonly balances: {
    readonly creditPoints: number;
    readonly telecomMicros: number;
  };
  readonly stores: readonly {
    readonly id: StoreId;
    readonly name: string;
    readonly city: string;
    readonly address: string;
    readonly status: StoreStatus;
    readonly createdAt: string;
  }[];
  readonly members: readonly {
    readonly id: UserId;
    readonly displayName: string;
    readonly mobile: string;
    readonly role: UserRole;
    readonly roleLabel: string;
    readonly storeId: StoreId | null;
    readonly storeName: string | null;
    readonly status: UserStatus;
    readonly createdAt: string;
  }[];
}
