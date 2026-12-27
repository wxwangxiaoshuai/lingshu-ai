import type {
  AdminMemberCreateBody,
  AdminMemberListItemDto,
  AdminMemberListQuery,
  AdminMemberSecretDto,
  PagedResult,
  UserId,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

function toQuery(params: AdminMemberListQuery): string {
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.status) sp.set('status', params.status);
  sp.set('page', String(params.page ?? 1));
  sp.set('pageSize', String(params.pageSize ?? 20));
  return sp.toString();
}

export const adminMembersApi = {
  list(query: AdminMemberListQuery) {
    return adminFetch<PagedResult<AdminMemberListItemDto>>(`/api/v1/admin/members?${toQuery(query)}`);
  },
  create(body: AdminMemberCreateBody) {
    return adminFetch<AdminMemberSecretDto>('/api/v1/admin/members', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  disable(userId: UserId) {
    return adminFetch<AdminMemberListItemDto>(`/api/v1/admin/members/${userId}/disable`, { method: 'POST' });
  },
  enable(userId: UserId) {
    return adminFetch<AdminMemberListItemDto>(`/api/v1/admin/members/${userId}/enable`, { method: 'POST' });
  },
  resetPassword(userId: UserId) {
    return adminFetch<AdminMemberSecretDto>(`/api/v1/admin/members/${userId}/reset-password`, { method: 'POST' });
  },
  kick(userId: UserId) {
    return adminFetch<{ userId: UserId; revokedSessions: number }>(`/api/v1/admin/auth/users/${userId}/kick`, {
      method: 'POST',
      body: JSON.stringify({ reason: '成员管理强制下线' }),
    });
  },
};
