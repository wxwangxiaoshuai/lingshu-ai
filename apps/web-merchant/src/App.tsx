import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { AppErrorBoundary, AppToaster, ComingSoonState, PageContainer } from '@lingshu/ui';
import { MerchantAppShell } from './layout/MerchantAppShell';
import { MerchantAuthPage } from './pages/AuthPlaceholderPage';
import { SettingsIndexRedirect, SettingsLayout } from './pages/SettingsLayout';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { MerchantNotFoundPage, MerchantRouteGuard } from './router/route-guard';
import { MERCHANT_PRIMARY_ROUTES, MERCHANT_SETTINGS_ROUTES } from './router/routes';

function MerchantComingSoonPage(props: {
  moduleName: string;
  description: string;
  wrapped?: boolean;
}) {
  const navigate = useNavigate();
  const content = (
    <ComingSoonState
      moduleName={props.moduleName}
      description={props.description}
      homeLabel="AI 经营总管家"
      onBackHome={() => void navigate('/workbench')}
    />
  );

  if (props.wrapped === false) {
    return content;
  }

  return (
    <PageContainer title={props.moduleName} description={props.description}>
      {content}
    </PageContainer>
  );
}

export function App() {
  const placeholderPrimaryRoutes = MERCHANT_PRIMARY_ROUTES.filter(
    (route) => route.id !== 'workbench' && route.id !== 'settings',
  );

  return (
    <AppErrorBoundary>
      <AppToaster />
      <Routes>
        <Route path="/login" element={<MerchantAuthPage mode="login" />} />
        <Route path="/register" element={<MerchantAuthPage mode="register" />} />

        <Route element={<MerchantAppShell />}>
          <Route index element={<Navigate to="/workbench" replace />} />

          <Route
            path="/workbench"
            element={
              <MerchantRouteGuard requiredPermissions={['workspace.chat']}>
                <WorkbenchPage />
              </MerchantRouteGuard>
            }
          />

          {placeholderPrimaryRoutes.map((route) => (
            <Route
              key={route.id}
              path={route.path}
              element={
                <MerchantRouteGuard
                  requiredPermissions={route.requiredPermissions}
                  entitlementKey={route.entitlementKey}
                  entitlementLabel={route.label}
                >
                  <MerchantComingSoonPage
                    moduleName={route.label}
                    description={route.description}
                  />
                </MerchantRouteGuard>
              }
            />
          ))}

          <Route
            path="/settings"
            element={
              <MerchantRouteGuard
                requiredPermissions={[
                  'store.manage',
                  'team.manage',
                  'kyb.submit',
                  'billing.view',
                  'desktop.bind',
                ]}
              >
                <SettingsLayout />
              </MerchantRouteGuard>
            }
          >
            <Route index element={<SettingsIndexRedirect />} />
            {MERCHANT_SETTINGS_ROUTES.map((sub) => (
              <Route
                key={sub.id}
                path={sub.id}
                element={
                  <MerchantRouteGuard requiredPermissions={[sub.permission]}>
                    <MerchantComingSoonPage
                      moduleName={sub.label}
                      description={sub.description}
                      wrapped={false}
                    />
                  </MerchantRouteGuard>
                }
              />
            ))}
            <Route path="*" element={<MerchantNotFoundPage />} />
          </Route>

          <Route path="*" element={<MerchantNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
