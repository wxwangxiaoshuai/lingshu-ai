import { useCallback, useEffect, useState } from 'react';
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
import { MerchantKybPage } from './pages/kyb/MerchantKybPage';
import { MerchantCompliancePage } from './pages/compliance/MerchantCompliancePage';
import { MerchantKnowledgePage } from './pages/knowledge/MerchantKnowledgePage';
import { ApprovalsPage } from './pages/approvals/ApprovalsPage';
import { AgentsWorkspacePage } from './pages/agents/AgentsWorkspacePage';
import { ConnectorOAuthCallbackPage } from './pages/agents/ConnectorOAuthCallbackPage';
import { MerchantForbiddenPage, MerchantNotFoundPage, MerchantRouteGuard } from './router/route-guard';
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

/** 外呼是否可开通以实名核验结果为准。商业账号未认证时，已通过企业认证的租户仍应放行。 */
async function readReachReady(): Promise<{ ready: boolean } | { error: string }> {
  try {
    await merchantAuthApi.checkKybVerification();
    return { ready: true };
  } catch (err) {
    if (err instanceof MerchantApiError && err.action === 'COMPLETE_KYB') return { ready: false };
    return { error: err instanceof MerchantApiError ? err.message : '操作失败，请稍后重试' };
  }
}

async function enableReachCapability(
  capability: 'live' | 'outbound_call',
  refreshReady: () => Promise<{ ready: boolean } | { error: string }>,
  openPrompt: (request: { capabilityName: string; returnLabel: string }) => void,
): Promise<void> {
  const capabilityName = capability === 'live' ? '直播' : '外呼';
  const returnLabel = capability === 'live' ? '开通直播' : '开通外呼';
  const result = await refreshReady();
  if ('ready' in result) {
    if (result.ready) {
      toast.success(capability === 'live' ? '直播助播权限校验通过' : 'AI 外呼权限校验通过');
    } else {
      openPrompt({ capabilityName, returnLabel });
    }
    return;
  }
  toast.error(result.error);
}

/** 直播与 AI 外呼按需实名认证守卫入口（AC-10 / UI-04） */
function ReachEntryPage() {
  const { openKybPrompt, kybPromptOpen } = useMerchantSession();
  const [ready, setReady] = useState(false);

  const refreshReady = useCallback(async () => {
    const result = await readReachReady();
    if ('ready' in result) setReady(result.ready);
    return result;
  }, []);

  useEffect(() => {
    void refreshReady();
  }, [refreshReady, kybPromptOpen]);

  return (
    <PageContainer title="直播与外呼" description="AI 直播助播与智能外呼触达中心">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <ReachCapabilityCard
          title="AI 外呼任务"
          body="批量回访潜客线索并实时沉淀意向标签，依据电信合规要求需企业实名认证后启用。"
          action="开通 AI 外呼"
          variant="primary"
          ready={ready}
          onEnable={() => void enableReachCapability('outbound_call', refreshReady, openKybPrompt)}
        />
        <ReachCapabilityCard
          title="AI 直播助播"
          body="直播间自动互动答疑与商品讲解，依据直播合规要求需企业实名认证后启用。"
          action="开通直播助播"
          variant="secondary"
          ready={ready}
          onEnable={() => void enableReachCapability('live', refreshReady, openKybPrompt)}
        />
      </div>
    </PageContainer>
  );
}

function ReachCapabilityCard(props: {
  title: string;
  body: string;
  action: string;
  variant: 'primary' | 'secondary';
  ready: boolean;
  onEnable: () => void;
}) {
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <Text as="h2" size="section" weight="semibold" tone="default">{props.title}</Text>
        <span aria-live="polite">
          <StatusBadge tone={props.ready ? 'green' : 'orange'}>{props.ready ? '已就绪' : '需企业认证'}</StatusBadge>
        </span>
      </div>
      <Text as="p" size="body" tone="muted">{props.body}</Text>
      <Button
        type="button"
        variant={props.ready ? 'secondary' : props.variant}
        disabled={props.ready}
        onClick={props.onEnable}
      >
        {props.ready ? '已完成企业认证' : props.action}
      </Button>
    </Card>
  );
}

export function App() {
  const placeholderPrimaryRoutes = MERCHANT_PRIMARY_ROUTES.filter(
    (route) =>
      route.id !== 'workbench' &&
      route.id !== 'agents' &&
      route.id !== 'approvals' &&
      route.id !== 'settings' &&
      route.id !== 'reach' &&
      route.id !== 'knowledge',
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

          <Route
            path="/approvals"
            element={
              <MerchantRouteGuard requiredPermissions={['workspace.chat']}>
                <ApprovalsPage />
              </MerchantRouteGuard>
            }
          />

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
                  'kyb.submit',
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
                    {sub.id === 'stores' ? (
                      <StoresSettingsPage />
                    ) : sub.id === 'team' ? (
                      <TeamSettingsPage />
                    ) : sub.id === 'kyb' ? (
                      <MerchantKybPage />
                    ) : sub.id === 'compliance' ? (
                      <MerchantCompliancePage />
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

          <Route path="/forbidden" element={<MerchantForbiddenPage />} />
          <Route path="*" element={<MerchantNotFoundPage />} />
        </Route>
      </Routes>
    </AppErrorBoundary>
  );
}
