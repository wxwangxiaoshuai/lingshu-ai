import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { hasPermission } from '@lingshu/shared';
import {
  Button,
  EmptyState,
  InlineCallout,
  PageContainer,
  SelectInput,
  Tabs,
  Text,
  buttonVariants,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmChannelCodesTab } from './ScrmChannelCodesTab';
import { ScrmConnectModal } from './ScrmConnectModal';
import { ScrmGroupsTab } from './ScrmGroupsTab';
import { ScrmHostingTab } from './ScrmHostingTab';
import { ScrmKpiStrip } from './ScrmKpiStrip';
import { ScrmNurtureTab, type ScrmNurtureView } from './ScrmNurtureTab';
import { ScrmSettingsTab } from './ScrmSettingsTab';
import { ScrmSidebarPreviewModal } from './ScrmSidebarPreviewModal';
import { ScrmTrialSandbox } from './ScrmTrialSandbox';
import { scrmApi, type ScrmConnectionSummaryDto, type ScrmOverviewDto } from './scrm.api';

type ScrmTab = 'hosting' | 'codes' | 'groups' | 'nurture' | 'settings';

/** 商家端独立一级「私域中心」（/scrm）三 Tab 轻工作台 */
export function ScrmPage() {
  const { currentStoreId, stores, user } = useMerchantSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = (searchParams.get('tab') || 'hosting') as ScrmTab;
  const nurtureView = ((searchParams.get('view') || 'wakeup') as ScrmNurtureView);
  const sessionIdParam = searchParams.get('sessionId');
  const [overview, setOverview] = useState<ScrmOverviewDto | null>(null);
  const [connection, setConnection] = useState<ScrmConnectionSummaryDto | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState('ALL');
  const [syncing, setSyncing] = useState(false);
  const [createNonce, setCreateNonce] = useState(0);
  const [probeNonce, setProbeNonce] = useState(0);
  const [connectOpen, setConnectOpen] = useState(false);
  const [sidebarPreviewOpen, setSidebarPreviewOpen] = useState(false);

  const isMultiStoreOwner = user?.role === 'tenant_owner' && stores.length > 1;
  const canManageTenantConfig =
    user?.role === 'tenant_owner' || (stores.length <= 1 && user?.role === 'store_manager');
  const canManageCodes = Boolean(
    user && (hasPermission(user.role, 'connector.manage') || hasPermission(user.role, 'lead.handoff')),
  );
  const activeStoreFilter = isMultiStoreOwner
    ? selectedStoreId === 'ALL'
      ? undefined
      : selectedStoreId
    : (currentStoreId ?? undefined);

  const loadAll = async () => {
    try {
      const [ov, conn] = await Promise.all([scrmApi.getOverview(), scrmApi.getConnection()]);
      setOverview(ov);
      setConnection(conn);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载私域中心数据失败');
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleTabChange = (nextTab: ScrmTab) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', nextTab);
    setSearchParams(next, { replace: true });
  };

  const handleNurtureViewChange = (view: ScrmNurtureView) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'nurture');
    next.set('view', view);
    setSearchParams(next, { replace: true });
  };

  const handleSync = async () => {
    if (!connection || syncing) return;
    setSyncing(true);
    try {
      const res = await scrmApi.syncResources();
      toast.success(`已同步 · ${res.memberCount} 位成员、${res.kfCount} 个客服、${res.tagCount} 个标签`);
      await loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步失败');
    } finally {
      setSyncing(false);
    }
  };

  const defaultStoreId = activeStoreFilter ?? currentStoreId ?? stores[0]?.id ?? '';
  const pendingHumanCount = overview?.pendingHumanCount ?? 0;
  const paidDisconnected = Boolean(
    overview && !overview.isTrialSandbox && overview.connectionStatus !== 'ACTIVE' && overview.connectionStatus !== 'ERROR',
  );

  const headerAction =
    activeTab === 'codes' && canManageCodes ? (
      <Button variant="primary" onClick={() => setCreateNonce((n) => n + 1)}>新建活码 / 入口</Button>
    ) : activeTab === 'settings' && canManageTenantConfig ? (
      <Button variant="secondary" loading={syncing} onClick={() => void handleSync()}>同步成员与标签</Button>
    ) : (
      <Button variant="secondary" loading={syncing} disabled={!connection} onClick={() => void handleSync()}>
        同步企微状态
      </Button>
    );

  return (
    <PageContainer
      width="workspace"
      title="私域中心"
      actions={
        overview?.isTrialSandbox ? undefined : (
          <div className="flex flex-wrap items-center gap-2">
            {isMultiStoreOwner ? (
              <SelectInput
                aria-label="按门店筛选"
                value={selectedStoreId}
                onValueChange={setSelectedStoreId}
                options={[{ value: 'ALL', label: '全部门店' }, ...stores.map((s) => ({ value: s.id, label: s.name }))]}
              />
            ) : null}
            {paidDisconnected ? null : headerAction}
          </div>
        )
      }
    >
      {overview?.isTrialSandbox ? (
        <ScrmTrialSandbox />
      ) : paidDisconnected ? (
        <EmptyState
          title="连接企业微信，开始接待客户"
          description="同步客服与成员后，可创建渠道入口并开启 AI 托管。"
          action={
            <Button variant="primary" onClick={() => setConnectOpen(true)}>
              前往接入企业微信
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-4">
          {overview?.connectionStatus === 'ERROR' ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body">微信客服权限已失效，请在企微后台重新授权后检测。</Text>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    handleTabChange('settings');
                    setProbeNonce((n) => n + 1);
                  }}
                >
                  重新检测连接
                </Button>
              </div>
            </InlineCallout>
          ) : null}
          {overview && overview.overdraftUsedPoints > 0 ? (
            <InlineCallout tone="warn">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body">
                  算力余额不足，已启用私域应急透支（已用{' '}
                  <Text mono>{overview.overdraftUsedPoints}</Text>/
                  {overview.emergencyOverdraftLimitPoints || 50} 点），建议及时充值避免聊单转人工。
                </Text>
                <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
                  立即充值
                </Link>
              </div>
            </InlineCallout>
          ) : null}
          <ScrmKpiStrip overview={overview} />
          <Tabs
            ariaLabel="私域中心功能切换"
            value={activeTab}
            onChange={handleTabChange}
            items={[
              {
                value: 'hosting',
                label: pendingHumanCount > 0 ? `实时托管 ${pendingHumanCount}` : '实时托管',
                content: (
                  <ScrmHostingTab
                    initialSessionId={sessionIdParam}
                    storeId={activeStoreFilter}
                    connection={connection}
                  />
                ),
              },
              {
                value: 'codes',
                label: '活码与入口',
                content: (
                  <ScrmChannelCodesTab
                    connection={connection}
                    defaultStoreId={defaultStoreId}
                    maxChannelCodes={overview?.maxChannelCodes ?? 5}
                    storeId={activeStoreFilter}
                    createNonce={createNonce}
                  />
                ),
              },
              {
                value: 'groups',
                label: '客户群与侧边栏',
                content: (
                  <ScrmGroupsTab
                    storeId={activeStoreFilter}
                    canManage={canManageCodes}
                    onOpenSidebarPreview={() => setSidebarPreviewOpen(true)}
                  />
                ),
              },
              {
                value: 'nurture',
                label: '养熟与复盘',
                content: (
                  <ScrmNurtureTab
                    storeId={activeStoreFilter}
                    activeView={nurtureView}
                    canManageTenantConfig={canManageTenantConfig}
                    onViewChange={handleNurtureViewChange}
                  />
                ),
              },
              {
                value: 'settings',
                label: '接入与规则',
                content: (
                  <ScrmSettingsTab
                    connection={connection}
                    overview={overview}
                    canManageTenantConfig={canManageTenantConfig}
                    isTenantOwner={user?.role === 'tenant_owner'}
                    defaultStoreId={defaultStoreId}
                    probeNonce={probeNonce}
                    onRefresh={() => void loadAll()}
                    onGoCodes={() => handleTabChange('codes')}
                    onOpenSidebarPreview={() => setSidebarPreviewOpen(true)}
                  />
                ),
              },
            ]}
          />
        </div>
      )}
      <ScrmConnectModal
        open={connectOpen}
        connection={connection}
        onClose={() => setConnectOpen(false)}
        onSaved={() => void loadAll()}
      />
      <ScrmSidebarPreviewModal
        open={sidebarPreviewOpen}
        onClose={() => setSidebarPreviewOpen(false)}
      />
    </PageContainer>
  );
}
