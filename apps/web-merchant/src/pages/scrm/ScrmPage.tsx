import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { WECOM_STANDARD_COPY } from '@lingshu/shared';
import {
  buttonVariants,
  Heading,
  InlineCallout,
  SelectInput,
  StatusBadge,
  Surface,
  Tabs,
  Text,
  toast,
} from '@lingshu/ui';
import { useMerchantSession } from '../../session/merchant-session';
import {
  scrmApi,
  type ScrmConnectionSummaryDto,
  type ScrmOverviewDto,
} from './scrm.api';
import { ScrmChannelCodesTab } from './ScrmChannelCodesTab';
import { ScrmHostingTab } from './ScrmHostingTab';
import { ScrmSettingsTab } from './ScrmSettingsTab';
import { ScrmTrialSandbox } from './ScrmTrialSandbox';

/** 商家端独立一级「私域中心」（/scrm）三 Tab 轻工作台（FR-08 / UI-01） */
export function ScrmPage() {
  const { currentStoreId, stores, user } = useMerchantSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = (searchParams.get('tab') || 'hosting') as 'hosting' | 'codes' | 'settings';
  const sessionIdParam = searchParams.get('sessionId');

  const [overview, setOverview] = useState<ScrmOverviewDto | null>(null);
  const [connection, setConnection] = useState<ScrmConnectionSummaryDto | null>(null);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('ALL');

  const isMultiStoreOwner = user?.role === 'tenant_owner' && stores.length > 1;
  const canManageTenantConfig =
    user?.role === 'tenant_owner' || (stores.length <= 1 && user?.role === 'store_manager');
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

  const handleTabChange = (nextTab: 'hosting' | 'codes' | 'settings') => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', nextTab);
    setSearchParams(next, { replace: true });
  };

  const defaultStoreId = activeStoreFilter ?? currentStoreId ?? stores[0]?.id ?? '';
  const pendingHumanCount = overview?.pendingHumanCount ?? 0;

  return (
    <div className="flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <Heading level={1}>私域中心</Heading>
          <Text size="body" tone="muted">
            企业微信官方双轨承接：微信客服 7×24 AI 自动接待与渠道活码强归因入池。
          </Text>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isMultiStoreOwner && (
            <SelectInput
              aria-label="按门店筛选"
              value={selectedStoreId}
              onValueChange={setSelectedStoreId}
              options={[
                { value: 'ALL', label: '全部门店' },
                ...stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          )}
          {overview && (
            <StatusBadge tone={overview.connectionStatus === 'ACTIVE' ? 'green' : 'gray'}>
              {overview.connectionStatus === 'ACTIVE'
                ? `已连接 · ${overview.corpName ?? '企业微信'}`
                : '未连接企业微信'}
            </StatusBadge>
          )}
        </div>
      </div>

      {overview && overview.overdraftUsedPoints > 0 && (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="body">
              {WECOM_STANDARD_COPY.COPY_05_OVERDRAFT_WARNING(
                overview.overdraftUsedPoints,
                overview.emergencyOverdraftLimitPoints || 50,
              )}
            </Text>
            <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
              立即充值
            </Link>
          </div>
        </InlineCallout>
      )}

      {overview?.isTrialSandbox ? (
        <ScrmTrialSandbox />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Surface tone="plain" border="outline" radius="lg" padding="md">
              <Text size="label" tone="muted">AI 接待中</Text>
              <Heading level={2} size="metric" className="tabular-nums">
                <Text mono>{overview?.aiHostedCount ?? 0}</Text>
              </Heading>
            </Surface>
            <Surface tone="plain" border="outline" radius="lg" padding="md">
              <Text size="label" tone="muted">待人工接管</Text>
              <Heading level={2} size="metric" className="tabular-nums">
                <Text mono tone={pendingHumanCount > 0 ? 'warning' : 'default'}>
                  {pendingHumanCount}
                </Text>
              </Heading>
            </Surface>
            <Surface tone="plain" border="outline" radius="lg" padding="md">
              <Text size="label" tone="muted">人工跟进中</Text>
              <Heading level={2} size="metric" className="tabular-nums">
                <Text mono>{overview?.humanActiveCount ?? 0}</Text>
              </Heading>
            </Surface>
            <Surface tone="plain" border="outline" radius="lg" padding="md">
              <Text size="label" tone="muted">已启用活码 / 入口</Text>
              <Heading level={2} size="metric" className="tabular-nums">
                <Text mono>
                  {overview?.enabledChannelCodeCount ?? 0} / {overview?.maxChannelCodes ?? 0}
                </Text>
              </Heading>
            </Surface>
          </div>

          <Tabs
            ariaLabel="私域中心功能切换"
            value={activeTab}
            onChange={handleTabChange}
            items={[
              {
                value: 'hosting',
                label: '实时托管',
                content: <ScrmHostingTab initialSessionId={sessionIdParam} storeId={activeStoreFilter} />,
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
                  />
                ),
              },
              {
                value: 'settings',
                label: '接入与规则',
                content: (
                  <ScrmSettingsTab
                    connection={connection}
                    canManageTenantConfig={canManageTenantConfig}
                    defaultStoreId={defaultStoreId}
                    onRefresh={() => void loadAll()}
                  />
                ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
