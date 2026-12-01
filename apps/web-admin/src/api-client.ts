import type { ApiResult, PermissionCode, TenantId, UserId } from '@lingshu/shared';
import type { ErrorPageVariant } from '@lingshu/ui';

export interface AdminAuthPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: 'platform_admin';
  };
  readonly tenantId: TenantId;
  readonly permissions: readonly PermissionCode[];
}

type AdminSessionExpiredListener = () => void;
let adminSessionExpiredListener: AdminSessionExpiredListener | null = null;

export function registerAdminSessionExpiredHandler(listener: AdminSessionExpiredListener | null): void {
  adminSessionExpiredListener = listener;
}

export class ApiHttpError extends Error {
  readonly status: number | 'network';
  readonly code?: string;

  constructor(status: number | 'network', message: string, code?: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
  }
}

/** 将请求异常准确映射为 ErrorPage 的 6 类标准变体 */
export function mapErrorToVariant(error: unknown): ErrorPageVariant {
  if (error instanceof ApiHttpError) {
    if (error.status === 'network') return 'network';
    if (error.status === 401) return '401';
    if (error.status === 403) return '403';
    if (error.status === 404) return '404';
    if (error.status === 429) return '429';
    return '500';
  }
  return '500';
}

export async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === 'string') headers.set('content-type', 'application/json');

  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: 'include' });
  } catch {
    throw new ApiHttpError('network', '无法连接到服务器，请检查您的网络连接');
  }

  const payload: unknown = await response.json().catch(() => undefined);
  if (typeof payload === 'object' && payload !== null && 'ok' in payload) {
    if (response.ok && payload.ok === true && 'data' in payload) {
      return (payload as Extract<ApiResult<T>, { ok: true }>).data;
    }
    if (
      payload.ok === false &&
      'error' in payload &&
      typeof payload.error === 'object' &&
      payload.error !== null &&
      'message' in payload.error &&
      typeof payload.error.message === 'string'
    ) {
      const code =
        'code' in payload.error && typeof payload.error.code === 'string'
          ? payload.error.code
          : undefined;
      if (response.status === 401 && code === 'AUTH_SESSION_EXPIRED') {
        adminSessionExpiredListener?.();
      }
      throw new ApiHttpError(response.status, payload.error.message, code);
    }
  }
  throw new ApiHttpError(
    response.status,
    response.ok ? '服务器响应格式有误' : `请求失败（${response.status}）`,
  );
}

export const adminAuthApi = {
  login(input: { mobile: string; password: string }) {
    return adminFetch<AdminAuthPayload>('/api/v1/admin/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getMe() {
    return adminFetch<AdminAuthPayload>('/api/v1/admin/auth/me', {
      method: 'GET',
    });
  },

  logout() {
    return adminFetch<{ loggedOut: boolean }>('/api/v1/admin/auth/logout', {
      method: 'POST',
    });
  },

  kickTenant(tenantId: TenantId, reason?: string) {
    return adminFetch<{ tenantId: TenantId; revokedUsers: number; revokedSessions: number }>(
      `/api/v1/admin/tenants/${encodeURIComponent(tenantId)}/kick`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      },
    );
  },
};
