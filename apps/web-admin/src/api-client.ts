import type { AssetCapacity } from '@lingshu/shared';
import {
  shouldEndPortalSession,
  shouldOpenForbiddenPage,
  type ApiResult,
  type ErrorCode,
  type PagedResult,
  type PermissionCode,
  type PlanCode,
  type StoreId,
  type StoreStatus,
  type TenantId,
  type TenantStatus,
  type UserId,
  type UserRole,
  type UserStatus,
} from '@lingshu/shared';
import { toast, type ErrorPageVariant } from '@lingshu/ui';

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

export interface AdminTenantSummaryDto {
  readonly id: TenantId;
  readonly name: string;
  readonly industry: string;
  readonly industryCode?: string;
  readonly ownerMobile?: string | null;
  readonly planCode: PlanCode;
  readonly planName?: string;
  readonly status: TenantStatus;
  readonly isFrozen?: boolean;
  readonly frozenAt?: string | null;
  readonly frozenReason?: string | null;
  readonly storeCount?: number;
  readonly memberCount?: number;
  readonly creditBalance: number;
  readonly telecomBalanceMicros: number;
  readonly createdAt?: string;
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
  readonly quota: {
    readonly planCode: PlanCode;
    readonly planName: string;
    readonly maxDesktopNodes: number;
    readonly maxSocialAccounts: number;
  };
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

type AdminSessionExpiredListener = (message?: string) => void;
type AdminForbiddenListener = () => void;
let adminSessionExpiredListener: AdminSessionExpiredListener | null = null;
let adminForbiddenListener: AdminForbiddenListener | null = null;

export function registerAdminSessionExpiredHandler(listener: AdminSessionExpiredListener | null): void {
  adminSessionExpiredListener = listener;
}

export function registerAdminForbiddenHandler(listener: AdminForbiddenListener | null): void {
  adminForbiddenListener = listener;
}

export function openAdminForbiddenPage(): void {
  adminForbiddenListener?.();
}

export class ApiHttpError extends Error {
  readonly status: number | 'network';
  readonly code?: string;
  /** 后端安全透传的结构化业务上下文（如反向保护 impacts / 契约 violations） */
  readonly meta?: Record<string, unknown>;
  /** 会话已结束并正在回登录页，调用方不要再铺红色错误。 */
  readonly sessionEnded: boolean;
  /** 正在进入无权限页，调用方不要再铺红色错误。 */
  readonly opensForbidden: boolean;

  constructor(
    status: number | 'network',
    message: string,
    code?: string,
    sessionEnded = false,
    opensForbidden = false,
    meta?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
    this.code = code;
    this.meta = meta;
    this.sessionEnded = sessionEnded;
    this.opensForbidden = opensForbidden;
  }
}

/** 管理端通用 API 异常分发器（D-07）：业务仅声明关心的 ErrorCode，其余系统/网络异常统一兜底 */
export function handleAdminApiError(
  err: unknown,
  options?: {
    readonly byCode?: Partial<Record<ErrorCode, (err: ApiHttpError) => void>>;
    readonly onFallback?: (message: string, err: unknown) => void;
  },
): void {
  if (err instanceof ApiHttpError && (err.sessionEnded || err.opensForbidden)) return;
  if (err instanceof ApiHttpError) {
    const handler = err.code ? options?.byCode?.[err.code as ErrorCode] : undefined;
    if (handler) {
      handler(err);
      return;
    }
    if (options?.onFallback) {
      options.onFallback(err.message, err);
    } else {
      toast.error(err.message);
    }
    return;
  }
  const message = err instanceof Error ? err.message : '操作失败，请稍后重试';
  if (options?.onFallback) {
    options.onFallback(message, err);
  } else {
    toast.error(message);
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

export async function adminFetch<T>(
  path: string,
  init: RequestInit & { skipAuthRedirect?: boolean } = {},
): Promise<T> {
  const { skipAuthRedirect, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (typeof rest.body === 'string') headers.set('content-type', 'application/json');

  let response: Response;
  try {
    response = await fetch(path, { ...rest, headers, credentials: 'include' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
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
      const rawDetail =
        'fieldErrors' in payload.error && payload.error.fieldErrors !== undefined
          ? payload.error.fieldErrors
          : 'detail' in payload.error
            ? payload.error.detail
            : undefined;
      const readableDetail = extractReadableErrorDetail(rawDetail);
      const finalMsg = readableDetail
        ? `${payload.error.message}：${readableDetail}`
        : payload.error.message;
      const sessionEnded = shouldEndPortalSession(response.status, code, Boolean(skipAuthRedirect));
      const opensForbidden = shouldOpenForbiddenPage(response.status, code, Boolean(skipAuthRedirect));
      const meta =
        'meta' in payload.error && typeof payload.error.meta === 'object' && payload.error.meta !== null
          ? (payload.error.meta as Record<string, unknown>)
          : undefined;
      if (sessionEnded) adminSessionExpiredListener?.(finalMsg);
      if (opensForbidden) openAdminForbiddenPage();
      throw new ApiHttpError(response.status, finalMsg, code, sessionEnded, opensForbidden, meta);
    }
  }
  const fallbackMessage = response.ok ? '服务器响应格式有误' : `请求失败（${response.status}）`;
  const sessionEnded = shouldEndPortalSession(response.status, undefined, Boolean(skipAuthRedirect));
  const opensForbidden = shouldOpenForbiddenPage(response.status, undefined, Boolean(skipAuthRedirect));
  if (sessionEnded) adminSessionExpiredListener?.(fallbackMessage);
  if (opensForbidden) openAdminForbiddenPage();
  throw new ApiHttpError(response.status, fallbackMessage, undefined, sessionEnded, opensForbidden);
}

/** 提取后端 AppError.validation / Zod 错误明细为可读中文提示，避免仅展示泛化的“请求参数校验失败” */
function extractReadableErrorDetail(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object') return null;
  const rec = detail as Record<string, unknown>;
  const messages: string[] = [];

  const fieldBag =
    rec['fieldErrors'] && typeof rec['fieldErrors'] === 'object'
      ? (rec['fieldErrors'] as Record<string, unknown>)
      : rec;

  for (const val of Object.values(fieldBag)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === 'string' && item.trim()) messages.push(item.trim());
      }
    } else if (typeof val === 'string' && val.trim()) {
      messages.push(val.trim());
    }
  }

  return messages.length > 0 ? messages.slice(0, 3).join('；') : null;
}

export const adminAuthApi = {
  login(input: { mobile: string; password: string }) {
    return adminFetch<AdminAuthPayload>('/api/v1/admin/auth/login', {
      method: 'POST',
      skipAuthRedirect: true,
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
      `/api/v1/admin/auth/tenants/${encodeURIComponent(tenantId)}/kick`,
      {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      },
    );
  },
};

export const adminTenantsApi = {
  list(params: {
    page?: number;
    pageSize?: number;
    keyword?: string;
    status?: string;
    isFrozen?: 'all' | 'true' | 'false';
    industry?: string;
  } = {}) {
    const qs = new URLSearchParams();
    qs.set('page', String(params.page ?? 1));
    qs.set('pageSize', String(params.pageSize ?? 20));
    if (params.keyword) qs.set('keyword', params.keyword);
    if (params.status) qs.set('status', params.status);
    if (params.isFrozen && params.isFrozen !== 'all') qs.set('isFrozen', params.isFrozen);
    if (params.industry) qs.set('industry', params.industry);
    return adminFetch<PagedResult<AdminTenantSummaryDto>>(`/api/v1/admin/tenants?${qs.toString()}`);
  },

  getDetail(tenantId: TenantId) {
    return adminFetch<AdminTenantDetailDto>(`/api/v1/admin/tenants/${encodeURIComponent(tenantId)}`);
  },

  freeze(tenantId: TenantId, reason: string) {
    return adminFetch<{
      tenantId: TenantId;
      status: TenantStatus;
      isFrozen: boolean;
      frozenAt: string | null;
      frozenReason: string | null;
      revokedUsers: number;
      revokedSessions: number;
    }>(`/api/v1/admin/tenants/${encodeURIComponent(tenantId)}/freeze`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  unfreeze(tenantId: TenantId, reason: string) {
    return adminFetch<{
      tenantId: TenantId;
      status: TenantStatus;
      isFrozen: boolean;
      frozenAt: null;
      frozenReason: null;
    }>(`/api/v1/admin/tenants/${encodeURIComponent(tenantId)}/unfreeze`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
};
