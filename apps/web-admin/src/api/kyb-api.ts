import type { KybAttemptType, KybCheckStatus, KybStatus, PagedResult } from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminKybRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly legalPersonIdMasked: string;
  readonly status: KybStatus;
  readonly remainingFreeAttempts: number;
  readonly appealNote: string | null;
  readonly rejectReason: string | null;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
  readonly revokedReason: string | null;
}

export interface AdminKybAttempt {
  readonly id: string;
  readonly kybId: string | null;
  readonly attemptType: KybAttemptType;
  readonly checkStatus: KybCheckStatus;
  readonly companyName: string;
  readonly creditCode: string;
  readonly legalPersonName: string;
  readonly reason: string | null;
  readonly actorUserId: string;
  readonly createdAt: string;
}

export interface AdminKybDetail {
  readonly verification: AdminKybRecord;
  readonly tenantVerifications: readonly AdminKybRecord[];
  readonly attempts: readonly AdminKybAttempt[];
  readonly licensePreviewUrl: string | null;
  readonly supplementPreviewUrls: readonly string[];
}

export interface AdminKybQuery {
  readonly page: number;
  readonly pageSize: number;
  readonly status?: KybStatus;
  readonly tenantId?: string;
  readonly companyName?: string;
  readonly creditCode?: string;
}

function buildQuery(params: AdminKybQuery): string {
  const sp = new URLSearchParams();
  sp.set('page', String(params.page));
  sp.set('pageSize', String(params.pageSize));
  if (params.status) sp.set('status', params.status);
  if (params.tenantId?.trim()) sp.set('tenantId', params.tenantId.trim());
  if (params.companyName?.trim()) sp.set('companyName', params.companyName.trim());
  if (params.creditCode?.trim()) sp.set('creditCode', params.creditCode.trim());
  return sp.toString();
}

export const adminKybApi = {
  list(params: AdminKybQuery): Promise<PagedResult<AdminKybRecord>> {
    return adminFetch<PagedResult<AdminKybRecord>>(`/api/v1/admin/kyb?${buildQuery(params)}`);
  },

  detail(kybId: string): Promise<AdminKybDetail> {
    return adminFetch<AdminKybDetail>(`/api/v1/admin/kyb/${encodeURIComponent(kybId)}`);
  },

  review(kybId: string, body: { decision: 'APPROVE' | 'REJECT'; reviewNote?: string; idempotencyKey: string }): Promise<AdminKybRecord> {
    return adminFetch<AdminKybRecord>(`/api/v1/admin/kyb/${encodeURIComponent(kybId)}/review`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  revoke(kybId: string, body: { reason: string; resetFreeAttempts: boolean; idempotencyKey: string }): Promise<AdminKybRecord> {
    return adminFetch<AdminKybRecord>(`/api/v1/admin/kyb/${encodeURIComponent(kybId)}/revoke`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
