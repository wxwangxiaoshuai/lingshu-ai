import type { AdminAgentSessionListItemDto } from '@lingshu/shared';
import { Heading, PageContainer, Text, UnderlineTabs } from '@lingshu/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { MonitoringAndBreakerTab } from './MonitoringAndBreakerTab';
import { SessionReplayListPanel } from './SessionReplayListPanel';
import { SessionTaskGraphDetailView } from './SessionTaskGraphDetailView';

/** 管理端「Agent 观测与回放」双 Tab 主页面（D6 / UI-03，957 风格对齐） */
export function AdminAgentObservabilityPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = searchParams.get('tab') === 'replay' ? 'replay' : 'monitoring';
  const [selectedSession, setSelectedSession] = useState<AdminAgentSessionListItemDto | null>(null);
  const [drillFilter, setDrillFilter] = useState<{ readonly agentCode?: string; readonly hasError?: boolean }>({});

  const switchTab = (next: string) => {
    setSelectedSession(null);
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  };

  return (
    <PageContainer>
      <div className="space-y-4">
        <div className="space-y-1">
          <Heading level={2}>Agent 观测与回放</Heading>
          <Text size="label" tone="muted">
            追踪全平台数字员工运行健康、异常排行与实时熔断，支持跨租户会话回放、零副作用 Dry-Run 沙箱复现与脱敏样本导出。
          </Text>
        </div>

        <UnderlineTabs
          ariaLabel="Agent 观测与回放视图切换"
          value={activeTab}
          onChange={switchTab}
          items={[
            { value: 'monitoring', label: '运行监控与熔断' },
            { value: 'replay', label: '会话回放与沙箱' },
          ]}
        />

        {activeTab === 'monitoring' ? (
          <MonitoringAndBreakerTab
            onDrillDown={(filter) => {
              setDrillFilter(filter);
              switchTab('replay');
            }}
          />
        ) : selectedSession ? (
          <SessionTaskGraphDetailView
            sessionItem={selectedSession}
            onBack={() => setSelectedSession(null)}
          />
        ) : (
          <SessionReplayListPanel
            initialAgentCode={drillFilter.agentCode}
            initialHasError={drillFilter.hasError}
            onSelectSession={setSelectedSession}
          />
        )}
      </div>
    </PageContainer>
  );
}
