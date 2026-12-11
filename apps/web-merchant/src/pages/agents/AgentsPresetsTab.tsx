import { OFFICIAL_AI_AGENT_CATALOG, type ConnectorDto } from '@lingshu/shared';
import { AppIcon, Button, Card, EmptyState, Heading, StatusBadge, Tag, Text } from '@lingshu/ui';
import { Bot, Sparkles } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { AgentPresetItemDto, AgentSkillItemDto } from '../../api/agent-api';

interface AgentsPresetsTabProps {
  readonly presets: readonly AgentPresetItemDto[];
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
}

function isConnectorReady(c: ConnectorDto): boolean {
  return (
    c.status === 'ACTIVE' &&
    c.installedEnabled &&
    (c.authScope === 'NONE' || c.credentialStatus === 'CONFIGURED')
  );
}

/** 商家端「数字员工」Tab（FR-01：3 列卡片网格，仅展示人话职责与协作能力，不暴露 Prompt/灰度等研发字段） */
export function AgentsPresetsTab({ presets, skills, connectors }: AgentsPresetsTabProps) {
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
  const enabledSkillCount = skills.filter((s) => s.enabled).length;

  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Bot className="h-6 w-6" aria-hidden="true" />}
        title="暂无可用数字员工"
        description="刷新页面或前往 AI 经营总管家直接下达任务。"
      />
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {items.map((agent) => {
        const catalogMeta =
          OFFICIAL_AI_AGENT_CATALOG[agent.agentCode as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
        const displayName = agent.name || catalogMeta?.name || '数字员工';
        const description =
          agent.roleSummary || agent.description || catalogMeta?.summary || '协助处理日常经营与获客任务。';

        return (
          <Card key={agent.agentCode} className="flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <AppIcon hue="blue" size="md">
                    <Sparkles className="h-4 w-4" aria-hidden="true" />
                  </AppIcon>
                  <div className="min-w-0">
                    <Heading level={3} size="section" className="truncate">
                      {displayName}
                    </Heading>
                    <Text as="p" size="label" tone="muted">
                      可用技能 <Text as="span" mono>{enabledSkillCount}</Text> 项
                    </Text>
                  </div>
                </div>
                {agent.locked ? (
                  <StatusBadge tone="orange">按次雇佣</StatusBadge>
                ) : (
                  <StatusBadge tone="green">随时待命</StatusBadge>
                )}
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
  );
}
