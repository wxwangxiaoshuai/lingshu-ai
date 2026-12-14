import { OFFICIAL_AI_AGENT_CATALOG, type AgentPresetListItem } from '@lingshu/shared';
import {
  AgentAvatar,
  InlineCallout,
  SegmentedControl,
  Surface,
  Tag,
  Text,
} from '@lingshu/ui';
import { useEffect, useMemo, useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';

type AgentBindingMode = 'OFF' | 'TEMP_HIRE' | 'INCLUDED';

export interface PlanAgentsBindingSectionProps {
  readonly open: boolean;
  readonly allowTempHire: boolean;
  readonly enabledAgents: readonly string[];
  readonly tempHireableAgents: readonly string[];
  readonly onChange: (next: {
    readonly enabledAgents: readonly string[];
    readonly tempHireableAgents: readonly string[];
  }) => void;
}

const FALLBACK_AGENTS: readonly AgentPresetListItem[] = Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(
  ([agentCode, meta]) => ({
    agentCode,
    name: meta.name,
    description: meta.summary,
    icon: null,
    status: 'ACTIVE',
    publishedVersion: 1,
    isProtected: agentCode === 'orchestrator',
  }),
);

/** 套餐 SKU「数字员工权益绑定」三态配置区块（不开放 / 按次雇佣 / 套餐内置，互斥防重） */
export function PlanAgentsBindingSection({
  open,
  allowTempHire,
  enabledAgents,
  tempHireableAgents,
  onChange,
}: PlanAgentsBindingSectionProps) {
  const [agents, setAgents] = useState<readonly AgentPresetListItem[]>(FALLBACK_AGENTS);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void adminCapabilityApi
      .listPresets({ page: 1, pageSize: 100 })
      .then((res) => {
        if (!cancelled && res.items.length > 0) {
          setAgents(res.items);
        }
      })
      .catch(() => {
        if (!cancelled) setAgents(FALLBACK_AGENTS);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const enabledSet = useMemo(() => new Set(enabledAgents), [enabledAgents]);
  const tempSet = useMemo(() => new Set(tempHireableAgents), [tempHireableAgents]);

  const setAgentMode = (agentCode: string, mode: AgentBindingMode) => {
    const nextEnabled = new Set(enabledAgents);
    const nextTemp = new Set(tempHireableAgents);

    nextEnabled.delete(agentCode);
    nextTemp.delete(agentCode);

    if (mode === 'INCLUDED' || agentCode === 'orchestrator') {
      nextEnabled.add(agentCode);
    } else if (mode === 'TEMP_HIRE' && allowTempHire) {
      nextTemp.add(agentCode);
    }

    onChange({
      enabledAgents: Array.from(nextEnabled),
      tempHireableAgents: Array.from(nextTemp),
    });
  };

  const options = allowTempHire
    ? ([
        { value: 'OFF', label: '不开放' },
        { value: 'TEMP_HIRE', label: '按次雇佣' },
        { value: 'INCLUDED', label: '套餐内置' },
      ] as const)
    : ([
        { value: 'OFF', label: '不开放' },
        { value: 'INCLUDED', label: '套餐内置' },
      ] as const);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <Text as="h3" size="label" weight="semibold">
            绑定数字员工权益
          </Text>
          <Text as="p" size="label" tone="muted">
            配置该套餐包含的内置员工与可按次雇佣员工；保存后对在役租户实时生效。
          </Text>
        </div>
        <div className="flex items-center gap-1.5">
          <Tag tone="blue">套餐内置 {enabledAgents.length} 位</Tag>
          {allowTempHire ? <Tag tone="gray">按次雇佣 {tempHireableAgents.length} 位</Tag> : null}
        </div>
      </div>

      {!allowTempHire ? (
        <InlineCallout tone="info">
          当前未开启「允许按次临时雇佣高阶员工」，仅可配置「套餐内置」或「不开放」；开启上方开关后可为员工分配「按次雇佣」。
        </InlineCallout>
      ) : null}

      <Surface tone="plain" radius="md" border="hairline" divided>
        {agents.map((agent) => {
          const isOrchestrator = agent.agentCode === 'orchestrator';
          const mode: AgentBindingMode = isOrchestrator || enabledSet.has(agent.agentCode)
            ? 'INCLUDED'
            : allowTempHire && tempSet.has(agent.agentCode)
              ? 'TEMP_HIRE'
              : 'OFF';

          return (
            <div
              key={agent.agentCode}
              className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <AgentAvatar roleCode={agent.agentCode} icon={agent.icon} size="sm" />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Text as="span" size="body" weight="medium" className="truncate">
                      {agent.name}
                    </Text>
                    {isOrchestrator ? <Tag tone="blue">核心必选</Tag> : null}
                    {!agent.publishedVersion ? <Tag tone="gray">草稿·发布后生效</Tag> : null}
                    {agent.status === 'DISABLED' ? <Tag tone="gray">已停用</Tag> : null}
                  </div>
                  <Text as="p" size="label" mono tone="muted" className="truncate">
                    {agent.agentCode}
                  </Text>
                </div>
              </div>

              {isOrchestrator ? (
                <Tag tone="blue">套餐内置（锁定）</Tag>
              ) : (
                <SegmentedControl<AgentBindingMode>
                  aria-label={`${agent.name}权益模式`}
                  value={mode}
                  onValueChange={(next) => setAgentMode(agent.agentCode, next)}
                  options={[...options]}
                />
              )}
            </div>
          );
        })}
      </Surface>
    </div>
  );
}
