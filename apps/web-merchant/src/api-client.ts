import { toast } from '@lingshu/ui';
import {
  shouldEndPortalSession,
  shouldOpenForbiddenPage,
  type ErrorAction,
  type ErrorCode,
} from '@lingshu/shared';
import type {
  MerchantSubRole,
  PermissionCode,
  PlanCode,
  SmsScene,
  StoreId,
  StoreStatus,
  TeamInviteId,
  TeamInviteStatus,
  TeamJoinRequestId,
  TeamJoinRequestStatus,
  TenantId,
  TenantIndustry,
  TenantStatus,
  UserId,
  UserRole,
  UserStatus,
} from '@lingshu/shared';

export const MERCHANT_STORE_STORAGE_KEY = 'ls.merchant.currentStoreId';

type SessionExpiredListener = (message?: string) => void;
type ForbiddenListener = () => void;
let merchantSessionExpiredListener: SessionExpiredListener | null = null;
let merchantForbiddenListener: ForbiddenListener | null = null;

export function registerMerchantSessionExpiredHandler(listener: SessionExpiredListener | null): void {
  merchantSessionExpiredListener = listener;
}

export function registerMerchantForbiddenHandler(listener: ForbiddenListener | null): void {
  merchantForbiddenListener = listener;
}

export function openMerchantForbiddenPage(): void {
  merchantForbiddenListener?.();
}

export function clearStoredMerchantStoreId(): void {
  try {
    globalThis.localStorage?.removeItem(MERCHANT_STORE_STORAGE_KEY);
  } catch {
    // 隐私模式降级
  }
}

export interface MerchantStoreDto {
  readonly id: StoreId;
  readonly name: string;
  readonly city: string;
  readonly address: string;
  readonly status: StoreStatus;
}

export interface MerchantAuthPayload {
  readonly user: {
    readonly id: UserId;
    readonly mobile: string;
    readonly displayName: string;
    readonly role: Exclude<UserRole, 'platform_admin'>;
    readonly storeId?: StoreId;
  };
  readonly tenant: {
    readonly id: TenantId;
    readonly name: string;
    readonly industry: string;
    readonly status: TenantStatus;
    readonly isFrozen?: boolean;
    readonly frozenAt?: string | null;
    readonly frozenReason?: string | null;
    readonly planCode?: PlanCode;
    readonly planName?: string;
  };
  readonly stores: readonly MerchantStoreDto[];
  readonly currentStoreId?: StoreId;
  readonly permissions: readonly PermissionCode[];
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

export interface TeamMemberDto {
  readonly id: UserId;
  readonly mobile: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly roleLabel: string;
  readonly storeId: StoreId | null;
  readonly storeName: string | null;
  readonly storeStatus: StoreStatus | null;
  readonly status: UserStatus;
  readonly createdAt: string;
}

export interface SubAccountQuotaSummaryDto {
  readonly activeCount: number;
  readonly maxSubAccounts: number;
  readonly planCode: PlanCode;
  readonly planName: string;
}

export interface TeamInviteDto {
  readonly id: TeamInviteId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly token: string;
  readonly invitePath: string;
  readonly status: TeamInviteStatus;
  readonly expiresAt: string;
  readonly requestCount: number;
  readonly createdAt: string;
}

export interface TeamJoinRequestDto {
  readonly id: TeamJoinRequestId;
  readonly inviteId: TeamInviteId;
  readonly storeId: StoreId;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly mobile: string;
  readonly displayName: string;
  readonly status: TeamJoinRequestStatus;
  readonly rejectReason: string | null;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface PublicInviteMetaDto {
  readonly tenantName: string;
  readonly storeName: string;
  readonly role: MerchantSubRole;
  readonly roleLabel: string;
  readonly expiresAt: string;
}

interface ApiSuccessEnvelope<T> {
  readonly ok: true;
  readonly data: T;
  readonly traceId: string;
}

interface ApiErrorEnvelope {
  readonly ok: false;
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly action?: ErrorAction;
    readonly fieldErrors?: Record<string, string[]>;
    readonly meta?: Record<string, unknown>;
  };
  readonly traceId: string;
}

export class MerchantApiError extends Error {
  readonly code: ErrorCode | 'NETWORK_ERROR';
  readonly httpStatus: number;
  readonly action?: ErrorAction;
  readonly fieldErrors?: Record<string, string[]>;
  readonly meta?: Record<string, unknown>;
  /** 会话已结束并正在回登录页，调用方不要再铺红色错误。 */
  readonly sessionEnded: boolean;
  /** 正在进入无权限页，调用方不要再铺红色错误。 */
  readonly opensForbidden: boolean;

  constructor(opts: {
    code: ErrorCode | 'NETWORK_ERROR';
    httpStatus: number;
    message: string;
    action?: ErrorAction;
    fieldErrors?: Record<string, string[]>;
    meta?: Record<string, unknown>;
    sessionEnded?: boolean;
    opensForbidden?: boolean;
  }) {
    super(opts.message);
    this.name = 'MerchantApiError';
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    this.action = opts.action;
    this.fieldErrors = opts.fieldErrors;
    this.meta = opts.meta;
    this.sessionEnded = opts.sessionEnded ?? false;
    this.opensForbidden = opts.opensForbidden ?? false;
  }
}

/** 商家端通用 API 异常分发器（D-07）：业务仅声明关心的 ErrorCode，其余系统/网络异常统一兜底 */
export function handleMerchantApiError(
  err: unknown,
  options?: {
    readonly byCode?: Partial<Record<ErrorCode, (err: MerchantApiError) => void>>;
    readonly onFallback?: (message: string, err: unknown) => void;
  },
): void {
  if (err instanceof MerchantApiError && (err.sessionEnded || err.opensForbidden)) return;
  if (err instanceof MerchantApiError) {
    const handler = err.code !== 'NETWORK_ERROR' ? options?.byCode?.[err.code] : undefined;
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

function getStoredStoreId(): string | null {
  try {
    return globalThis.localStorage?.getItem(MERCHANT_STORE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export async function merchantFetch<T>(
  path: string,
  init: RequestInit & { skipStoreHeader?: boolean; skipAuthRedirect?: boolean } = {},
): Promise<T> {
  const { skipStoreHeader, skipAuthRedirect, headers: inputHeaders, ...rest } = init;
  const headers = new Headers(inputHeaders);
  if (rest.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (!skipStoreHeader) {
    const storeId = getStoredStoreId();
    if (storeId && !headers.has('X-Store-Id')) {
      headers.set('X-Store-Id', storeId);
    }
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...rest,
      credentials: 'include',
      headers,
    });
  } catch {
    throw new MerchantApiError({
      code: 'NETWORK_ERROR',
      httpStatus: 0,
      message: '网络连接异常，请检查网络后重试',
    });
  }

  let json: ApiSuccessEnvelope<T> | ApiErrorEnvelope | null = null;
  try {
    json = (await res.json()) as ApiSuccessEnvelope<T> | ApiErrorEnvelope;
  } catch {
    json = null;
  }

  if (!res.ok || !json || !json.ok) {
    const errPayload = json && !json.ok ? json.error : undefined;
    const code = errPayload?.code ?? 'SYS_INTERNAL_ERROR';
    const message = errPayload?.message ?? '请求失败，请稍后重试';
    // 401 回登录页；403 只进无权限页。密码错误和业务拒绝留在当前页。
    const sessionEnded = shouldEndPortalSession(res.status, code, Boolean(skipAuthRedirect));
    const opensForbidden = shouldOpenForbiddenPage(res.status, code, Boolean(skipAuthRedirect));
    if (sessionEnded) merchantSessionExpiredListener?.(message);
    if (opensForbidden) openMerchantForbiddenPage();
    throw new MerchantApiError({
      code,
      httpStatus: res.status,
      message,
      action: errPayload?.action,
      fieldErrors: errPayload?.fieldErrors,
      meta: errPayload?.meta,
      sessionEnded,
      opensForbidden,
    });
  }

  return json.data;
}

export const merchantAuthApi = {
  sendSms(input: { mobile: string; scene: SmsScene }) {
    return merchantFetch<{ cooldownSeconds: number }>('/api/v1/merchant/auth/sms/send', {
      method: 'POST',
      skipStoreHeader: true,
      skipAuthRedirect: true,
      body: JSON.stringify(input),
    });
  },

  register(input: {
    mobile: string;
    code: string;
    password: string;
    companyName: string;
    displayName: string;
    industry: TenantIndustry;
  }) {
    return merchantFetch<MerchantAuthPayload>('/api/v1/merchant/auth/register', {
      method: 'POST',
      skipStoreHeader: true,
      skipAuthRedirect: true,
      body: JSON.stringify(input),
    });
  },

  loginByPassword(input: { mobile: string; password: string }) {
    return merchantFetch<MerchantAuthPayload>('/api/v1/merchant/auth/login/password', {
      method: 'POST',
      skipStoreHeader: true,
      skipAuthRedirect: true,
      body: JSON.stringify(input),
    });
  },

  loginBySms(input: { mobile: string; code: string }) {
    return merchantFetch<MerchantAuthPayload>('/api/v1/merchant/auth/login/sms', {
      method: 'POST',
      skipStoreHeader: true,
      skipAuthRedirect: true,
      body: JSON.stringify(input),
    });
  },

  resetPassword(input: { mobile: string; code: string; newPassword: string }) {
    return merchantFetch<{ revokedSessions: number }>('/api/v1/merchant/auth/password/reset', {
      method: 'POST',
      skipStoreHeader: true,
      skipAuthRedirect: true,
      body: JSON.stringify(input),
    });
  },

  getMe() {
    return merchantFetch<MerchantAuthPayload>('/api/v1/merchant/auth/me', {
      method: 'GET',
      skipStoreHeader: true,
    });
  },

  logout() {
    return merchantFetch<{ loggedOut: boolean }>('/api/v1/merchant/auth/logout', {
      method: 'POST',
    });
  },

  checkKybVerification() {
    return merchantFetch<{ verified: true }>('/api/v1/merchant/kyb/verification-check', {
      method: 'GET',
    });
  },
};

export const merchantStoresApi = {
  list() {
    return merchantFetch<{ items: StoreManageItemDto[]; quota: StoreQuotaSummaryDto }>(
      '/api/v1/merchant/stores',
      { method: 'GET', skipStoreHeader: true },
    );
  },

  create(input: { name: string; city?: string; address?: string }) {
    return merchantFetch<{ store: StoreManageItemDto }>('/api/v1/merchant/stores', {
      method: 'POST',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  update(storeId: StoreId, input: { name: string; city?: string; address?: string }) {
    return merchantFetch<{ store: StoreManageItemDto }>(`/api/v1/merchant/stores/${storeId}`, {
      method: 'PATCH',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  freeze(storeId: StoreId) {
    return merchantFetch<{ store: StoreManageItemDto; revokedSessions: number }>(
      `/api/v1/merchant/stores/${storeId}/freeze`,
      { method: 'POST', skipStoreHeader: true },
    );
  },

  restore(storeId: StoreId) {
    return merchantFetch<{ store: StoreManageItemDto }>(
      `/api/v1/merchant/stores/${storeId}/restore`,
      { method: 'POST', skipStoreHeader: true },
    );
  },

  remove(storeId: StoreId) {
    return merchantFetch<{ deleted: true; storeId: StoreId }>(
      `/api/v1/merchant/stores/${storeId}`,
      { method: 'DELETE', skipStoreHeader: true },
    );
  },
};

export const merchantTeamApi = {
  listMembers(params: { keyword?: string; role?: string; status?: string; storeId?: string } = {}) {
    const qs = new URLSearchParams();
    if (params.keyword) qs.set('keyword', params.keyword);
    if (params.role) qs.set('role', params.role);
    if (params.status) qs.set('status', params.status);
    if (params.storeId) qs.set('storeId', params.storeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return merchantFetch<{
      items: TeamMemberDto[];
      quota: SubAccountQuotaSummaryDto;
      pendingJoinRequestCount: number;
    }>(`/api/v1/merchant/team/members${suffix}`, { method: 'GET' });
  },

  createMember(input: { mobile: string; displayName: string; role: MerchantSubRole; storeId: StoreId }) {
    return merchantFetch<{ member: TeamMemberDto; smsSent: boolean }>('/api/v1/merchant/team/members', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateMember(userId: UserId, input: { displayName?: string; role?: MerchantSubRole; storeId?: StoreId }) {
    return merchantFetch<{ member: TeamMemberDto; revokedSessions: number }>(
      `/api/v1/merchant/team/members/${userId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(input),
      },
    );
  },

  disableMember(userId: UserId) {
    return merchantFetch<{ member: TeamMemberDto; revokedSessions: number }>(
      `/api/v1/merchant/team/members/${userId}/disable`,
      { method: 'POST' },
    );
  },

  enableMember(userId: UserId) {
    return merchantFetch<{ member: TeamMemberDto }>(
      `/api/v1/merchant/team/members/${userId}/enable`,
      { method: 'POST' },
    );
  },

  resetPassword(userId: UserId) {
    return merchantFetch<{ userId: UserId; smsSent: boolean; revokedSessions: number }>(
      `/api/v1/merchant/team/members/${userId}/reset-password`,
      { method: 'POST' },
    );
  },

  listInvites() {
    return merchantFetch<{ items: TeamInviteDto[] }>('/api/v1/merchant/team/invites', { method: 'GET' });
  },

  createInvite(input: { role: MerchantSubRole; storeId: StoreId; expiresInHours?: 24 | 168 | 720 }) {
    return merchantFetch<{ invite: TeamInviteDto; invitePath: string }>('/api/v1/merchant/team/invites', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  revokeInvite(inviteId: TeamInviteId) {
    return merchantFetch<{ invite: TeamInviteDto }>(`/api/v1/merchant/team/invites/${inviteId}/revoke`, {
      method: 'POST',
    });
  },

  listJoinRequests(status: 'PENDING' | 'ALL' = 'PENDING') {
    return merchantFetch<{ items: TeamJoinRequestDto[]; pendingCount: number }>(
      `/api/v1/merchant/team/join-requests?status=${status}`,
      { method: 'GET' },
    );
  },

  approveJoinRequest(requestId: TeamJoinRequestId, input: { role?: MerchantSubRole; storeId?: StoreId } = {}) {
    return merchantFetch<{ member: TeamMemberDto; smsSent: boolean }>(
      `/api/v1/merchant/team/join-requests/${requestId}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  rejectJoinRequest(requestId: TeamJoinRequestId, rejectReason?: string) {
    return merchantFetch<{ request: TeamJoinRequestDto }>(
      `/api/v1/merchant/team/join-requests/${requestId}/reject`,
      {
        method: 'POST',
        body: JSON.stringify(rejectReason ? { rejectReason } : {}),
      },
    );
  },
};

export const publicInviteApi = {
  getMeta(token: string) {
    return merchantFetch<PublicInviteMetaDto>(`/api/v1/public/invites/${encodeURIComponent(token)}`, {
      method: 'GET',
      skipStoreHeader: true,
      skipAuthRedirect: true,
    });
  },

  submitJoinRequest(
    token: string,
    input: { mobile: string; code: string; displayName: string; password: string },
  ) {
    return merchantFetch<{ requestId: TeamJoinRequestId; status: 'PENDING' }>(
      `/api/v1/public/invites/${encodeURIComponent(token)}/join-requests`,
      {
        method: 'POST',
        skipStoreHeader: true,
        skipAuthRedirect: true,
        body: JSON.stringify(input),
      },
    );
  },
};
