import { useState } from 'react';
import type { ModelConfigJson, ModelTarget, ModelType } from '@lingshu/shared';
import { PageContainer, Tabs } from '@lingshu/ui';
import { OverviewTab } from './OverviewTab';
import { InvocationsTab } from './InvocationsTab';
import { AsyncJobsTab } from './AsyncJobsTab';
import { RoutingProfilesTab } from './RoutingProfilesTab';
import { ProvidersAndModelsTab } from './ProvidersAndModelsTab';
import { ModelPlaygroundDrawer } from './ModelPlaygroundDrawer';

type GatewayTabKey = 'overview' | 'invocations' | 'async_jobs' | 'profiles' | 'providers';

/** 管理端「模型网关」主页面（5 个一级 Tab + 720px 上下文试跑抽屉） */
export function LlmGatewayPage() {
  const [activeTab, setActiveTab] = useState<GatewayTabKey>('overview');
  const [activeAsyncCount, setActiveAsyncCount] = useState(0);
  const [asyncActiveOnly, setAsyncActiveOnly] = useState(false);
  const [asyncFocusJobId, setAsyncFocusJobId] = useState<string | null>(null);

  const [playgroundOpen, setPlaygroundOpen] = useState(false);
  const [playgroundTarget, setPlaygroundTarget] = useState<ModelTarget | null>(null);
  const [playgroundLabel, setPlaygroundLabel] = useState('');
  const [playgroundModelType, setPlaygroundModelType] = useState<ModelType>('llm');
  const [playgroundConfigJson, setPlaygroundConfigJson] = useState<ModelConfigJson | undefined>();

  function handleOpenPlayground(
    target: ModelTarget,
    label: string,
    modelType: ModelType = 'llm',
    configJson?: ModelConfigJson,
  ) {
    setPlaygroundTarget(target);
    setPlaygroundLabel(label);
    setPlaygroundModelType(modelType);
    setPlaygroundConfigJson(configJson);
    setPlaygroundOpen(true);
  }

  function handleJumpToAsyncJobs(opts?: { activeOnly?: boolean; jobId?: string }) {
    setAsyncActiveOnly(Boolean(opts?.activeOnly));
    setAsyncFocusJobId(opts?.jobId ?? null);
    setActiveTab('async_jobs');
  }

  return (
    <PageContainer
      title="模型网关"
      description="管理全模态模型渠道、异步媒资作业、智能路由策略、原位配价与运行大盘。"
    >
      <Tabs<GatewayTabKey>
        ariaLabel="模型网关模块切换"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          {
            value: 'overview',
            label: '运行大盘',
            content: (
              <OverviewTab
                onActiveAsyncCountChange={setActiveAsyncCount}
                onJumpToAsyncJobs={handleJumpToAsyncJobs}
                onJumpToInvocations={() => setActiveTab('invocations')}
              />
            ),
          },
          {
            value: 'invocations',
            label: '调用明细',
            content: <InvocationsTab onJumpToAsyncJobs={handleJumpToAsyncJobs} />,
          },
          {
            value: 'async_jobs',
            label: activeAsyncCount > 0 ? `异步任务 (${activeAsyncCount})` : '异步任务',
            content: (
              <AsyncJobsTab
                initialActiveOnly={asyncActiveOnly}
                initialJobId={asyncFocusJobId}
                onActiveCountChange={setActiveAsyncCount}
                onGoToProviders={() => setActiveTab('providers')}
              />
            ),
          },
          {
            value: 'profiles',
            label: '路由策略',
            content: <RoutingProfilesTab onOpenPlayground={handleOpenPlayground} />,
          },
          {
            value: 'providers',
            label: '渠道与模型',
            content: <ProvidersAndModelsTab onOpenPlayground={handleOpenPlayground} />,
          },
        ]}
      />

      <ModelPlaygroundDrawer
        open={playgroundOpen}
        onOpenChange={setPlaygroundOpen}
        target={playgroundTarget}
        targetLabel={playgroundLabel}
        modelType={playgroundModelType}
        configJson={playgroundConfigJson}
      />
    </PageContainer>
  );
}
