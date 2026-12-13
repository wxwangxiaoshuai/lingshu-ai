import { OFFICIAL_AI_AGENT_CATALOG, type ConnectorDto } from '@lingshu/shared';
import {
  AgentCollabStage,
  AgentMechaAvatar,
  Button,
  Card,
  EmptyState,
  Heading,
  StatusBadge,
  Tag,
  Text,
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
    label: '任务分工',
    activeRole: 'orchestrator',
    headline: 'AI 经营总管家拆解本周新品推广目标',
    deliverable: '3 项渠道任务清单与责任数字员工排期',
  },
  {
    id: 'draft',
    label: '内容撰写',
    activeRole: 'acquisition',
    headline: '获客官结合门店知识库撰写种草文案',
    deliverable: '小红书图文初稿与 3 组高转化标题',
  },
  {
    id: 'review',
    label: '合规审校',
    activeRole: 'legal',
    headline: 'AI 法务官完成广告法违禁词逐句复检',
    deliverable: '0 风险合规终稿与替换词对照建议',
  },
  {
    id: 'summary',
    label: '汇总确认',
    activeRole: 'orchestrator',
    headline: '总管家在对话流中呈报终稿，一键确认即发布',
    deliverable: '原位可确认发布卡片与预计曝光归因',
  },
];

function isConnectorReady(c: ConnectorDto): boolean {
  return (
    c.status === 'ACTIVE' &&
    c.installedEnabled &&
    (c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED')
  );
}

/** 商家端「数字员工」Tab（FR-05：总管家机甲协作主视觉 + 浅色机甲角色卡，不暴露 Prompt/灰度等研发字段） */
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
  const specialistAgents = orchestrator
    ? items.filter((a) => a.agentCode !== 'orchestrator')
    : items;

  const allIncluded = specialistAgents.every((a) => !a.locked);

  return (
    <div className="space-y-5">
      {orchestrator ? (
        <AgentCollabStage
          title={orchestrator.name || 'AI 经营总管家'}
          description={
            orchestrator.roleSummary ||
            orchestrator.description ||
            '告诉我经营目标，我来拆解任务，协调团队一起完成。'
          }
          primaryActionLabel="找 TA 干活"
          onPrimaryAction={() => void navigate('/workbench?agentCode=orchestrator')}
          steps={DEFAULT_COLLAB_STEPS}
        />
      ) : null}

      {specialistAgents.length > 0 ? (
        <section className="space-y-3" aria-label="我的团队">
          <div className="flex items-baseline gap-2.5">
            <Heading level={3} size="section">我的团队</Heading>
            {allIncluded ? <Text size="label" tone="muted">已包含在当前套餐</Text> : null}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {specialistAgents.map((agent) => {
              const catalogMeta =
                OFFICIAL_AI_AGENT_CATALOG[agent.agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
              const displayName = agent.name || catalogMeta?.name || '数字员工';
              const description =
                agent.roleSummary || agent.description || catalogMeta?.summary || '协助处理日常经营与获客任务。';

              return (
                <Card key={agent.agentCode} className="flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <AgentMechaAvatar roleCode={agent.agentCode} size="lg" />
                      <div className="min-w-0 space-y-1">
                        <Heading level={4} size="section" className="truncate">
                          {displayName}
                        </Heading>
                        {agent.locked ? (
                          <StatusBadge tone="orange">按次雇佣</StatusBadge>
                        ) : (
                          <StatusBadge tone="green">随时待命</StatusBadge>
                        )}
                      </div>
                    </div>

                  <Text as="p" size="body" tone="muted" className="line-clamp-2">
                    {description}
                  </Text>

                  {readyConnectors.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {readyConnectors.slice(0, 3).map((c) => (
                        <Tag key={c.id} tone="gray">
                          {c.name}
                        </Tag>
                      ))}
                      {readyConnectors.length > 3 ? (
                        <Tag tone="gray">+{readyConnectors.length - 3}</Tag>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="flex items-center justify-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void navigate(`/workbench?agentCode=${encodeURIComponent(agent.agentCode)}`)}
                  >
                    找 TA 干活
                  </Button>
                </div>
              </Card>
            );
          })}
        </div>
        </section>
      ) : null}
    </div>
  );
}
