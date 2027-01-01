import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { AdminSessionProvider, useAdminSession } from './session/admin-session';
import './index.css';

/** 按登录态与管理员 ID 隔离 React Query 缓存，退出/换号立即清空防跨账号串读（D-05） */
function AdminScopedQueryClient({ children }: { readonly children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  useEffect(() => () => { client.clear(); }, [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function AdminSessionQueryBoundary({ children }: { readonly children: ReactNode }) {
  const { status, user } = useAdminSession();
  const scopeKey = status === 'authenticated' && user ? `auth:${user.id}` : status;
  return <AdminScopedQueryClient key={scopeKey}>{children}</AdminScopedQueryClient>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AdminSessionProvider>
        <AdminSessionQueryBoundary>
          <App />
        </AdminSessionQueryBoundary>
      </AdminSessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
