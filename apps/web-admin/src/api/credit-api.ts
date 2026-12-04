import type {
  BucketId,
  CreditAccountStatus,
  CreditBucketCategory,
  CreditBucketStatus,
  CreditHoldStatus,
  CreditLedgerEntryType,
  HoldId,
  LedgerAllocationId,
  LedgerId,
  PagedResult,
  TenantId,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminCreditSummaryDto {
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

export interface AdminCreditBucketDto {
  readonly id: BucketId;
  readonly tenantId: TenantId;
  readonly bucketCategory: CreditBucketCategory;
  readonly priority: number;
  readonly totalPoints: number;
  readonly remainingPoints: number;
  readonly status: CreditBucketStatus;
  readonly expiresAt: string | null;
  readonly refundable: boolean;
  readonly unitValueMicros: number;
  readonly sourceDomain: string;
  readonly sourceRefId: string;
  readonly createdAt: string;
}

export interface AdminCreditAllocationDto {
  readonly id: LedgerAllocationId;
  readonly bucketId: BucketId;
  readonly deltaPoints: number;
  readonly unitValueMicros: number;
  readonly revenueCnyMicros: number;
}

export interface AdminCreditLedgerDto {
  readonly id: LedgerId;
  readonly tenantId: TenantId;
  readonly entryType: CreditLedgerEntryType;
  readonly meterKey: string;
  readonly deltaPoints: number;
  readonly overdraftDelta: number;
  readonly balanceAfterPoints: number;
  readonly overdraftAfterPoints: number;
  readonly costCnyMicros: number;
  readonly revenueCnyMicros: number;
  readonly sourceRefId: string | null;
  readonly createdAt: string;
  readonly allocations: readonly AdminCreditAllocationDto[];
}

export interface AdminCreditHoldDto {
  readonly id: HoldId;
  readonly tenantId: TenantId;
  readonly meterKey: string;
  readonly estimatedPoints: number;
  readonly actualPoints: number | null;
  readonly status: CreditHoldStatus;
  readonly lateCommitted: boolean;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface AdjustCreditsBody {
  readonly tenantId: TenantId;
  readonly deltaPoints: number;
  readonly reason: string;
  readonly idempotencyKey: string;
  readonly bucketCategory?: CreditBucketCategory;
  readonly priority?: number;
  readonly expiresAt?: string | null;
  readonly refundable?: boolean;
  readonly unitValueMicros?: number;
}

export interface ReconcileAccountDto {
  readonly tenantId: TenantId;
  readonly expiredBucketsCleaned: number;
  readonly invariantsOk: boolean;
  readonly anomalies: readonly string[];
  readonly pgSignedNetAvailable: number;
  readonly redisBefore: number | null;
  readonly redisDrift: boolean;
  readonly redisRebuilt: boolean;
}

/** 整数安全换算：元字符串（最多 6 位小数） -> 整数微元，避免浮点误差 */
export function yuanStringToMicros(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === '') return 0;
  if (!/^\d+(\.\d{1,6})?$/.test(trimmed)) return null;
  const [intPart, fracPart = ''] = trimmed.split('.');
  const micros = Number(intPart) * 1_000_000 + Number(fracPart.padEnd(6, '0'));
  return Number.isSafeInteger(micros) ? micros : null;
}

/** 微元整数格式化为人民币元（默认保留 4 位小数） */
export function formatMicrosToYuan(micros: number, digits = 4): string {
  const sign = micros < 0 ? '-' : '';
  const abs = Math.abs(micros);
  return `${sign}¥${(abs / 1_000_000).toFixed(digits)}`;
}

export const adminCreditApi = {
  getAccountSummary(tenantId: TenantId): Promise<AdminCreditSummaryDto> {
    return adminFetch<AdminCreditSummaryDto>(`/api/v1/admin/credits/accounts/${encodeURIComponent(tenantId)}`);
  },

  listBuckets(params: {
    page: number;
    pageSize: number;
    tenantId?: string;
    bucketCategory?: CreditBucketCategory;
    status?: CreditBucketStatus;
    sortBy?: 'deduction_order' | 'created_desc';
  }): Promise<PagedResult<AdminCreditBucketDto>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.tenantId?.trim()) sp.set('tenantId', params.tenantId.trim());
    if (params.bucketCategory) sp.set('bucketCategory', params.bucketCategory);
    if (params.status) sp.set('status', params.status);
    if (params.sortBy) sp.set('sortBy', params.sortBy);
    return adminFetch<PagedResult<AdminCreditBucketDto>>(`/api/v1/admin/credits/buckets?${sp.toString()}`);
  },

  listLedger(params: {
    page: number;
    pageSize: number;
    tenantId?: string;
    entryType?: CreditLedgerEntryType;
    from?: string;
    to?: string;
  }): Promise<PagedResult<AdminCreditLedgerDto>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.tenantId?.trim()) sp.set('tenantId', params.tenantId.trim());
    if (params.entryType) sp.set('entryType', params.entryType);
    if (params.from) sp.set('from', params.from);
    if (params.to) sp.set('to', params.to);
    return adminFetch<PagedResult<AdminCreditLedgerDto>>(`/api/v1/admin/credits/ledger?${sp.toString()}`);
  },

  listHolds(params: {
    page: number;
    pageSize: number;
    tenantId?: string;
    status?: CreditHoldStatus;
  }): Promise<PagedResult<AdminCreditHoldDto>> {
    const sp = new URLSearchParams();
    sp.set('page', String(params.page));
    sp.set('pageSize', String(params.pageSize));
    if (params.tenantId?.trim()) sp.set('tenantId', params.tenantId.trim());
    if (params.status) sp.set('status', params.status);
    return adminFetch<PagedResult<AdminCreditHoldDto>>(`/api/v1/admin/credits/holds?${sp.toString()}`);
  },

  adjustCredits(body: AdjustCreditsBody): Promise<unknown> {
    return adminFetch('/api/v1/admin/credits/adjust', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateAccountStatus(tenantId: TenantId, body: { status: CreditAccountStatus; reason: string }): Promise<unknown> {
    return adminFetch(`/api/v1/admin/credits/accounts/${encodeURIComponent(tenantId)}/status`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  reconcileAccount(tenantId: TenantId): Promise<ReconcileAccountDto> {
    return adminFetch<ReconcileAccountDto>(
      `/api/v1/admin/credits/accounts/${encodeURIComponent(tenantId)}/reconcile`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  runMaintenanceJob(
    jobName: 'hold-expiry' | 'bucket-expiry' | 'reconciliation',
    body: { tenantId?: string; batchSize?: number },
  ): Promise<Record<string, unknown>> {
    return adminFetch<Record<string, unknown>>(`/api/v1/admin/credits/jobs/${jobName}/run`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
