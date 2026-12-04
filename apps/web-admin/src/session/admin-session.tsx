import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { PermissionCode, UserId } from '@lingshu/shared';
import { ROLE_PERMISSIONS } from '@lingshu/shared/permissions';
import { toast } from '@lingshu/ui';
import {
  adminAuthApi,
  registerAdminSessionExpiredHandler,
  type AdminAuthPayload,
} from '../api-client';

export interface AdminSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: 'platform_admin';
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

  const applyAdminPayload = useCallback((payload: AdminAuthPayload) => {
    setRemoteUser({
      id: payload.user.id,
      name: payload.user.displayName,
      role: 'platform_admin',
    });
    setRemotePermissions(
      payload.permissions.length > 0 ? payload.permissions : ROLE_PERMISSIONS.platform_admin,
    );
    setRemoteStatus('authenticated');
  }, []);

  const refreshSession = useCallback(async () => {
    if (hasOverride) return;
    try {
      const payload = await adminAuthApi.getMe();
      applyAdminPayload(payload);
    } catch {
      setRemoteUser(null);
      setRemoteStatus('unauthenticated');
    }
  }, [hasOverride, applyAdminPayload]);

  useEffect(() => {
    registerAdminSessionExpiredHandler(() => {
      setRemoteUser(null);
      setRemoteStatus('unauthenticated');
      const path = typeof window !== 'undefined' ? window.location.pathname : '';
      if (path !== '/login') {
        toast.warning('登录状态已过期，请重新登录', { id: 'admin-session-expired' });
      }
    });
    return () => registerAdminSessionExpiredHandler(null);
  }, []);

  useEffect(() => {
    if (hasOverride) return;
    void refreshSession();
  }, [hasOverride, refreshSession]);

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
    } catch {
      // 会话已过期时仍清空本地状态
    }
    setRemoteUser(null);
    setRemotePermissions([]);
    setRemoteStatus('unauthenticated');
    toast.success('已退出管理控制台');
  }, [props.initialOverride]);

  const value = useMemo<AdminSessionValue>(
    () => ({
      status,
      user,
      permissions,
      applyAdminPayload,
      refreshSession,
      logout: handleLogout,
    }),
    [status, user, permissions, applyAdminPayload, refreshSession, handleLogout],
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
