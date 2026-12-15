import type { ConnectorDto, MerchantAgentTeamItemDto } from '@lingshu/shared';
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
import type { AgentSkillItemDto } from '../../api/agent-api';
import { resolveTeamCardAction } from './team-card-rules';

interface AgentsPresetsTabProps {
  readonly presets: readonly MerchantAgentTeamItemDto[];
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
  readonly canViewBilling: boolean;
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

/** 商家端「数字员工」Tab：100% 由后端团队名录驱动，总管家为主入口，专项员工按声明式模式分流 */
export function AgentsPresetsTab({ presets, connectors, canViewBilling }: AgentsPresetsTabProps) {
  const navigate = useNavigate();
  const readyConnectors = connectors.filter(isConnectorReady);

  if (presets.length === 0) {
    return (
      <EmptyState
        icon={<Bot className="h-6 w-6" aria-hidden="true" />}
        title="暂无可用数字员工"
        description="刷新页面或前往 AI 经营总管家直接下达任务。"
      />
    );
  }

  const orchestrator = presets.find((a) => a.interactionMode === 'orchestrator_hub') ?? null;
  const specialistAgents = orchestrator
    ? presets.filter((a) => a.agentCode !== orchestrator.agentCode)
    : presets;
  const allIncluded =
    specialistAgents.length > 0 && specialistAgents.every((a) => a.accessDecision === 'INCLUDED');

  return (
    <div>
      {orchestrator ? (
        <AgentCollabStage
          title={orchestrator.name || 'AI 经营总管家'}
          description={
            orchestrator.description || '告诉我经营目标，我来拆解任务，\n协调团队一起完成。'
          }
          availability={orchestrator.accessDecision === 'TEMP_HIRE_ALLOWED' ? 'metered' : 'ready'}
          primaryActionLabel="进入工作台"
          onPrimaryAction={() => void navigate('/workbench')}
          steps={DEFAULT_COLLAB_STEPS}
        />
      ) : null}

      {specialistAgents.length > 0 ? (
        <AgentTeamBoard subtitle={allIncluded ? '已包含在当前套餐' : undefined}>
          {specialistAgents.map((agent) => {
            const spec = resolveTeamCardAction(agent, canViewBilling);
            const handleAction = spec.navigation
              ? () => {
                  const nav = spec.navigation!;
                  if (nav.type === 'workbench_prefill') {
                    void navigate('/workbench', {
                      state: nav.prompt ? { prefillPrompt: nav.prompt } : undefined,
                    });
                  } else {
                    void navigate(nav.path);
                  }
                }
              : undefined;

            return (
              <AgentTeamCard
                key={agent.agentCode}
                roleCode={agent.agentCode}
                icon={agent.icon}
                name={agent.name || '数字员工'}
                description={agent.description || '协助处理日常经营与获客任务。'}
                availability={spec.availability}
                actionLabel={spec.actionLabel}
                actionAriaLabel={spec.actionAriaLabel}
                onAction={handleAction}
                staticHint={'staticHint' in spec ? spec.staticHint : undefined}
                extra={
                  readyConnectors.length > 0 ? (
                    <>
                      {readyConnectors.slice(0, 3).map((c) => (
                        <Tag key={c.id} tone="gray">
                          {c.name}
                        </Tag>
                      ))}
                      {readyConnectors.length > 3 ? (
                        <Tag tone="gray">+{readyConnectors.length - 3}</Tag>
                      ) : null}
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
