import { Navigate, Route, Routes, useNavigate } from 'react-router';
import { AppErrorBoundary, AppToaster, ComingSoonState, Button, Card, PageContainer, StatusBadge, toast, Text } from '@lingshu/ui';
import { MerchantApiError, merchantAuthApi } from './api-client';
import { MerchantAppShell } from './layout/MerchantAppShell';
import { InviteJoinPage } from './pages/InviteJoinPage';
import { MerchantForgotPasswordPage } from './pages/MerchantForgotPasswordPage';
import { MerchantLoginPage } from './pages/MerchantLoginPage';
import { MerchantRegisterPage } from './pages/MerchantRegisterPage';
import { SettingsIndexRedirect, SettingsLayout } from './pages/SettingsLayout';
import { StoresSettingsPage } from './pages/StoresSettingsPage';
import { TeamSettingsPage } from './pages/TeamSettingsPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { CashierPage } from './pages/orders/CashierPage';
import { MerchantOrdersPage } from './pages/orders/MerchantOrdersPage';
import { MerchantBillingPage } from './pages/billing/MerchantBillingPage';
import { MerchantNotFoundPage, MerchantRouteGuard } from './router/route-guard';
import { MERCHANT_PRIMARY_ROUTES, MERCHANT_SETTINGS_ROUTES } from './router/routes';
import { useMerchantSession } from './session/merchant-session';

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
      hint={
        props.wrapped === false
          ? props.description
          : '核心能力正在接入中，可先前往 AI 经营总管家制定策略并协同推进任务。'
      }
      capabilities={props.capabilities}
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

/** 直播与 AI 外呼按需实名认证守卫入口（AC-10 / UI-04） */
function ReachEntryPage() {
  const { tenant, openKybPrompt } = useMerchantSession();

  const handleEnableCapability = async (capability: 'live' | 'outbound_call') => {
    if (tenant?.status === 'UNVERIFIED') {
      openKybPrompt();
      return;
    }
    try {
      await merchantAuthApi.checkKybVerification();
      toast.success(capability === 'live' ? '直播助播权限校验通过' : 'AI 外呼权限校验通过');
    } catch (err) {
      if (err instanceof MerchantApiError && err.action === 'COMPLETE_KYB') {
        openKybPrompt();
        return;
      }
      toast.error(err instanceof MerchantApiError ? err.message : '操作失败，请稍后重试');
    }
  };

  return (
    <PageContainer title="直播与外呼" description="AI 直播助播与智能外呼触达中心">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <Text as="h2" size="section" weight="semibold" tone="default">AI 外呼任务</Text>
            <StatusBadge tone={tenant?.status === 'UNVERIFIED' ? 'orange' : 'green'}>
              {tenant?.status === 'UNVERIFIED' ? '需企业认证' : '已就绪'}
            </StatusBadge>
          </div>
          <Text as="p" size="body" tone="muted">
            批量回访潜客线索并实时沉淀意向标签，依据电信合规要求需企业实名认证后启用。
          </Text>
          <Button
            type="button"
            variant="primary"
            onClick={() => void handleEnableCapability('outbound_call')}
          >
            开通 AI 外呼
          </Button>
        </Card>

        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <Text as="h2" size="section" weight="semibold" tone="default">AI 直播助播</Text>
            <StatusBadge tone={tenant?.status === 'UNVERIFIED' ? 'orange' : 'green'}>
              {tenant?.status === 'UNVERIFIED' ? '需企业认证' : '已就绪'}
            </StatusBadge>
          </div>
          <Text as="p" size="body" tone="muted">
            直播间自动互动答疑与商品讲解，依据直播合规要求需企业实名认证后启用。
          </Text>
          <Button
            type="button"
            variant="secondary"
            onClick={() => void handleEnableCapability('live')}
          >
            开通直播助播
          </Button>
        </Card>
      </div>
    </PageContainer>
  );
}

export function App() {
  const placeholderPrimaryRoutes = MERCHANT_PRIMARY_ROUTES.filter(
    (route) => route.id !== 'workbench' && route.id !== 'settings' && route.id !== 'reach',
  );
  const reachRoute = MERCHANT_PRIMARY_ROUTES.find((route) => route.id === 'reach');

  return (
    <AppErrorBoundary>
      <AppToaster />
      <Routes>
        <Route path="/login" element={<MerchantLoginPage />} />
        <Route path="/register" element={<MerchantRegisterPage />} />
        <Route path="/forgot-password" element={<MerchantForgotPasswordPage />} />
        <Route path="/invite/:token" element={<InviteJoinPage />} />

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

          {reachRoute ? (
            <Route
              path={reachRoute.path}
              element={
                <MerchantRouteGuard
                  requiredPermissions={reachRoute.requiredPermissions}
                  entitlementKey={reachRoute.entitlementKey}
                  entitlementLabel={reachRoute.label}
                >
                  <ReachEntryPage />
                </MerchantRouteGuard>
              }
            />
          ) : null}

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
                    {sub.id === 'stores' ? (
                      <StoresSettingsPage />
                    ) : sub.id === 'team' ? (
                      <TeamSettingsPage />
                    ) : sub.id === 'orders' ? (
                      <MerchantOrdersPage />
                    ) : sub.id === 'billing' ? (
                      <MerchantBillingPage />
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

          <Route path="*" element={<MerchantNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
