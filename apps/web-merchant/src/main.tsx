import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { Text } from '@lingshu/ui';
import './index.css';

const MerchantAppRoot = lazy(() =>
  import('./MerchantAppRoot').then((m) => ({ default: m.MerchantAppRoot })),
);
const SidebarPublicRoot = lazy(() =>
  import('./pages/wecom-sidebar/SidebarPublicRoot').then((m) => ({
    default: m.SidebarPublicRoot,
  })),
);

function isSidebarOrPublicMediaPath(pathname: string): boolean {
  return (
    pathname === '/wecom-sidebar' ||
    pathname.startsWith('/wecom-sidebar/') ||
    pathname.startsWith('/p/wecom-media/')
  );
}

const isIsolatedEntry =
  typeof window !== 'undefined' && isSidebarOrPublicMediaPath(window.location.pathname);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center p-6">
            <Text size="label" tone="muted">
              正在加载…
            </Text>
          </div>
        }
      >
        {isIsolatedEntry ? <SidebarPublicRoot /> : <MerchantAppRoot />}
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
