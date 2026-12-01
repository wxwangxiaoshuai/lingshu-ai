import type {
  ErrorAction,
  ErrorCode,
  PermissionCode,
  SmsScene,
  StoreId,
  StoreStatus,
  TenantId,
  TenantIndustry,
  TenantStatus,
  UserId,
  UserRole,
} from '@lingshu/shared';

export const MERCHANT_STORE_STORAGE_KEY = 'ls.merchant.currentStoreId';

type SessionExpiredListener = () => void;
let merchantSessionExpiredListener: SessionExpiredListener | null = null;

export function registerMerchantSessionExpiredHandler(listener: SessionExpiredListener | null): void {
  merchantSessionExpiredListener = listener;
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
  };
  readonly stores: readonly MerchantStoreDto[];
  readonly currentStoreId?: StoreId;
  readonly permissions: readonly PermissionCode[];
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
  };
  readonly traceId: string;
}

export class MerchantApiError extends Error {
  readonly code: ErrorCode | 'NETWORK_ERROR';
  readonly httpStatus: number;
  readonly action?: ErrorAction;
  readonly fieldErrors?: Record<string, string[]>;

  constructor(opts: {
    code: ErrorCode | 'NETWORK_ERROR';
    httpStatus: number;
    message: string;
    action?: ErrorAction;
    fieldErrors?: Record<string, string[]>;
  }) {
    super(opts.message);
    this.name = 'MerchantApiError';
    this.code = opts.code;
    this.httpStatus = opts.httpStatus;
    this.action = opts.action;
    this.fieldErrors = opts.fieldErrors;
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
    if (!skipAuthRedirect && res.status === 401 && code === 'AUTH_SESSION_EXPIRED') {
      merchantSessionExpiredListener?.();
    }
    throw new MerchantApiError({
      code,
      httpStatus: res.status,
      message: errPayload?.message ?? '请求失败，请稍后重试',
      action: errPayload?.action,
      fieldErrors: errPayload?.fieldErrors,
    });
  }

  return json.data;
}

export const merchantAuthApi = {
  sendSms(input: { mobile: string; scene: SmsScene }) {
    return merchantFetch<{ cooldownSeconds: number }>('/api/v1/auth/sms/send', {
      method: 'POST',
      skipStoreHeader: true,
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
    return merchantFetch<MerchantAuthPayload>('/api/v1/auth/register', {
      method: 'POST',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  loginByPassword(input: { mobile: string; password: string }) {
    return merchantFetch<MerchantAuthPayload>('/api/v1/auth/login/password', {
      method: 'POST',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  loginBySms(input: { mobile: string; code: string }) {
    return merchantFetch<MerchantAuthPayload>('/api/v1/auth/login/sms', {
      method: 'POST',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  resetPassword(input: { mobile: string; code: string; newPassword: string }) {
    return merchantFetch<{ revokedSessions: number }>('/api/v1/auth/password/reset', {
      method: 'POST',
      skipStoreHeader: true,
      body: JSON.stringify(input),
    });
  },

  getMe() {
    // P0-2：初始化/刷新会话不携带可能跨租户或已冻结的旧 X-Store-Id，避免永久 403 死循环
    return merchantFetch<MerchantAuthPayload>('/api/v1/auth/me', {
      method: 'GET',
      skipStoreHeader: true,
    });
  },

  logout() {
    return merchantFetch<{ loggedOut: boolean }>('/api/v1/auth/logout', {
      method: 'POST',
    });
  },

  checkReachAccess(capability: 'live' | 'outbound_call') {
    return merchantFetch<{ allowed: true; capability: string }>('/api/v1/reach/access-check', {
      method: 'POST',
      body: JSON.stringify({ capability }),
    });
  },
};
