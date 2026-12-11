import type { ConnectorDto } from '@lingshu/shared';
import { Button, PageContainer, Tabs } from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { adminCapabilityApi, type AdminSkillDto } from '../../api/capability-api';
import { useAdminSession } from '../../session/admin-session';
import { OfficialConnectorsTab } from './OfficialConnectorsTab';
import { PlatformSkillsTab } from './PlatformSkillsTab';

type AdminConnectorsTabKey = 'connectors' | 'skills';

/** 管理端 `/connectors`「插件与连接器」双 Tab 运营台（FR-08~10, FR-CHG-03） */
export function AdminConnectorsPage() {
  const { permissions } = useAdminSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: AdminConnectorsTabKey =
    searchParams.get('tab') === 'skills' ? 'skills' : 'connectors';

  const canManage = permissions.includes('admin.agent.manage');

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | undefined>(undefined);
  const [connectors, setConnectors] = useState<readonly ConnectorDto[]>([]);
  const [skills, setSkills] = useState<readonly AdminSkillDto[]>([]);
  const [createConnTrigger, setCreateConnTrigger] = useState(0);
  const [createSkillTrigger, setCreateSkillTrigger] = useState(0);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(undefined);
    try {
      const [connRes, skillRes] = await Promise.all([
        adminCapabilityApi.listConnectors(),
        adminCapabilityApi.listSkills(),
      ]);
      setConnectors(connRes.items);
      setSkills(skillRes.items);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载官方连接器与技能目录失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const setTab = (next: string) => {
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
      description="统一管理官方连接器、985 工具计费项、沙箱试跑与平台/行业 Skill 2.0 资产。"
      actions={headerAction}
    >
      <div className="space-y-5">
        <Tabs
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
            connectors={connectors}
            loading={loading}
            error={errorMsg}
            canManage={canManage}
            createTriggerCount={createConnTrigger}
            onRefresh={() => void loadAll()}
          />
        ) : (
          <PlatformSkillsTab
            skills={skills}
            connectors={connectors}
            loading={loading}
            error={errorMsg}
            canManage={canManage}
            createTriggerCount={createSkillTrigger}
            onRefresh={() => void loadAll()}
          />
        )}
      </div>
    </PageContainer>
  );
}
