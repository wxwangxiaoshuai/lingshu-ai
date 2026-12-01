import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { AppErrorBoundary, AppToaster, ComingSoonState, PageContainer } from '@lingshu/ui';
import { AdminAppShell } from './layout/AdminAppShell';
import { AdminLoginPage } from './pages/AdminLoginPage';
import { BillingPage } from './pages/BillingPage';
import { OverviewPage } from './pages/OverviewPage';
import { TenantsPage } from './pages/TenantsPage';
import { AdminNotFoundPage, AdminRouteGuard } from './router/route-guard';
import { ADMIN_ALL_ROUTES } from './router/routes';

function AdminComingSoonPage(props: { moduleName: string; description: string }) {
  const navigate = useNavigate();
  return (
    <PageContainer title={props.moduleName} description={props.description}>
      <ComingSoonState
        moduleName={props.moduleName}
        description={props.description}
        homeLabel="系统概览"
        onBackHome={() => void navigate('/overview')}
      />
    </PageContainer>
  );
}

export function App() {
  const placeholderRoutes = ADMIN_ALL_ROUTES.filter((route) => !route.implemented);

  return (
    <AppErrorBoundary>
      <AppToaster />
      <Routes>
        <Route path="/login" element={<AdminLoginPage />} />

        <Route element={<AdminAppShell />}>
          <Route index element={<Navigate to="/overview" replace />} />

          <Route
            path="/overview"
            element={
              <AdminRouteGuard requiredPermissions={['admin.overview.read']}>
                <OverviewPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/tenants"
            element={
              <AdminRouteGuard requiredPermissions={['admin.tenants.manage']}>
                <TenantsPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/billing"
            element={
              <AdminRouteGuard requiredPermissions={['admin.pricing.manage']}>
                <BillingPage />
              </AdminRouteGuard>
            }
          />

          {placeholderRoutes.map((route) => (
            <Route
              key={route.id}
              path={route.path}
              element={
                <AdminRouteGuard requiredPermissions={route.requiredPermissions}>
                  <AdminComingSoonPage
                    moduleName={route.label}
                    description={route.description}
                  />
                </AdminRouteGuard>
              }
            />
          ))}

          <Route path="*" element={<AdminNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
