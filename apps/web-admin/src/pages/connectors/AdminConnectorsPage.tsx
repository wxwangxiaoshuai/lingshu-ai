import { Button, PageContainer, UnderlineTabs } from '@lingshu/ui';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { useAdminSession } from '../../session/admin-session';
import { OfficialConnectorsTab } from './OfficialConnectorsTab';
import { PlatformSkillsTab } from './PlatformSkillsTab';

type AdminConnectorsTabKey = 'connectors' | 'skills';

/** 管理端 `/connectors`「插件与连接器」双 Tab 运营台（官方连接器 + 平台与行业技能，均走后端真分页） */
export function AdminConnectorsPage() {
  const { permissions } = useAdminSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: AdminConnectorsTabKey =
    searchParams.get('tab') === 'skills' ? 'skills' : 'connectors';

  const canManage = permissions.includes('admin.agent.manage');
  const [createConnTrigger, setCreateConnTrigger] = useState(0);
  const [createSkillTrigger, setCreateSkillTrigger] = useState(0);

  const setTab = (next: AdminConnectorsTabKey) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', next);
    setSearchParams(nextParams, { replace: true });
  };

  const headerAction = canManage ? (
    activeTab === 'connectors' ? (
      <Button type="button" variant="primary" onClick={() => setCreateConnTrigger((n) => n + 1)}>
        新建官方连接器
      </Button>
    ) : (
      <Button type="button" variant="primary" onClick={() => setCreateSkillTrigger((n) => n + 1)}>
        新建技能
      </Button>
    )
  ) : undefined;

  return (
    <PageContainer
      title="插件与连接器"
      description="统一管理官方连接器、平台托管凭证、工具计费项、沙箱试跑与平台/行业技能资产。"
      actions={headerAction}
    >
      <div className="space-y-5">
        <UnderlineTabs<AdminConnectorsTabKey>
          ariaLabel="插件与连接器运营切换"
          value={activeTab}
          onChange={setTab}
          items={[
            { value: 'connectors', label: '官方连接器' },
            { value: 'skills', label: '平台与行业技能' },
          ]}
        />

        {activeTab === 'connectors' ? (
          <OfficialConnectorsTab
            canManage={canManage}
            createTriggerCount={createConnTrigger}
          />
        ) : (
          <PlatformSkillsTab
            canManage={canManage}
            createTriggerCount={createSkillTrigger}
          />
        )}
      </div>
    </PageContainer>
  );
}
