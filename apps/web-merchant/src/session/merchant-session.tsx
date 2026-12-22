import { beginLogout, invalidateScope, PICK_STORE, readStore, resolveSelection, signedOut, writeStore } from './browser-context';
import { revokePending, useContextSync } from './context-boundary';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState, useRef,
  type ReactNode,
} from 'react';
import type {
  MerchantSubscriptionViewDto,
  PlanCode,
  StoreId,
  TenantId,
  TenantStatus,
  UserId,
  UserRole,
} from '@lingshu/shared';
import { hasAnyPermission, hasPermission } from '@lingshu/shared/permissions';
import { toast } from '@lingshu/ui';
import { merchantCreditApi } from '../api/credit-api';
import { merchantSubscriptionApi } from '../api/subscription-api';
import {
  clearStoredMerchantStoreId,

  MerchantApiError,
  merchantAuthApi,
  openMerchantForbiddenPage,
  registerMerchantSessionExpiredHandler,
  type MerchantAuthPayload,
} from '../api-client';
import { isTransientMerchantSessionProbe, SESSION_PROBE_RETRY_MS } from './session-probe';
import { useApprovalBadgePolling } from './use-approval-badge';

export type MerchantRole = Exclude<UserRole, 'platform_admin'>;

export interface StoreSummary {
  readonly id: StoreId;
  readonly name: string;
  readonly city?: string;
}

export interface MerchantTenantInfo {
  readonly id: TenantId;
  readonly name: string;
  readonly status?: TenantStatus;
  readonly isFrozen?: boolean;
  readonly frozenAt?: string | null;
  readonly frozenReason?: string | null;
  readonly planCode: PlanCode;
  readonly planName: string;
  /** 实时净可用积分；auth/me 不含账本，登录后由 refreshCreditBalance 填充，未知时为 null */
  readonly creditBalance: number | null;
  readonly telecomBalanceMicros: number;
  readonly entitlementKeys: readonly string[];
}

export interface KybPromptRequest {
  readonly capabilityName?: string;
  readonly returnLabel?: string;
}

export interface MerchantSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  /** 首次进入时服务不可达。已登录态不会因此被清掉，恢复后自动继续。 */
  readonly connectionIssue: boolean;
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: MerchantRole;
  } | null;
  readonly tenant: MerchantTenantInfo | null;
  readonly stores: readonly StoreSummary[];
  readonly currentStoreId: StoreId | null;
  readonly subscriptionView: MerchantSubscriptionViewDto | null;
  readonly refreshSubscription: () => Promise<void>;
  /** 从积分账本刷新会话内 creditBalance（auth/me 不含实时余额） */
  readonly refreshCreditBalance: () => Promise<void>;
  readonly pendingApprovalCount: number;
  readonly refreshPendingApprovalCount: () => Promise<void>;
  readonly kybPromptOpen: boolean;
  readonly kybPrompt: KybPromptRequest | null;
  readonly openKybPrompt: (request?: KybPromptRequest) => void;
  readonly closeKybPrompt: () => void;
  readonly setCurrentStoreId: (storeId: StoreId) => void;
  readonly applyAuthPayload: (payload: MerchantAuthPayload) => void;
  readonly refreshSession: () => Promise<void>;
  readonly logout: () => Promise<void>;
}

export const MERCHANT_ROLE_LABELS: Record<MerchantRole, string> = {
  tenant_owner: '企业主理人',
  store_manager: '店长',
  store_operator: '门店执行专员',
};

const DEFAULT_STORES: readonly StoreSummary[] = [
  { id: 'st_jingan_01' as StoreId, name: '静安旗舰店', city: '上海' },
  { id: 'st_xuhui_02' as StoreId, name: '徐汇体验店', city: '上海' },
];

const DEFAULT_ENTITLEMENTS: readonly string[] = [
  'workbench',
  'dashboard',
  'agents',
  'content',
  'growth',
  'reach',
  'crm',
  'approvals',
  'knowledge',
];

/**
 * BR-03 门店切换器交互模式判定（纯函数，便于单测）：
 * 仅 1 家门店且角色无 store.manage 权限 → 静态展示，不渲染误导性下拉箭头
 */
export function canSwitchOrManageStore(
  role: MerchantRole,
  stores: readonly StoreSummary[],
): boolean {
  return stores.length > 1 || hasPermission(role, 'store.manage');
}

function mapPayloadToState(payload: MerchantAuthPayload) {
  const isTrial = payload.tenant.status === 'INACTIVE' || payload.tenant.status === 'TRIAL';
  return {
    user: {
      id: payload.user.id,
      name: payload.user.displayName,
      role: payload.user.role,
    },
    tenant: {
      id: payload.tenant.id,
      name: payload.tenant.name,
      status: payload.tenant.status,
      isFrozen: Boolean(payload.tenant.isFrozen),
      frozenAt: payload.tenant.frozenAt ?? null,
      frozenReason: payload.tenant.frozenReason ?? null,
      planCode: (payload.tenant.planCode ?? (isTrial ? 'TRIAL' : 'PRO')) as PlanCode,
      planName: payload.tenant.planName ?? (isTrial ? '面试体验版' : '全能增长小队'),
      creditBalance: null,
      telecomBalanceMicros: 0,
      entitlementKeys: DEFAULT_ENTITLEMENTS,
    },
    stores: payload.stores.map((s) => ({
      id: s.id,
      name: s.name,
      city: s.city || undefined,
    })),
    currentStoreId: payload.currentStoreId ?? payload.stores[0]?.id ?? null,
  };
}

const MerchantSessionContext = createContext<MerchantSessionValue | null>(null);

export interface MerchantSessionOverride {
  status?: MerchantSessionValue['status'];
  user?: MerchantSessionValue['user'];
  tenant?: MerchantTenantInfo | null;
  stores?: readonly StoreSummary[];
  currentStoreId?: StoreId | null;
  subscriptionView?: MerchantSubscriptionViewDto | null;
  refreshSubscription?: () => Promise<void>;
  pendingApprovalCount?: number;
  refreshPendingApprovalCount?: () => Promise<void>;
  logout?: () => Promise<void> | void;
}

/**
 * 商家端真实会话上下文提供者（CHG-03）：
 * - 生产/运行时启动调用 GET /api/v1/auth/me 拉取真实 Cookie Session；
 * - 退出调用 POST /api/v1/auth/logout 并清空本地状态；
 * - 单测可通过 initialOverride 注入确定态，避免依赖网络。
 */
export function MerchantSessionProvider(props: {
  children: ReactNode;
  initialOverride?: MerchantSessionOverride;
}) {
  const hasOverride = props.initialOverride !== undefined;

  const [remoteStatus, setRemoteStatus] = useState<MerchantSessionValue['status']>(
    hasOverride ? (props.initialOverride?.status ?? 'authenticated') : 'loading',
  );
  const [remoteUser, setRemoteUser] = useState<MerchantSessionValue['user']>(null);
  const [remoteTenant, setRemoteTenant] = useState<MerchantTenantInfo | null>(null);
  const [remoteStores, setRemoteStores] = useState<readonly StoreSummary[]>([]);
  const [remoteSubscriptionView, setRemoteSubscriptionView] =
    useState<MerchantSubscriptionViewDto | null>(null);
  const [kybPromptOpen, setKybPromptOpen] = useState(false);
  const [kybPrompt, setKybPrompt] = useState<KybPromptRequest | null>(null);
  const [connectionIssue, setConnectionIssue] = useState(false);

  const stores = useMemo<readonly StoreSummary[]>(() => {
    if (hasOverride) {
      return props.initialOverride?.stores ?? DEFAULT_STORES;
    }
    return remoteStores;
  }, [hasOverride, props.initialOverride?.stores, remoteStores]);

  const [selectedStoreId, setSelectedStoreId] = useState<StoreId | null>(() => {
    if (props.initialOverride?.currentStoreId !== undefined) {
      return props.initialOverride.currentStoreId;
    }
    const stored = readStore();
    if (stored) return stored as StoreId;
    return hasOverride ? (props.initialOverride?.stores ?? DEFAULT_STORES)[0]?.id ?? null : null;
  });

  const permissions = useRef('');
  /** 仅在已经进入过登录态后，401 才提示“登录失效”；首次打开未登录页保持静默。 */
  const hadAuthenticatedSessionRef = useRef(
    hasOverride && (props.initialOverride?.status ?? 'authenticated') === 'authenticated',
  );
  const applyAuthPayload = useCallback((payload: MerchantAuthPayload) => {
    const mapped = mapPayloadToState(payload);
    setRemoteUser(mapped.user);
    setRemoteTenant(mapped.tenant);
    setRemoteStores(mapped.stores);
    // R-1：getMe() 为防脏 X-Store-Id 永久 403 不带头，此处按返回的合法 stores 列表校对本地已选门店
    const stored = readStore();
    const ids = mapped.stores.map(store => store.id);
    const scope = [mapped.tenant.id, mapped.user.id, mapped.user.role, ...ids].join('/');
    if (permissions.current && permissions.current !== scope) {
      invalidateScope();
      setKybPromptOpen(false);
      setRemoteSubscriptionView(null);
      toast.dismiss();
    }
    permissions.current = scope;
    const choice = resolveSelection(ids, stored, mapped.currentStoreId);
    if (choice) writeStore(choice);
    else clearStoredMerchantStoreId();
    setSelectedStoreId(choice === PICK_STORE ? null : choice as StoreId | null);
    setRemoteStatus('authenticated');
    setConnectionIssue(false);
    hadAuthenticatedSessionRef.current = true;
  }, []);

  const markRemoteSignedOut = useCallback(() => {
    setKybPromptOpen(false);
    setKybPrompt(null);
    setRemoteUser(null);
    setRemoteTenant(null);
    setRemoteStores([]);
    setRemoteSubscriptionView(null);
    setRemoteStatus('unauthenticated');
    setConnectionIssue(false);
  }, []);

  const probe = useCallback(async (): Promise<boolean> => {
    if (signedOut()) { markRemoteSignedOut(); return false; }
    try {
      applyAuthPayload(await merchantAuthApi.getMe());
      setConnectionIssue(false);
      return false;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
      if (isTransientMerchantSessionProbe(error)) {
        setConnectionIssue(true);
        return true;
      }
      setConnectionIssue(false);
      if (error instanceof MerchantApiError && error.httpStatus === 403 && !error.sessionEnded) {
        // 403 不退出登录。权限类请求已在 fetch 里进入无权限页；探测本身的其它 403 同样过去，避免停在骨架。
        setRemoteStatus('authenticated');
        if (!error.opensForbidden) openMerchantForbiddenPage();
        return false;
      }
      markRemoteSignedOut();
      return false;
    }
  }, [applyAuthPayload, markRemoteSignedOut]);

  const inflight = useRef<Promise<boolean> | null>(null);
  const probeRemoteSession = useCallback(() => {
    inflight.current ??= probe().finally(() => { inflight.current = null; });
    return inflight.current;
  }, [probe]);
  const refreshSession = useCallback(async () => {
    if (hasOverride) return;
    await probeRemoteSession();
  }, [hasOverride, probeRemoteSession]);

  useContextSync(!hasOverride, refreshSession);
  useEffect(() => {
    registerMerchantSessionExpiredHandler((message) => {
      const notifyRuntimeExpiry = hadAuthenticatedSessionRef.current;
      hadAuthenticatedSessionRef.current = false;
      invalidateScope();
      clearStoredMerchantStoreId();
      setSelectedStoreId(null);
      markRemoteSignedOut();
      const path = typeof window !== 'undefined' ? window.location.pathname : '';
      const isAuthPage =
        path === '/login' ||
        path === '/register' ||
        path === '/forgot-password' ||
        path.startsWith('/invite/');
      if (notifyRuntimeExpiry && !isAuthPage) {
        toast.warning(message?.trim() || '登录失效，请重新登录', {
          id: 'merchant-session-expired',
        });
      }
    });
    return () => registerMerchantSessionExpiredHandler(null);
  }, [markRemoteSignedOut]);

  useEffect(() => {
    if (hasOverride) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = () => {
      void probeRemoteSession().then((retry) => {
        if (stopped || !retry) return;
        timer = setTimeout(run, SESSION_PROBE_RETRY_MS);
      });
    };
    run();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [hasOverride, probeRemoteSession]);

  const currentStoreId = useMemo<StoreId | null>(() => {
    if (selectedStoreId && stores.some((s) => s.id === selectedStoreId)) {
      return selectedStoreId;
    }
    return hasOverride ? stores[0]?.id ?? null : null;
  }, [hasOverride, selectedStoreId, stores]);

  const setCurrentStoreId = useCallback(
    (storeId: StoreId) => {
      setSelectedStoreId(storeId);
      writeStore(storeId);
      // P2-2：切换门店后同步校验并刷新会话数据
      if (!hasOverride) {
        void refreshSession();
      }
    },
    [hasOverride, refreshSession],
  );

  const status = hasOverride ? (props.initialOverride?.status ?? 'authenticated') : remoteStatus;

  const user: MerchantSessionValue['user'] = hasOverride
    ? props.initialOverride?.user !== undefined
      ? props.initialOverride.user
      : status === 'authenticated'
        ? {
            id: 'usr_merchant_demo' as UserId,
            name: '林晚晴',
            role: 'tenant_owner',
          }
        : null
    : remoteUser;

  const tenant: MerchantTenantInfo | null = hasOverride
    ? props.initialOverride?.tenant !== undefined
      ? props.initialOverride.tenant
      : status === 'authenticated'
        ? {
            id: 'tn_demo_01' as TenantId,
            name: '星辰美业连锁',
            status: 'ACTIVE',
            planCode: 'PRO',
            planName: '全能增长小队',
            creditBalance: 12800,
            telecomBalanceMicros: 368_500_000,
            entitlementKeys: DEFAULT_ENTITLEMENTS,
          }
        : null
    : remoteTenant;

  const handleLogout = useCallback(async () => {
    hadAuthenticatedSessionRef.current = false;
    clearStoredMerchantStoreId();
    setSelectedStoreId(null);
    if (props.initialOverride?.logout) {
      await props.initialOverride.logout();
      return;
    }
    markRemoteSignedOut();
    toast.dismiss();
    try {
      if (!beginLogout()) { window.location.reload(); return; }
    } catch {
      toast.warning('浏览器存储不可用，服务器退出未确认，请关闭其他标签页后重新登录');
      return;
    }
    void revokePending();
  }, [props.initialOverride, markRemoteSignedOut]);

  const openKybPrompt = useCallback((request?: KybPromptRequest) => {
    setKybPrompt(request ?? null);
    setKybPromptOpen(true);
  }, []);
  const closeKybPrompt = useCallback(() => setKybPromptOpen(false), []);

  const remoteUserRole = remoteUser?.role ?? null;
  const remoteTenantId = remoteTenant?.id ?? null;

  const refreshSubscription = useCallback(async () => {
    if (props.initialOverride?.refreshSubscription) {
      await props.initialOverride.refreshSubscription();
      return;
    }
    if (hasOverride) return;
    if (remoteStatus !== 'authenticated' || !remoteUserRole || !hasPermission(remoteUserRole, 'billing.view')) {
      setRemoteSubscriptionView(null);
      return;
    }
    try {
      const data = await merchantSubscriptionApi.getCurrent();
      setRemoteSubscriptionView(data);
    } catch {
      // D-01 / FR-07：403 或网络抖动静默降级，不弹误导性错误提示
    }
  }, [hasOverride, props.initialOverride, remoteStatus, remoteUserRole]);

  const refreshCreditBalance = useCallback(async () => {
    if (hasOverride) return;
    if (remoteStatus !== 'authenticated' || !remoteUserRole || !hasPermission(remoteUserRole, 'billing.view')) {
      return;
    }
    try {
      const summary = await merchantCreditApi.getSummary();
      setRemoteTenant((prev) =>
        prev
          ? {
              ...prev,
              creditBalance: summary.signedNetAvailablePoints,
            }
          : prev,
      );
    } catch {
      // 账本接口短暂失败时保留上次快照，避免误报「积分不足」
    }
  }, [hasOverride, remoteStatus, remoteUserRole]);

  useEffect(() => {
    if (hasOverride) return;
    if (remoteStatus !== 'authenticated' || !remoteUserRole) {
      setRemoteSubscriptionView(null);
      return;
    }
    if (!hasPermission(remoteUserRole, 'billing.view')) {
      setRemoteSubscriptionView(null);
      return;
    }
    void refreshSubscription();
    void refreshCreditBalance();
  }, [hasOverride, remoteStatus, remoteUserRole, remoteTenantId, refreshSubscription, refreshCreditBalance]);

  const subscriptionView = hasOverride
    ? (props.initialOverride?.subscriptionView ?? null)
    : remoteSubscriptionView;

  const canPollApprovalBadge = Boolean(
    !hasOverride &&
      status === 'authenticated' &&
      user &&
      hasAnyPermission(user.role, ['content.publish', 'lead.handoff']),
  );
  const approvalBadge = useApprovalBadgePolling({
    enabled: canPollApprovalBadge,
    currentStoreId,
  });

  const refreshPendingApprovalCount = useCallback(async () => {
    if (props.initialOverride?.refreshPendingApprovalCount) {
      await props.initialOverride.refreshPendingApprovalCount();
      return;
    }
    if (hasOverride) return;
    await approvalBadge.refresh();
  }, [approvalBadge, hasOverride, props.initialOverride]);

  const value = useMemo<MerchantSessionValue>(
    () => ({
      status,
      connectionIssue: hasOverride ? false : connectionIssue,
      user,
      tenant,
      stores,
      currentStoreId,
      subscriptionView,
      refreshSubscription,
      refreshCreditBalance,
      pendingApprovalCount: hasOverride
        ? (props.initialOverride?.pendingApprovalCount ?? 0)
        : approvalBadge.count,
      refreshPendingApprovalCount,
      kybPromptOpen,
      kybPrompt,
      openKybPrompt,
      closeKybPrompt,
      setCurrentStoreId,
      applyAuthPayload,
      refreshSession,
      logout: handleLogout,
    }),
    [
      status,
      connectionIssue,
      hasOverride,
      user,
      tenant,
      stores,
      currentStoreId,
      subscriptionView,
      refreshSubscription,
      refreshCreditBalance,
      props.initialOverride?.pendingApprovalCount,
      approvalBadge.count,
      refreshPendingApprovalCount,
      kybPromptOpen,
      kybPrompt,
      openKybPrompt,
      closeKybPrompt,
      setCurrentStoreId,
      applyAuthPayload,
      refreshSession,
      handleLogout,
    ],
  );

  return (
    <MerchantSessionContext.Provider value={value}>
      {props.children}
    </MerchantSessionContext.Provider>
  );
}

export function useMerchantSession(): MerchantSessionValue {
  const ctx = useContext(MerchantSessionContext);
  if (!ctx) {
    throw new Error('useMerchantSession 必须在 MerchantSessionProvider 内调用');
  }
  return ctx;
}

export function useMerchantReadOnly() {
  const {tenant}=useMerchantSession();
  return !!tenant?.isFrozen || tenant?.status==='FROZEN_READONLY';
}
