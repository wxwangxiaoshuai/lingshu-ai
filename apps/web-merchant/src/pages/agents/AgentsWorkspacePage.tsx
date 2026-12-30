import {
  hasPermission,
  type ConnectorDto,
  type ConnectorTemplateCatalogResponseDto,
} from '@lingshu/shared';
import { Button, InlineCallout, PageContainer, PageSkeleton, Tabs, TeamPageFrame } from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { merchantAgentApi, type AgentPresetItemDto, type AgentSkillItemDto } from '../../api/agent-api';
import { merchantCapabilityApi } from '../../api/capability-api';
import { useMerchantSession } from '../../session/merchant-session';
import { useLibraryLayout } from './use-library-layout';
import { AgentsPresetsTab } from './AgentsPresetsTab';
import { ConnectorsTab } from './ConnectorsTab';
import { SkillsLibraryTab } from './SkillsLibraryTab';

type AgentsTabKey = 'agents' | 'skills' | 'connectors';

function parseTab(raw: string | null): AgentsTabKey {
  if (raw === 'skills' || raw === 'connectors') return raw;
  return 'agents';
}

/** 商家端 `/agents`「数字员工」三 Tab 统一工作台（FR-01~04, FR-CHG-01） */
export function AgentsWorkspacePage() {
  const { user, tenant, currentStoreId } = useMerchantSession();
  // 身份切换时销毁上一个页面实例，避免旧请求、筛选及档案跨租户保留。
  return <Workspace key={JSON.stringify([tenant?.id, user?.id, user?.role, currentStoreId])} />;
}

function Workspace() {
  const { user, tenant } = useMerchantSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseTab(searchParams.get('tab'));
  const openId = searchParams.get('openId');

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [presets, setPresets] = useState<readonly AgentPresetItemDto[]>([]);
  const [skills, setSkills] = useState<readonly AgentSkillItemDto[]>([]);
  const [connectors, setConnectors] = useState<readonly ConnectorDto[]>([]);
  const [templateCatalog, setTemplateCatalog] =
    useState<ConnectorTemplateCatalogResponseDto | null>(null);
  const [skillCreateTrigger, setSkillCreateTrigger] = useState(0);
  const scope = tenant && user ? JSON.stringify([tenant.id, user.id]) : null;
  const [skillLayout, setSkillLayout] = useLibraryLayout(scope, 'skills');
  const [connectorLayout, setConnectorLayout] = useLibraryLayout(scope, 'connectors');
  const [wizardTrigger, setWizardTrigger] = useState(0);

  const canManageSkills = Boolean(user && hasPermission(user.role, 'agent.config.manage'));
  const canManageConnectors = Boolean(user && hasPermission(user.role, 'connector.manage'));
  const canViewBilling = Boolean(user && hasPermission(user.role, 'billing.view'));

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [presetsRes, skillsRes, connectorsRes, templatesRes] = await Promise.all([
        merchantAgentApi.listPresets(),
        merchantAgentApi.listSkills({ includeOfficial: true }),
        merchantCapabilityApi.listConnectors(),
        merchantCapabilityApi.listTemplates().catch(() => null),
      ]);
      setPresets(presetsRes.items);
      setSkills(skillsRes.items);
      setConnectors(connectorsRes.items);
      setTemplateCatalog(templatesRes);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载数字员工与能力数据失败');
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
    if (next !== 'connectors') nextParams.delete('openId');
    setSearchParams(nextParams, { replace: true });
  };

  const handleJumpConnector = (connectorId: string) => {
    const nextParams = new URLSearchParams();
    nextParams.set('tab', 'connectors');
    nextParams.set('openId', connectorId);
    setSearchParams(nextParams, { replace: true });
  };

  const headerAction =
    activeTab === 'skills' && canManageSkills ? (
      <Button type="button" variant="primary" onClick={() => setSkillCreateTrigger((n) => n + 1)}>
        新建技能
      </Button>
    ) : activeTab === 'connectors' ? (
      <Button type="button" variant="secondary" onClick={() => setWizardTrigger((n) => n + 1)}>
        接入自定义系统
      </Button>
    ) : undefined;

  return (
    <PageContainer width="workspace">
      <TeamPageFrame
        title="数字员工"
        action={headerAction}
        tabs={
          <Tabs
            ariaLabel="数字员工工作台切换"
            value={activeTab}
            onChange={setTab}
            items={[
              { value: 'agents', label: '数字员工' },
              { value: 'skills', label: '技能库' },
              { value: 'connectors', label: '连接器' },
            ]}
          />
        }
      >
        {errorMsg ? (
          <InlineCallout tone="error">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{errorMsg}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void loadAll()}>
                重试
              </Button>
            </div>
          </InlineCallout>
        ) : null}

        {loading ? (
          <PageSkeleton variant="dashboard" />
        ) : activeTab === 'agents' ? (
          errorMsg && presets.length === 0 ? null : (
            <AgentsPresetsTab
              presets={presets}
              skills={skills}
              connectors={connectors}
              canManageTeam={canManageConnectors}
              canViewBilling={canViewBilling}
              onJumpConnector={handleJumpConnector}
              onRefresh={() => void loadAll()}
            />
          )
        ) : activeTab === 'skills' ? (
          <SkillsLibraryTab
            layout={skillLayout}
            onLayoutChange={setSkillLayout}
            presets={presets}
            skills={skills}
            connectors={connectors}
            canManageSkills={canManageSkills}
            canManageConnectors={canManageConnectors}
            createTriggerCount={skillCreateTrigger}
            onRefresh={() => void loadAll()}
            onJumpConnector={handleJumpConnector}
          />
        ) : (
          <ConnectorsTab
            layout={connectorLayout}
            onLayoutChange={setConnectorLayout}
            connectors={connectors}
            templateCatalog={templateCatalog}
            canManageTeam={canManageConnectors}
            canViewBilling={canViewBilling}
            wizardTriggerCount={wizardTrigger}
            initialOpenId={openId}
            onRefresh={() => void loadAll()}
          />
        )}
      </TeamPageFrame>
    </PageContainer>
  );
}
