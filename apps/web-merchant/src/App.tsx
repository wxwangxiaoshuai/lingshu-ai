import { AssetsPage } from './pages/AssetsPage';
import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { AppErrorBoundary, AppToaster, ComingSoonState, PageContainer } from '@lingshu/ui';
import { MerchantAppShell } from './layout/MerchantAppShell';
import { InviteJoinPage } from './pages/InviteJoinPage';
import { MerchantForgotPasswordPage } from './pages/MerchantForgotPasswordPage';
import { MerchantLoginPage } from './pages/MerchantLoginPage';
import { MerchantRegisterPage } from './pages/MerchantRegisterPage';
import { SettingsDesktopPage } from './pages/SettingsDesktopPage';
import { SettingsCompanyPage } from './pages/settings/SettingsCompanyPage';
import { SettingsIndexRedirect, SettingsLayout } from './pages/SettingsLayout';
import { StoresSettingsPage } from './pages/StoresSettingsPage';
import { TeamSettingsPage } from './pages/TeamSettingsPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { CashierPage } from './pages/orders/CashierPage';
import { MerchantOrdersPage } from './pages/orders/MerchantOrdersPage';
import { MerchantBillingPage } from './pages/billing/MerchantBillingPage';
import { MerchantCompliancePage } from './pages/compliance/MerchantCompliancePage';
import { MerchantLegalPage } from './pages/legal/MerchantLegalPage';
import { MerchantKnowledgePage } from './pages/knowledge/MerchantKnowledgePage';
import { ApprovalsPage } from './pages/approvals/ApprovalsPage';
import { LeadCenterPage } from './pages/crm/LeadCenterPage';
import { GrowthGeoPage } from './pages/growth/GrowthGeoPage';
import { ViralCenterPage } from './pages/viral/ViralCenterPage';
import { ScrmPage } from './pages/scrm/ScrmPage';
import { AgentsWorkspacePage } from './pages/agents/AgentsWorkspacePage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { ConnectorOAuthCallbackPage } from './pages/agents/ConnectorOAuthCallbackPage';
import { MerchantForbiddenPage, MerchantNotFoundPage, MerchantRouteGuard } from './router/route-guard';
import { MERCHANT_PRIMARY_ROUTES, MERCHANT_SETTINGS_ROUTES } from './router/routes';

function MerchantComingSoonPage(props: {
  moduleName: string;
  description: string;
  capabilities?: readonly string[];
  wrapped?: boolean;
}) {
  const navigate = useNavigate();
  const content = (
    <ComingSoonState
      moduleName={props.moduleName}
      description={props.description}
      hint="核心能力正在接入中，可先前往 AI 经营总管家制定策略并协同推进任务。"
      hideModuleHeading={props.wrapped === false}
      capabilities={props.capabilities}
      homeLabel="AI 经营总管家"
      onBackHome={() => void navigate('/workbench')}
    />
  );

  if (props.wrapped === false) {
    return content;
  }

  // 标题由 ComingSoonState 内「xxx即将上线」承担，避免与 PageContainer 双标题
  return <PageContainer>{content}</PageContainer>;
}

export function App() {
  const placeholderPrimaryRoutes = MERCHANT_PRIMARY_ROUTES.filter(
    (route) =>
      route.id !== 'workbench' &&
      route.id !== 'agents' &&
      route.id !== 'approvals' &&
      route.id !== 'settings' &&
      route.id !== 'assets' &&
      route.id !== 'knowledge' &&
      route.id !== 'crm' &&
      route.id !== 'scrm' &&
      route.id !== 'growth' &&
      route.id !== 'viral' &&
      route.id !== 'dashboard' &&
      route.id !== 'legal',
  );

  return (
    <AppErrorBoundary>
      <AppToaster />
      <Routes>
        <Route path="/login" element={<MerchantLoginPage />} />
        <Route path="/register" element={<MerchantRegisterPage />} />
        <Route path="/forgot-password" element={<MerchantForgotPasswordPage />} />
        <Route path="/invite/:token" element={<InviteJoinPage />} />
        <Route path="/connectors/oauth/callback" element={<ConnectorOAuthCallbackPage />} />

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

          <Route
            path="/agents"
            element={
              <MerchantRouteGuard requiredPermissions={['workspace.chat']}>
                <AgentsWorkspacePage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/dashboard"
            element={
              <MerchantRouteGuard requiredPermissions={['brief.view']}>
                <DashboardPage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/crm"
            element={
              <MerchantRouteGuard requiredPermissions={['lead.view']}>
                <LeadCenterPage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/scrm"
            element={
              <MerchantRouteGuard requiredPermissions={['lead.view']}>
                <ScrmPage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/geo"
            element={
              <MerchantRouteGuard requiredPermissions={['lead.view']}>
                <GrowthGeoPage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/viral"
            element={
              <MerchantRouteGuard requiredPermissions={['content.generate']}>
                <ViralCenterPage />
              </MerchantRouteGuard>
            }
          />

          <Route
            path="/legal"
            element={
              <MerchantRouteGuard requiredPermissions={['legal.marketing.audit', 'legal.contract.review']}>
                <MerchantLegalPage />
              </MerchantRouteGuard>
            }
          />

          {/* 905 兼容旧书签：/settings/compliance 自动单跳至 /legal?tab=rules */}
          <Route path="/settings/compliance" element={<Navigate to="/legal?tab=rules" replace />} />
          <Route path="/settings/compliance/*" element={<Navigate to="/legal?tab=rules" replace />} />

          {/* 907 入口级收口：旧书签直访 /reach 与 /settings/kyb 单跳重定向回工作台 */}
          <Route path="/reach" element={<Navigate to="/workbench" replace />} />
          <Route path="/reach/*" element={<Navigate to="/workbench" replace />} />
          <Route path="/settings/kyb" element={<Navigate to="/workbench" replace />} />
          <Route path="/settings/kyb/*" element={<Navigate to="/workbench" replace />} />

          <Route
            path="/approvals"
            element={
              <MerchantRouteGuard requiredPermissions={['workspace.chat']}>
                <ApprovalsPage />
              </MerchantRouteGuard>
            }
          />

          <Route path="/assets" element={
            <MerchantRouteGuard requiredPermissions={['workspace.chat']}><AssetsPage /></MerchantRouteGuard>
          } />
          <Route
            path="/knowledge"
            element={
              <MerchantRouteGuard requiredPermissions={['kb.manage']}>
                <MerchantKnowledgePage />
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
                    capabilities={route.capabilities}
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
                  'compliance.manage',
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
                  <MerchantRouteGuard requiredPermissions={sub.permission ? [sub.permission] : undefined}>
                    {sub.id === 'company' ? (
                      <SettingsCompanyPage />
                    ) : sub.id === 'stores' ? (
                      <StoresSettingsPage />
                    ) : sub.id === 'team' ? (
                      <TeamSettingsPage />
                    ) : sub.id === 'compliance' ? (
                      <MerchantCompliancePage />
                    ) : sub.id === 'orders' ? (
                      <MerchantOrdersPage />
                    ) : sub.id === 'billing' ? (
                      <MerchantBillingPage />
                    ) : sub.id === 'desktop' ? (
                      <SettingsDesktopPage />
                    ) : (
                      <MerchantComingSoonPage
                        moduleName={sub.label}
                        description={sub.description}
                        wrapped={false}
                      />
                    )}
                  </MerchantRouteGuard>
                }
              />
            ))}
            <Route path="*" element={<MerchantNotFoundPage />} />
          </Route>

          <Route
            path="/cashier/:orderId"
            element={
              <MerchantRouteGuard requiredPermissions={['billing.view']}>
                <CashierPage />
              </MerchantRouteGuard>
            }
          />

          <Route path="/forbidden" element={<MerchantForbiddenPage />} />
          <Route path="*" element={<MerchantNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
