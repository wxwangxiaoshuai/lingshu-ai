import type { AuditLogDetailDto, AuditLogListItemDto, PagedResult } from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminAuditListQuery {
  readonly q?: string;
  readonly action?: string;
  readonly from?: string;
  readonly to?: string;
  readonly allTime?: boolean;
  readonly page?: number;
}

export type AdminAuditListResult = PagedResult<AuditLogListItemDto> & { readonly hasAny: boolean };

function toQuery(params: AdminAuditListQuery): string {
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.action) sp.set('action', params.action);
  if (params.allTime) sp.set('allTime', 'true');
  if (params.from) sp.set('from', params.from);
  if (params.to) sp.set('to', params.to);
  sp.set('page', String(params.page ?? 1));
  sp.set('pageSize', '20');
  return sp.toString();
}

export const adminAuditApi = {
  list(query: AdminAuditListQuery) {
    return adminFetch<AdminAuditListResult>(`/api/v1/admin/audit-logs?${toQuery(query)}`);
  },
  getDetail(id: string) {
    return adminFetch<AuditLogDetailDto>(`/api/v1/admin/audit-logs/${id}`);
  },
};
