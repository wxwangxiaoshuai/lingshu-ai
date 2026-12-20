import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Button, Heading, linkClassName, Text, toast } from '@lingshu/ui';
import { merchantAuthApi, MerchantApiError } from '../api-client';
import { captureContext, contextCurrent, finishLogout, pendingLogout } from './browser-context';
import { useMerchantSession } from './merchant-session';

function subscribe(listener: () => void) {
  window.addEventListener('merchant-logout', listener);
  return () => window.removeEventListener('merchant-logout', listener);
}

export async function revokePending() {
  const valid = captureContext();
  try {
    await merchantAuthApi.logout();
  } catch (error) {
    if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return;
    if (!(error instanceof MerchantApiError && error.httpStatus === 401)) {
      if (valid()) {
        toast.warning('网络或服务异常，服务器退出尚未确认，请稍后重试', {
          id: 'merchant-logout-retry',
        });
      }
      return;
    }
  }
  if (!valid()) return;
  finishLogout();
  window.dispatchEvent(new Event('merchant-logout'));
  toast.success('已退出登录');
}

function RetryLogout() {
  const [busy, setBusy] = useState(false);
  if (!useSyncExternalStore(subscribe, pendingLogout)) return null;
  return (
    <div role="status" aria-live="polite" className="flex items-center justify-center gap-3 p-3">
      <Text>本机已退出，服务器退出状态尚未确认</Text>
      <Button type="button" loading={busy} onClick={() => {
        setBusy(true);
        void revokePending().finally(() => setBusy(false));
      }}>重试退出</Button>
    </div>
  );
}

function ScopedClient({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  useEffect(() => () => client.clear(), [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function ContextBoundary({ children }: { children: ReactNode }) {
  const { tenant, user, status, stores, currentStoreId, setCurrentStoreId, logout } = useMerchantSession();
  const key = [status, tenant?.id, user?.id, user?.role, ...stores.map(s => s.id)].join('/');
  const choose = user && !currentStoreId && stores.length > 1;
  return (
    <ScopedClient key={key}>
      {status === 'unauthenticated' && <RetryLogout />}
      {user && !stores.length && (
        <div role="status" aria-live="polite" className="flex items-center justify-center gap-3 p-3">
          <Text>
            {user.role === 'tenant_owner'
              ? '暂无可用门店，请前往门店设置创建或恢复门店'
              : '暂无可用门店，请联系企业主理人'}
          </Text>
          {user.role === 'tenant_owner' && (
            <Link to="/settings/stores" className={linkClassName({ size: 'label' })}>前往门店设置</Link>
          )}
        </div>
      )}
      {choose ? (
        <main className="mx-auto flex max-w-md flex-col gap-3 p-8">
          <Heading level={1}>原门店已不可用，请重新选择门店</Heading>
          {stores.map(store => (
            <Button key={store.id} type="button" onClick={() => setCurrentStoreId(store.id)}>{store.name}</Button>
          ))}
          <Button variant="text" type="button" onClick={() => void logout()}>退出登录</Button>
        </main>
      ) : children}

    </ScopedClient>
  );
}

// 恢复旧历史页前先核对共享身份。后台不可见时不做定时续期。
export function useContextSync(enabled: boolean, refresh: () => Promise<void>) {
  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    function check() {
      if (!contextCurrent()) {
        document.documentElement.style.visibility = 'hidden';
        window.location.reload();
        return false;
      }
      return true;
    }
    function resume() {
      if (document.hidden) { hide(); return; }
      if (!check()) return;
      last = Date.now();
      void refresh().finally(() => {
        if (check() && !document.hidden) {
          requestAnimationFrame(() => {
            if (check() && !document.hidden) document.documentElement.style.visibility = '';
          });
        }
      });
    }
    function activity() {
      if (Date.now() - last > 60000) resume();
    }
    function hide() { document.documentElement.style.visibility = 'hidden'; }
    function restore(event: PageTransitionEvent) { if (event.persisted) resume(); }
    check();
    window.addEventListener('storage', check);
    window.addEventListener('pageshow', restore);
    window.addEventListener('pagehide', hide);
    window.addEventListener('focus', resume);
    window.addEventListener('pointerdown', activity);
    window.addEventListener('keydown', activity);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('storage', check);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pointerdown', activity);
      window.removeEventListener('keydown', activity);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [enabled, refresh]);
}
