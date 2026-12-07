import { useState } from 'react';
import type { ModelTarget, ModelType } from '@lingshu/shared';
import { PageContainer, Tabs } from '@lingshu/ui';
import { OverviewTab } from './OverviewTab';
import { RoutingProfilesTab } from './RoutingProfilesTab';
import { ProvidersAndModelsTab } from './ProvidersAndModelsTab';
import { ModelPlaygroundDrawer } from './ModelPlaygroundDrawer';

type GatewayTabKey = 'overview' | 'profiles' | 'providers';

/** 管理端「模型网关」主页面（3 个一级 Tab + 720px 上下文试跑抽屉） */
export function LlmGatewayPage() {
  const [activeTab, setActiveTab] = useState<GatewayTabKey>('overview');
  const [playgroundOpen, setPlaygroundOpen] = useState(false);
  const [playgroundTarget, setPlaygroundTarget] = useState<ModelTarget | null>(null);
  const [playgroundLabel, setPlaygroundLabel] = useState('');
  const [playgroundModelType, setPlaygroundModelType] = useState<ModelType>('llm');

  function handleOpenPlayground(target: ModelTarget, label: string, modelType: ModelType = 'llm') {
    setPlaygroundTarget(target);
    setPlaygroundLabel(label);
    setPlaygroundModelType(modelType);
    setPlaygroundOpen(true);
  }

  return (
    <PageContainer
      title="模型网关"
      description="管理模型渠道、智能路由策略、原位配价与运行大盘。"
    >
      <Tabs<GatewayTabKey>
        ariaLabel="模型网关模块切换"
        value={activeTab}
        onChange={setActiveTab}
        items={[
          {
            value: 'overview',
            label: '运行纵览',
            content: <OverviewTab />,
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
      />
    </PageContainer>
  );
}
