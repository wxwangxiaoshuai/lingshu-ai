import type {
  BucketId,
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditLedgerEntryType,
  LedgerAllocationId,
  LedgerId,
  PagedResult,
  StoreId,
  TenantId,
} from '@lingshu/shared';
import { merchantFetch } from '../api-client';

export interface MerchantCreditSummaryDto {
  readonly tenantId: TenantId;
  readonly status: CreditAccountStatus;
  readonly availablePoints: number;
  readonly signedNetAvailablePoints: number;
  readonly heldPoints: number;
  readonly overdraftPoints: number;
  readonly expiringWithin7DaysPoints: number;
  readonly frozenReason: string | null;
  readonly frozenAt: string | null;
  readonly updatedAt: string | null;
}

export interface MerchantCreditTrendPointDto {
  readonly date: string;
  readonly consumedPoints: number;
  readonly grantedPoints: number;
}

export interface MerchantCreditTrendDto {
  readonly days: 7 | 30;
  readonly totalConsumedPoints: number;
  readonly totalGrantedPoints: number;
  readonly points: readonly MerchantCreditTrendPointDto[];
}

export interface MerchantCreditBucketDto {
  readonly id: BucketId;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly totalPoints: number;
  readonly remainingPoints: number;
  readonly status: CreditBucketStatus;
  readonly expiresAt: string | null;
  readonly refundable: boolean;
  readonly sourceDomain: string;
  readonly sourceType: string;
  readonly sourceRefId: string;
  readonly createdAt: string;
}

export interface MerchantCreditAllocationDto {
  readonly id: LedgerAllocationId;
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
}

export interface MerchantCreditLedgerDto {
  readonly id: LedgerId;
  readonly entryType: CreditLedgerEntryType;
  readonly meterKey: string;
  readonly deltaPoints: number;
  readonly overdraftDelta: number;
  readonly balanceAfterPoints: number;
  readonly overdraftAfterPoints: number;
  readonly sourceDomain: string | null;
  readonly sourceRefId: string | null;
  readonly storeId: StoreId | null;
  readonly createdAt: string;
  readonly allocations: readonly MerchantCreditAllocationDto[];
}

export interface ListMerchantBucketsParams {
  readonly page: number;
  readonly pageSize: number;
  readonly bucketCategory?: CreditBucketCategory;
  readonly status?: CreditBucketStatus;
  readonly expiringWithinDays?: number;
}

export interface ListMerchantLedgerParams {
  readonly page: number;
  readonly pageSize: number;
  readonly entryType?: CreditLedgerEntryType;
  readonly meterKey?: string;
  readonly storeId?: StoreId;
  readonly from?: string;
  readonly to?: string;
}

export const merchantCreditApi = {
  getSummary(options?: { readonly skipAuthRedirect?: boolean }): Promise<MerchantCreditSummaryDto> {
    return merchantFetch<MerchantCreditSummaryDto>('/api/v1/merchant/credits/summary', options);
  },

  getUsageTrend(days: 7 | 30): Promise<MerchantCreditTrendDto> {
    return merchantFetch<MerchantCreditTrendDto>(`/api/v1/merchant/credits/usage-trend?days=${days}`);
  },

  listBuckets(params: ListMerchantBucketsParams): Promise<PagedResult<MerchantCreditBucketDto>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.bucketCategory) sp.set('bucketCategory', params.bucketCategory);
    if (params.status) sp.set('status', params.status);
    if (params.expiringWithinDays) sp.set('expiringWithinDays', String(params.expiringWithinDays));
    return merchantFetch<PagedResult<MerchantCreditBucketDto>>(`/api/v1/merchant/credits/buckets?${sp.toString()}`);
  },

  listLedger(params: ListMerchantLedgerParams): Promise<PagedResult<MerchantCreditLedgerDto>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.entryType) sp.set('entryType', params.entryType);
    if (params.meterKey) sp.set('meterKey', params.meterKey);
    if (params.storeId) sp.set('storeId', params.storeId);
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    return merchantFetch<PagedResult<MerchantCreditLedgerDto>>(`/api/v1/merchant/credits/ledger?${sp.toString()}`);
  },
};
