import {
  Button,
  Heading,
  InlineCallout,
  PageContainer,
  Text,
  UnderlineTabs,
} from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  adminAgentObservabilityApi,
  type ActiveCircuitBreakerDto,
} from '../../api/agent-observability-api';
import { CircuitBreakerTab } from './CircuitBreakerTab';
import { ObservabilityDashboardTab } from './ObservabilityDashboardTab';
import { SessionReplayDetailView } from './SessionReplayDetailView';
import { SessionReplayListPanel } from './SessionReplayListPanel';

type ObservabilityTabKey = 'monitoring' | 'replay' | 'breakers';

function parseTab(raw: string | null): ObservabilityTabKey {
  if (raw === 'replay') return 'replay';
  if (raw === 'breakers') return 'breakers';
  return 'monitoring';
}

/** 管理端「Agent 观测与回放」三 Tab 主页面（运行大盘 / 会话回放与排障 / 熔断与管控） */
export function AdminAgentObservabilityPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));
  const sessionId = searchParams.get('sessionId') ?? '';
  const tenantId = searchParams.get('tenantId') ?? '';
  const drillAgentCode = searchParams.get('agentCode') ?? undefined;
  const drillToolName = searchParams.get('toolName') ?? undefined;
  const drillHasError = searchParams.get('hasError') === 'true';

  const [breakers, setBreakers] = useState<readonly ActiveCircuitBreakerDto[]>([]);
  const [breakersLoading, setBreakersLoading] = useState(true);
  const [breakersError, setBreakersError] = useState<string | null>(null);

  const loadBreakers = useCallback(async () => {
    setBreakersLoading(true);
    setBreakersError(null);
    try {
      const list = await adminAgentObservabilityApi.listCircuitBreakers();
      setBreakers(list);
    } catch (err) {
      setBreakersError(err instanceof Error ? err.message : '加载熔断状态失败');
    } finally {
      setBreakersLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBreakers();
  }, [loadBreakers]);

  const switchTab = (next: string) => {
    const params = new URLSearchParams();
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  const handleDrillDown = (filter: {
    readonly agentCode?: string;
    readonly toolName?: string;
    readonly hasError?: boolean;
  }) => {
    const params = new URLSearchParams();
    params.set('tab', 'replay');
    if (filter.agentCode) params.set('agentCode', filter.agentCode);
    if (filter.toolName) params.set('toolName', filter.toolName);
    if (filter.hasError) params.set('hasError', 'true');
    setSearchParams(params, { replace: true });
  };

  const handleSelectSession = (nextSessionId: string, nextTenantId: string) => {
    const params = new URLSearchParams(searchParams);
    params.set('tab', 'replay');
    params.set('sessionId', nextSessionId);
    params.set('tenantId', nextTenantId);
    setSearchParams(params, { replace: false });
  };

  const handleBackToList = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('sessionId');
    params.delete('tenantId');
    setSearchParams(params, { replace: true });
  };

  const handleClearToolName = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('toolName');
    setSearchParams(params, { replace: true });
  };

  const handleResetDrillFilters = () => {
    const params = new URLSearchParams(searchParams);
    params.delete('agentCode');
    params.delete('toolName');
    params.delete('hasError');
    setSearchParams(params, { replace: true });
  };

  const breakerPreview = breakers
    .slice(0, 2)
    .map((b) => b.targetName)
    .join('、');

  return (
    <PageContainer>
      <div className="space-y-4">
        <div className="space-y-1">
          <Heading level={2}>Agent 观测与回放</Heading>
          <Text size="label" tone="muted">
            追踪全平台数字员工运行趋势与异常排行，支持对话流还原排障、零副作用沙箱复现与实时熔断管控。
          </Text>
        </div>

        {breakers.length > 0 ? (
          <div aria-live="polite">
            <InlineCallout tone="error">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Text size="body">
                  当前有 {breakers.length} 项熔断保护生效中：{breakerPreview}
                  {breakers.length > 2 ? ` 等 ${breakers.length} 项` : ''}
                </Text>
                {activeTab !== 'breakers' ? (
                  <Button variant="secondary" size="sm" onClick={() => switchTab('breakers')}>
                    前往熔断管控
                  </Button>
                ) : null}
              </div>
            </InlineCallout>
          </div>
        ) : null}

        <UnderlineTabs
          ariaLabel="Agent 观测与回放视图切换"
          value={activeTab}
          onChange={switchTab}
          items={[
            { value: 'monitoring', label: '运行大盘' },
            { value: 'replay', label: '会话回放与排障' },
            {
              value: 'breakers',
              label: breakers.length > 0 ? `熔断与管控（${breakers.length}）` : '熔断与管控',
            },
          ]}
        />

        {activeTab === 'monitoring' ? (
          <ObservabilityDashboardTab onDrillDown={handleDrillDown} />
        ) : activeTab === 'breakers' ? (
          <CircuitBreakerTab
            breakers={breakers}
            loading={breakersLoading}
            loadError={breakersError}
            onMutated={loadBreakers}
          />
        ) : sessionId && tenantId ? (
          <SessionReplayDetailView
            sessionId={sessionId}
            tenantId={tenantId}
            onBack={handleBackToList}
          />
        ) : (
          <SessionReplayListPanel
            initialAgentCode={drillAgentCode}
            initialToolName={drillToolName}
            initialHasError={drillHasError}
            onClearToolName={handleClearToolName}
            onResetDrillFilters={handleResetDrillFilters}
            onSelectSession={(item) => handleSelectSession(item.sessionId, item.tenantId)}
          />
        )}
      </div>
    </PageContainer>
  );
}
