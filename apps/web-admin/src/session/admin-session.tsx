import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { UserId } from '@lingshu/shared';
import { toast } from '@lingshu/ui';

export interface AdminSessionValue {
  readonly status: 'loading' | 'authenticated' | 'unauthenticated';
  readonly user: {
    readonly id: UserId;
    readonly name: string;
    readonly role: 'platform_admin';
  } | null;
  readonly logout: () => Promise<void> | void;
}

export interface AdminSessionOverride {
  status?: AdminSessionValue['status'];
  user?: AdminSessionValue['user'];
  logout?: () => Promise<void> | void;
}

function parseDevStatus(): AdminSessionValue['status'] {
  if (!import.meta.env.DEV || typeof window === 'undefined') return 'authenticated';
  const param = new URLSearchParams(window.location.search).get('demoStatus');
  if (param === 'loading' || param === 'unauthenticated') return param;
  return 'authenticated';
}

const AdminSessionContext = createContext<AdminSessionValue | null>(null);

/**
 * 管理端会话上下文提供者
 * 997 退出边界：Feature 997 交付 /api/v1/auth/me 与 Cookie Session 后，
 * 替换本 Provider 内部数据源与 logout 实现，管理端壳层零改造。
 */
export function AdminSessionProvider(props: {
  children: ReactNode;
  initialOverride?: AdminSessionOverride;
}) {
  const devStatus = useMemo(() => parseDevStatus(), []);
  const status = props.initialOverride?.status ?? devStatus;
  const user: AdminSessionValue['user'] =
    props.initialOverride?.user !== undefined
      ? props.initialOverride.user
      : status === 'authenticated'
        ? {
            id: 'usr_admin_dev' as UserId,
            name: '平台管理员',
            role: 'platform_admin',
          }
        : null;

  const value = useMemo<AdminSessionValue>(
    () => ({
      status,
      user,
      logout:
        props.initialOverride?.logout ??
        (() => {
          toast.info('退出登录将在认证底座（Feature 997）上线后启用');
        }),
    }),
    [status, user, props.initialOverride?.logout],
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
