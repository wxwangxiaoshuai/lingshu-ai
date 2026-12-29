import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { hasPermission } from '@lingshu/shared';
import { Button, PageContainer, SelectInput, Tabs, toast } from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import { ScrmActionGuideBar } from './ScrmActionGuideBar';
import { ScrmChannelCodesTab } from './ScrmChannelCodesTab';
import { ScrmConnectModal } from './ScrmConnectModal';
import { ScrmGroupsTab } from './ScrmGroupsTab';
import { ScrmHostingTab } from './ScrmHostingTab';
import { ScrmKpiStrip } from './ScrmKpiStrip';
import { ScrmNurtureTab, type ScrmNurtureView } from './ScrmNurtureTab';
import { ScrmOnboardingCanvas } from './ScrmOnboardingCanvas';
import { ScrmSettingsTab, type ScrmSettingsSection } from './ScrmSettingsTab';
import { ScrmSidebarPreviewModal } from './ScrmSidebarPreviewModal';
import { ScrmTrialSandbox } from './ScrmTrialSandbox';
import type { SessionFilter } from './scrm-labels';
import { scrmApi, type ScrmConnectionSummaryDto, type ScrmOverviewDto } from './scrm.api';

type ScrmTab = 'hosting' | 'codes' | 'groups' | 'nurture' | 'settings';

/** 商家端独立一级「私域中心」（/scrm）：指挥台 + 5 纯净业务场景 */
export function ScrmPage() {
  const { currentStoreId, stores, user } = useMerchantSession();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get('tab');
  const activeTab: ScrmTab =
    rawTab === 'config'
      ? 'settings'
      : rawTab === 'live'
        ? 'hosting'
        : ((rawTab || 'hosting') as ScrmTab);
  const nurtureView = (searchParams.get('view') || 'wakeup') as ScrmNurtureView;
  const sessionIdParam = searchParams.get('sessionId');
  const [overview, setOverview] = useState<ScrmOverviewDto | null>(null);
  const [connection, setConnection] = useState<ScrmConnectionSummaryDto | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState('ALL');
  const [hostingFilter, setHostingFilter] = useState<SessionFilter | null>(null);
  const [settingsSection, setSettingsSection] = useState<ScrmSettingsSection | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [refreshHostingNonce, setRefreshHostingNonce] = useState(0);
  const [createNonce, setCreateNonce] = useState(0);
  const [broadcastNonce, setBroadcastNonce] = useState(0);
  const [nurtureSyncNonce, setNurtureSyncNonce] = useState(0);
  const [probeNonce, setProbeNonce] = useState(0);
  const [connectOpen, setConnectOpen] = useState(false);
  const [sidebarPreviewOpen, setSidebarPreviewOpen] = useState(false);

  const isMultiStoreOwner = user?.role === 'tenant_owner' && stores.length > 1;
  const canManageTenantConfig =
    user?.role === 'tenant_owner' || (stores.length <= 1 && user?.role === 'store_manager');
  const canManageCodes = Boolean(
    user && (hasPermission(user.role, 'connector.manage') || hasPermission(user.role, 'lead.handoff')),
  );
  const canSyncContacts = Boolean(user && hasPermission(user.role, 'connector.manage'));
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

  useEffect(() => {
    if (rawTab === 'live') {
      setHostingFilter('PENDING_HUMAN');
    } else if (rawTab === 'config') {
      setSettingsSection('connection');
    }
  }, [rawTab]);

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

  const handleSyncResources = async () => {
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
  const quotaFull = Boolean(overview && overview.enabledChannelCodeCount >= overview.maxChannelCodes);
  const paidDisconnected = Boolean(
    overview && !overview.isTrialSandbox && overview.connectionStatus !== 'ACTIVE' && overview.connectionStatus !== 'ERROR',
  );

  // 顶栏主操作按钮随当前 Tab 动态变化，收敛分散的同步入口
  const headerAction =
    activeTab === 'hosting' ? (
      <Button
        variant="secondary"
        onClick={() => {
          setRefreshHostingNonce((n) => n + 1);
          void loadAll();
        }}
      >
        刷新会话
      </Button>
    ) : activeTab === 'codes' && canManageCodes ? (
      <Button variant="primary" disabled={quotaFull} onClick={() => setCreateNonce((n) => n + 1)}>
        新建活码 / 入口
      </Button>
    ) : activeTab === 'groups' && canManageCodes ? (
      <Button variant="primary" onClick={() => setBroadcastNonce((n) => n + 1)}>
        发起合规群发
      </Button>
    ) : activeTab === 'nurture' && canSyncContacts ? (
      <Button variant="secondary" onClick={() => setNurtureSyncNonce((n) => n + 1)}>
        同步存量客户（0 积分）
      </Button>
    ) : activeTab === 'settings' && canManageTenantConfig ? (
      <Button variant="secondary" loading={syncing} disabled={!connection} onClick={() => void handleSyncResources()}>
        同步成员与标签
      </Button>
    ) : null;

  return (
    <PageContainer
      width="workspace"
      title="私域中心"
      actions={
        overview?.isTrialSandbox ? undefined : (
          <div className="flex flex-wrap items-center gap-2">
            {isMultiStoreOwner && !paidDisconnected ? (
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
        <ScrmOnboardingCanvas
          canManage={canManageTenantConfig}
          onStartConnect={() => setConnectOpen(true)}
          onOpenSidebarPreview={() => setSidebarPreviewOpen(true)}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <ScrmKpiStrip
            overview={overview}
            onClickAiHosted={() => {
              setHostingFilter('AI_HOSTED');
              handleTabChange('hosting');
            }}
            onClickPendingHuman={() => {
              setHostingFilter('PENDING_HUMAN');
              handleTabChange('hosting');
            }}
            onClickTodayLeads={() => void navigate('/crm')}
            onClickConnection={() => {
              setSettingsSection('connection');
              handleTabChange('settings');
              setProbeNonce((n) => n + 1);
            }}
          />
          <ScrmActionGuideBar
            overview={overview}
            connection={connection}
            onFixConnection={() => {
              setSettingsSection('connection');
              handleTabChange('settings');
              setProbeNonce((n) => n + 1);
            }}
            onGoPendingHuman={() => {
              setHostingFilter('PENDING_HUMAN');
              handleTabChange('hosting');
            }}
            onGoSidebarConfig={() => {
              setSettingsSection('sidebar');
              handleTabChange('settings');
            }}
            onCreateFirstCode={() => {
              handleTabChange('codes');
              setCreateNonce((n) => n + 1);
            }}
          />
          <Tabs
            ariaLabel="私域中心功能切换"
            value={activeTab}
            onChange={handleTabChange}
            items={[
              {
                value: 'hosting',
                label: pendingHumanCount > 0 ? `实时接待 ${pendingHumanCount}` : '实时接待',
                content: (
                  <ScrmHostingTab
                    initialSessionId={sessionIdParam}
                    initialFilter={hostingFilter}
                    refreshNonce={refreshHostingNonce}
                    storeId={activeStoreFilter}
                    connection={connection}
                  />
                ),
              },
              {
                value: 'codes',
                label: '获客活码',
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
                label: '客户群',
                content: (
                  <ScrmGroupsTab
                    storeId={activeStoreFilter}
                    canManage={canManageCodes}
                    broadcastNonce={broadcastNonce}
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
                    syncNonce={nurtureSyncNonce}
                    onViewChange={handleNurtureViewChange}
                  />
                ),
              },
              {
                value: 'settings',
                label: '企微配置',
                content: (
                  <ScrmSettingsTab
                    connection={connection}
                    overview={overview}
                    canManageTenantConfig={canManageTenantConfig}
                    isTenantOwner={user?.role === 'tenant_owner'}
                    defaultStoreId={defaultStoreId}
                    initialSection={settingsSection}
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
