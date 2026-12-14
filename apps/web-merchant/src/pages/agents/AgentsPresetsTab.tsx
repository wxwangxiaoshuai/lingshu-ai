import { OFFICIAL_AI_AGENT_CATALOG, type ConnectorDto } from '@lingshu/shared';
import {
  AgentCollabStage,
  AgentTeamBoard,
  AgentTeamCard,
  EmptyState,
  Tag,
  type AgentCollabStep,
} from '@lingshu/ui';
import { Bot } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { AgentPresetItemDto, AgentSkillItemDto } from '../../api/agent-api';

interface AgentsPresetsTabProps {
  readonly presets: readonly AgentPresetItemDto[];
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
}

const DEFAULT_COLLAB_STEPS: readonly AgentCollabStep[] = [
  {
    id: 'assign',
    label: '分工',
    activeRole: 'orchestrator',
    headline: '总管家明确活动目标，把门店特色和活动时间交给获客官。',
    deliverable: '门店特色、时间与到店目标',
  },
  {
    id: 'draft',
    label: '撰写',
    activeRole: 'acquisition',
    headline: '获客官写好邀约文案，交给法务官检查宣传用语。',
    deliverable: '活动邀约初稿',
  },
  {
    id: 'review',
    label: '审校',
    activeRole: 'legal',
    headline: '法务官标出有风险的表述，把修改建议交回总管家。',
    deliverable: '有风险的表述和替换建议',
  },
  {
    id: 'summary',
    label: '汇总',
    activeRole: 'orchestrator',
    headline: '总管家汇总文案和修改建议，等你确认。',
    deliverable: '交还商家确认的文案',
  },
];

function isConnectorReady(c: ConnectorDto): boolean {
  return (
    c.status === 'ACTIVE' &&
    c.installedEnabled &&
    (c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED')
  );
}

/** 商家端「数字员工」Tab：总管家舞台 + 团队卡，按钮仍进入原工作台 */
export function AgentsPresetsTab({ presets, connectors }: AgentsPresetsTabProps) {
  const navigate = useNavigate();

  const items: readonly AgentPresetItemDto[] =
    presets.length > 0
      ? presets
      : Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(([agentCode, meta]) => ({
          agentCode,
          name: meta.name,
          roleSummary: meta.summary,
          includedInPlan: true,
        }));

  const readyConnectors = connectors.filter(isConnectorReady);

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Bot className="h-6 w-6" aria-hidden="true" />}
        title="暂无可用数字员工"
        description="刷新页面或前往 AI 经营总管家直接下达任务。"
      />
    );
  }

  const orchestrator = items.find((a) => a.agentCode === 'orchestrator') ?? null;
  const specialistAgents = orchestrator ? items.filter((a) => a.agentCode !== 'orchestrator') : items;
  const allIncluded = specialistAgents.every((a) => !a.locked);

  const openWorkbench = (agentCode: string) => {
    void navigate(`/workbench?agentCode=${encodeURIComponent(agentCode)}`);
  };

  return (
    <div>
      {orchestrator ? (
        <AgentCollabStage
          title={orchestrator.name || 'AI 经营总管家'}
          description={
            orchestrator.roleSummary ||
            orchestrator.description ||
            '告诉我经营目标，我来拆解任务，\n协调团队一起完成。'
          }
          availability={orchestrator.locked ? 'metered' : 'ready'}
          primaryActionLabel="找 TA 干活"
          onPrimaryAction={() => openWorkbench('orchestrator')}
          steps={DEFAULT_COLLAB_STEPS}
        />
      ) : null}

      {specialistAgents.length > 0 ? (
        <AgentTeamBoard subtitle={allIncluded ? '已包含在当前套餐' : undefined}>
          {specialistAgents.map((agent) => {
            const catalogMeta = OFFICIAL_AI_AGENT_CATALOG[agent.agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
            const displayName = agent.name || catalogMeta?.name || '数字员工';
            const description =
              agent.roleSummary || agent.description || catalogMeta?.summary || '协助处理日常经营与获客任务。';
            return (
              <AgentTeamCard
                key={agent.agentCode}
                roleCode={agent.agentCode}
                icon={agent.icon}
                name={displayName}
                description={description}
                availability={agent.locked ? 'metered' : 'ready'}
                onWork={() => openWorkbench(agent.agentCode)}
                extra={
                  readyConnectors.length > 0 ? (
                    <>
                      {readyConnectors.slice(0, 3).map((c) => (
                        <Tag key={c.id} tone="gray">{c.name}</Tag>
                      ))}
                      {readyConnectors.length > 3 ? <Tag tone="gray">+{readyConnectors.length - 3}</Tag> : null}
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </AgentTeamBoard>
      ) : null}
    </div>
  );
}
