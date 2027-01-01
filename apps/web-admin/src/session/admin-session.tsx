import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { PermissionCode, UserId } from '@lingshu/shared';
import { ROLE_PERMISSIONS } from '@lingshu/shared/permissions';
import { toast } from '@lingshu/ui';
import {
  adminAuthApi,
  ApiHttpError,
  openAdminForbiddenPage,
  registerAdminSessionExpiredHandler,
  type AdminAuthPayload,
} from '../api-client';
import { isTransientAdminSessionProbe, SESSION_PROBE_RETRY_MS } from './session-probe';

export interface AdminSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  /** 首次进入时服务不可达。已登录态不会因此被清掉，恢复后自动继续。 */
  readonly connectionIssue: boolean;
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: 'platform_admin';
    /** 登录手机号（账号菜单脱敏展示） */
    readonly mobile?: string;
  } | null;
  readonly permissions: readonly PermissionCode[];
  readonly applyAdminPayload: (payload: AdminAuthPayload) => void;
  readonly refreshSession: () => Promise<void>;
  readonly logout: () => Promise<void>;
}

export interface AdminSessionOverride {
  status?: AdminSessionValue['status'];
  user?: AdminSessionValue['user'];
  permissions?: readonly PermissionCode[];
  logout?: () => Promise<void> | void;
}

const AdminSessionContext = createContext<AdminSessionValue | null>(null);

/**
 * 管理端真实会话上下文提供者（CHG-03）：
 * - 运行时启动调用 GET /api/v1/admin/auth/me 拉取真实 Cookie Session；
 * - 退出调用 POST /api/v1/admin/auth/logout；
 * - 单测可通过 initialOverride 注入确定态。
 */
export function AdminSessionProvider(props: {
  children: ReactNode;
  initialOverride?: AdminSessionOverride;
}) {
  const hasOverride = props.initialOverride !== undefined;

  const [remoteStatus, setRemoteStatus] = useState<AdminSessionValue['status']>(
    hasOverride ? (props.initialOverride?.status ?? 'authenticated') : 'loading',
  );
  const [remoteUser, setRemoteUser] = useState<AdminSessionValue['user']>(null);
  const [remotePermissions, setRemotePermissions] = useState<readonly PermissionCode[]>([]);
  const [connectionIssue, setConnectionIssue] = useState(false);
  /** 仅在已经进入过登录态后，401 才提示“登录失效”；首次打开未登录页保持静默。 */
  const hadAuthenticatedSessionRef = useRef(
    hasOverride && (props.initialOverride?.status ?? 'authenticated') === 'authenticated',
  );

  const applyAdminPayload = useCallback((payload: AdminAuthPayload) => {
    setRemoteUser({
      id: payload.user.id,
      name: payload.user.displayName,
      role: 'platform_admin',
      mobile: payload.user.mobile,
    });
    setRemotePermissions(
      payload.permissions.length > 0 ? payload.permissions : ROLE_PERMISSIONS.platform_admin,
    );
    setRemoteStatus('authenticated');
    setConnectionIssue(false);
    hadAuthenticatedSessionRef.current = true;
  }, []);

  const markRemoteSignedOut = useCallback(() => {
    setRemoteUser(null);
    setRemoteStatus('unauthenticated');
    setConnectionIssue(false);
  }, []);

  const probeRemoteSession = useCallback(async (): Promise<boolean> => {
    try {
      applyAdminPayload(await adminAuthApi.getMe());
      setConnectionIssue(false);
      return false;
    } catch (error) {
      if (isTransientAdminSessionProbe(error)) {
        setConnectionIssue(true);
        return true;
      }
      setConnectionIssue(false);
      if (error instanceof ApiHttpError && error.status === 403) {
        // 403 不退出登录。权限类请求已在 fetch 里进入无权限页；探测本身的其它 403 同样过去。
        setRemoteStatus('authenticated');
        if (!error.opensForbidden) openAdminForbiddenPage();
        return false;
      }
      markRemoteSignedOut();
      return false;
    }
  }, [applyAdminPayload, markRemoteSignedOut]);

  const refreshSession = useCallback(async () => {
    if (hasOverride) return;
    await probeRemoteSession();
  }, [hasOverride, probeRemoteSession]);

  useEffect(() => {
    registerAdminSessionExpiredHandler((message) => {
      const notifyRuntimeExpiry = hadAuthenticatedSessionRef.current;
      hadAuthenticatedSessionRef.current = false;
      setRemoteUser(null);
      setRemoteStatus('unauthenticated');
      const path = typeof window !== 'undefined' ? window.location.pathname : '';
      if (notifyRuntimeExpiry && path !== '/login') {
        toast.warning(message?.trim() || '登录失效，请重新登录', {
          id: 'admin-session-expired',
        });
      }
    });
    return () => registerAdminSessionExpiredHandler(null);
  }, []);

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

  const status = hasOverride ? (props.initialOverride?.status ?? 'authenticated') : remoteStatus;
  const user: AdminSessionValue['user'] = hasOverride
    ? props.initialOverride?.user !== undefined
      ? props.initialOverride.user
      : status === 'authenticated'
        ? {
            id: 'usr_admin_dev' as UserId,
            name: '平台管理员',
            role: 'platform_admin',
          }
        : null
    : remoteUser;
  const permissions: readonly PermissionCode[] = hasOverride
    ? (props.initialOverride?.permissions ?? (user ? ROLE_PERMISSIONS.platform_admin : []))
    : remotePermissions;

  const handleLogout = useCallback(async () => {
    if (props.initialOverride?.logout) {
      await props.initialOverride.logout();
      return;
    }
    try {
      await adminAuthApi.logout();
    } catch (err) {
      // 仅当服务端明确返回 401（会话已失效）时视作已退出；网络异常或 5xx 严禁吞错伪报成功（D-05）
      if (!(err instanceof ApiHttpError && err.status === 401)) {
        toast.error('退出登录请求未到达服务器，服务端会话可能仍有效，请检查网络后重试');
        return;
      }
    }
    setRemoteUser(null);
    setRemotePermissions([]);
    setRemoteStatus('unauthenticated');
    setConnectionIssue(false);
    hadAuthenticatedSessionRef.current = false;
    toast.success('已退出管理控制台');
  }, [props.initialOverride]);

  const value = useMemo<AdminSessionValue>(
    () => ({
      status,
      connectionIssue: hasOverride ? false : connectionIssue,
      user,
      permissions,
      applyAdminPayload,
      refreshSession,
      logout: handleLogout,
    }),
    [status, connectionIssue, hasOverride, user, permissions, applyAdminPayload, refreshSession, handleLogout],
  );

  return (
    <AdminSessionContext.Provider value={value}>
      {props.children}
    </AdminSessionContext.Provider>
  );
}

export function useAdminSession(): AdminSessionValue {
  const ctx = useContext(AdminSessionContext);
  if (!ctx) {
    throw new Error('useAdminSession 必须在 AdminSessionProvider 内调用');
  }
  return ctx;
}
