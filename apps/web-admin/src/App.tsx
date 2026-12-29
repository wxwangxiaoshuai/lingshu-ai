import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { AppErrorBoundary, AppLoadingView, AppToaster, ComingSoonState, PageContainer } from '@lingshu/ui';
import { AdminAppShell } from './layout/AdminAppShell';
import { AdminLoginPage } from './pages/AdminLoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { TenantsPage } from './pages/TenantsPage';
import { AdminBillingPage } from './pages/billing/AdminBillingPage';
import { AdminOrdersPage } from './pages/orders/AdminOrdersPage';
import { AdminKybPage } from './pages/kyb/AdminKybPage';
import { AdminKybDetailPage } from './pages/kyb/AdminKybDetailPage';
import { LlmGatewayPage } from './pages/llm-gateway/LlmGatewayPage';
import { AdminKbPage } from './pages/kb/AdminKbPage';
import { AdminJobsPage } from './pages/jobs/AdminJobsPage';
import { DesktopNodesPage } from './pages/desktop-nodes/DesktopNodesPage';
import { AuditLogsPage } from './pages/audit/AuditLogsPage';
import { AdminMembersPage } from './pages/members/AdminMembersPage';
import { AdminCompliancePage } from './pages/compliance/AdminCompliancePage';
import { AdminGeoGovernancePage } from './pages/geo/AdminGeoGovernancePage';
import { AdminAgentObservabilityPage } from './pages/agent-observability/AdminAgentObservabilityPage';
import { AdminConnectorsPage } from './pages/connectors/AdminConnectorsPage';
import { AdminOAuthCallbackPage } from './pages/connectors/AdminOAuthCallbackPage';
import { AdminDigitalEmployeesPage } from './pages/agents/AdminDigitalEmployeesPage';
import { AdminAgentDetailPage } from './pages/agents/detail/AdminAgentDetailPage';
import { AdminForbiddenPage, AdminNotFoundPage, AdminRouteGuard } from './router/route-guard';
import { ADMIN_ALL_ROUTES } from './router/routes';

/** 画廊仅开发环境或显式开关时注册，生产默认不暴露（D-11） */
const GALLERY_ENABLED = import.meta.env.DEV || import.meta.env.VITE_UI_GALLERY === 'on';
const GalleryPage = GALLERY_ENABLED ? lazy(() => import('./gallery/GalleryPage')) : null;

function AdminComingSoonPage(props: { moduleName: string; description: string }) {
  const navigate = useNavigate();
  return (
    <PageContainer>
      <ComingSoonState
        variant="admin"
        moduleName={props.moduleName}
        description={props.description}
        hint="可以先回系统概览处理已上线的工作，或用顶部搜索跳到其他功能。"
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
        <Route path="/connectors/oauth/callback" element={<AdminOAuthCallbackPage />} />
        {GalleryPage ? (
          <Route path="/ui-preview" element={<Suspense fallback={<AppLoadingView />}><GalleryPage /></Suspense>} />
        ) : null}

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
            path="/kyb"
            element={
              <AdminRouteGuard requiredPermissions={['admin.kyb.review', 'admin.overview.read']}>
                <AdminKybPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/kyb/:kybId"
            element={
              <AdminRouteGuard requiredPermissions={['admin.kyb.review', 'admin.overview.read']}>
                <AdminKybDetailPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/billing"
            element={
              <AdminRouteGuard requiredPermissions={['admin.pricing.manage']}>
                <AdminBillingPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/orders"
            element={
              <AdminRouteGuard
                requiredPermissions={['admin.overview.read', 'admin.tenants.manage', 'admin.orders.manage']}
              >
                <AdminOrdersPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/llm-gateway"
            element={
              <AdminRouteGuard requiredPermissions={['admin.model_gateway.read']}>
                <LlmGatewayPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/kb"
            element={
              <AdminRouteGuard requiredPermissions={['admin.kb.read']}>
                <AdminKbPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/agent-templates"
            element={
              <AdminRouteGuard requiredPermissions={['admin.agent.read']}>
                <AdminDigitalEmployeesPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/agents/:agentCode"
            element={
              <AdminRouteGuard requiredPermissions={['admin.agent.read']}>
                <AdminAgentDetailPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/connectors"
            element={
              <AdminRouteGuard requiredPermissions={['admin.agent.read']}>
                <AdminConnectorsPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/desktop-nodes"
            element={
              <AdminRouteGuard requiredPermissions={['admin.overview.read']}>
                <DesktopNodesPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/jobs"
            element={
              <AdminRouteGuard requiredPermissions={['admin.jobs.read']}>
                <AdminJobsPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/agent-observability"
            element={
              <AdminRouteGuard requiredPermissions={['admin.agent.read']}>
                <AdminAgentObservabilityPage />
              </AdminRouteGuard>
            }
          />
          <Route path="/observability" element={<Navigate to="/agent-observability?tab=monitoring" replace />} />
          <Route path="/sessions" element={<Navigate to="/agent-observability?tab=replay" replace />} />

          <Route
            path="/compliance"
            element={
              <AdminRouteGuard requiredPermissions={['admin.compliance.manage']}>
                <AdminCompliancePage />
              </AdminRouteGuard>
            }
          />
          <Route
            path="/audit-logs"
            element={
              <AdminRouteGuard requiredPermissions={['admin.audit.read']}>
                <AuditLogsPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/system/members"
            element={
              <AdminRouteGuard requiredPermissions={['admin.tenants.manage']}>
                <AdminMembersPage />
              </AdminRouteGuard>
            }
          />

          <Route
            path="/geo-governance"
            element={
              <AdminRouteGuard requiredPermissions={['admin.overview.read']}>
                <AdminGeoGovernancePage />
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

          <Route path="/forbidden" element={<AdminForbiddenPage />} />
          <Route path="*" element={<AdminNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
