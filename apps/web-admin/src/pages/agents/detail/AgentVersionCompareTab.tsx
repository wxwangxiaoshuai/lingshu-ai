import {
  AGENT_BUILTIN_TOOL_MAP,
  AGENT_CONNECTOR_POLICY_MODE_LABELS,
  AGENT_KB_POLICY_MODE_LABELS,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  formatHitlActionTypeLabel,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  resolveHarnessRunPolicy,
  type AgentBuiltinToolCode,
  type AgentConnectorPolicy,
  type AgentKbPolicy,
  type AgentPresetListItem,
  type AgentPresetVersionDto,
  type ChatRoutingProfileSummaryDto,
} from '@lingshu/shared';
import {
  Button,
  EmptyState,
  SelectInput,
  Surface,
  Switch,
  Tag,
  Text,
  TextLineDiff,
  VersionDiffTable,
  type VersionDiffRow,
} from '@lingshu/ui';
import { ArrowLeftRight, GitCompare } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  HITL_LEVEL_SHORT_LABELS,
  SESSION_QUEUE_POLICY_LABELS,
  VERSION_STATUS_META,
} from './agent-category';

export interface AgentVersionCompareTabProps {
  readonly versions: readonly AgentPresetVersionDto[];
  readonly chatProfiles: readonly ChatRoutingProfileSummaryDto[];
  readonly allPresets: readonly AgentPresetListItem[];
  readonly skills?: readonly { readonly skillCode: string; readonly title: string }[];
  readonly initialRightVersion: number | null;
}

function sameStringSet(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined): boolean {
  const sa = [...new Set(a ?? [])].sort();
  const sb = [...new Set(b ?? [])].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function formatTools(tools: readonly string[]): string {
  if (tools.length === 0) return '无';
  return tools.map((c) => AGENT_BUILTIN_TOOL_MAP[c as AgentBuiltinToolCode]?.label ?? c).join('、');
}

function formatConnectorPolicy(policy: AgentConnectorPolicy): string {
  const base = AGENT_CONNECTOR_POLICY_MODE_LABELS[policy.mode];
  if (policy.mode !== 'ALLOWLIST') return base;
  const cats = policy.allowedCategories.map((c) => CONNECTOR_CAPABILITY_CATEGORY_LABELS[c]);
  const detail = [
    ...(cats.length > 0 ? [`分类：${cats.join('、')}`] : []),
    ...(policy.allowedConnectorIds.length > 0 ? [`指定连接器 ${policy.allowedConnectorIds.length} 个`] : []),
  ];
  return detail.length > 0 ? `${base}（${detail.join('；')}）` : base;
}

function formatKbPolicy(policy: AgentKbPolicy): string {
  const base = AGENT_KB_POLICY_MODE_LABELS[policy.mode];
  if (policy.mode !== 'SCOPED') return base;
  const scopes = policy.recommendedBizScopes.map((s) => KB_BIZ_SCOPE_CATEGORY_LABELS[s]);
  const detail = [
    ...(scopes.length > 0 ? [`分类：${scopes.join('、')}`] : []),
    ...(policy.recommendedPlatformKbIds.length > 0 ? [`指定官方库 ${policy.recommendedPlatformKbIds.length} 个`] : []),
  ];
  return detail.length > 0 ? `${base}（${detail.join('；')}）` : base;
}

function formatAgentWhitelist(
  codes: readonly string[] | null | undefined,
  agentNameByCode: ReadonlyMap<string, string>,
): string {
  if (!codes || codes.length === 0) return '不限（全部可用员工）';
  return codes.map((c) => agentNameByCode.get(c) ?? c).join('、');
}

function formatSkillWhitelist(
  codes: readonly string[] | null | undefined,
  skillTitleByCode: ReadonlyMap<string, string>,
): string {
  if (!codes || codes.length === 0) return '不限（全部可用技能）';
  return codes.map((c) => skillTitleByCode.get(c) ?? c).join('、');
}

function formatHitlSummary(map: Readonly<Record<string, string>>): string {
  const entries = Object.entries(map);
  if (entries.length === 0) return '无自定义覆写';
  return entries
    .map(([k, v]) => `${formatHitlActionTypeLabel(k)} → ${HITL_LEVEL_SHORT_LABELS[v as keyof typeof HITL_LEVEL_SHORT_LABELS] ?? v}`)
    .join('；');
}

/** Tab 3：版本结构化 Diff 对比（中文分区对照 + Prompt 行级高亮 Diff，零裸 JSON） */
export function AgentVersionCompareTab({
  versions,
  chatProfiles,
  allPresets,
  skills,
  initialRightVersion,
}: AgentVersionCompareTabProps) {
  const publishedVer = versions.find((v) => v.status === 'PUBLISHED');
  const draftVer = versions.find((v) => v.status === 'DRAFT');
  const defaultRight = initialRightVersion ?? draftVer?.version ?? versions[0]?.version ?? 1;
  const defaultLeft =
    publishedVer && publishedVer.version !== defaultRight
      ? publishedVer.version
      : versions.find((v) => v.version !== defaultRight)?.version ?? versions[0]?.version ?? 1;

  const [leftVersion, setLeftVersion] = useState<number>(defaultLeft);
  const [rightVersion, setRightVersion] = useState<number>(defaultRight);
  const [onlyChanges, setOnlyChanges] = useState(true);

  useEffect(() => {
    if (initialRightVersion !== null) {
      setRightVersion(initialRightVersion);
      if (publishedVer && publishedVer.version !== initialRightVersion) {
        setLeftVersion(publishedVer.version);
      }
    }
  }, [initialRightVersion, publishedVer]);

  const agentNameByCode = useMemo(
    () => new Map(allPresets.map((p) => [p.agentCode, p.name])),
    [allPresets],
  );
  const skillTitleByCode = useMemo(
    () => new Map((skills ?? []).map((s) => [s.skillCode, s.title])),
    [skills],
  );

  const leftObj = versions.find((v) => v.version === leftVersion) ?? null;
  const rightObj = versions.find((v) => v.version === rightVersion) ?? null;

  const resolveProfileName = (key: string) => {
    const found = chatProfiles.find((p) => p.profileKey === key);
    return found ? `${found.displayName}（${key}）` : key;
  };

  const diffRows = useMemo<readonly VersionDiffRow[]>(() => {
    if (!leftObj || !rightObj) return [];
    const lp = resolveHarnessRunPolicy(leftObj.harnessPolicy ?? {});
    const rp = resolveHarnessRunPolicy(rightObj.harnessPolicy ?? {});
    const hitlKeys = new Set([
      ...Object.keys(leftObj.hitlActionOverrides ?? {}),
      ...Object.keys(rightObj.hitlActionOverrides ?? {}),
    ]);
    let hitlDeltaCount = 0;
    for (const k of hitlKeys) {
      if (leftObj.hitlActionOverrides?.[k] !== rightObj.hitlActionOverrides?.[k]) hitlDeltaCount += 1;
    }

    const allRows: VersionDiffRow[] = [
      {
        key: 'modelProfileKey',
        label: '对话模型路由策略',
        before: resolveProfileName(leftObj.modelProfileKey),
        after: resolveProfileName(rightObj.modelProfileKey),
        changed: leftObj.modelProfileKey !== rightObj.modelProfileKey,
      },
      {
        key: 'allowedTools',
        label: '内置与协同工具',
        before: formatTools(leftObj.allowedTools),
        after: formatTools(rightObj.allowedTools),
        changed: !sameStringSet(leftObj.allowedTools, rightObj.allowedTools),
      },
      {
        key: 'connectorPolicy',
        label: '连接器权限策略',
        before: formatConnectorPolicy(leftObj.connectorPolicy),
        after: formatConnectorPolicy(rightObj.connectorPolicy),
        changed: formatConnectorPolicy(leftObj.connectorPolicy) !== formatConnectorPolicy(rightObj.connectorPolicy),
      },
      {
        key: 'kbPolicy',
        label: '知识库默认策略',
        before: formatKbPolicy(leftObj.kbPolicy),
        after: formatKbPolicy(rightObj.kbPolicy),
        changed: formatKbPolicy(leftObj.kbPolicy) !== formatKbPolicy(rightObj.kbPolicy),
      },
      {
        key: 'delegateTargetCodes',
        label: '协同委派目标白名单',
        before: formatAgentWhitelist(leftObj.delegateTargetCodes, agentNameByCode),
        after: formatAgentWhitelist(rightObj.delegateTargetCodes, agentNameByCode),
        changed: !sameStringSet(leftObj.delegateTargetCodes, rightObj.delegateTargetCodes),
      },
      {
        key: 'handoffTargetCodes',
        label: '业务移交目标白名单',
        before: formatAgentWhitelist(leftObj.handoffTargetCodes, agentNameByCode),
        after: formatAgentWhitelist(rightObj.handoffTargetCodes, agentNameByCode),
        changed: !sameStringSet(leftObj.handoffTargetCodes, rightObj.handoffTargetCodes),
      },
      {
        key: 'boundSkillCodes',
        label: '绑定 SOP 技能',
        before: formatSkillWhitelist(leftObj.boundSkillCodes, skillTitleByCode),
        after: formatSkillWhitelist(rightObj.boundSkillCodes, skillTitleByCode),
        changed: !sameStringSet(leftObj.boundSkillCodes, rightObj.boundSkillCodes),
      },
      {
        key: 'maxSteps',
        label: '最大推理步数',
        before: `${lp.maxSteps} 步`,
        after: `${rp.maxSteps} 步`,
        changed: lp.maxSteps !== rp.maxSteps,
        mono: true,
      },
      {
        key: 'maxRunCredits',
        label: '单轮积分预算上限',
        before: `${lp.maxRunCredits} 点`,
        after: `${rp.maxRunCredits} 点`,
        changed: lp.maxRunCredits !== rp.maxRunCredits,
        mono: true,
      },
      {
        key: 'maxRunDurationMs',
        label: '最长运行时间',
        before: `${Math.round(lp.maxRunDurationMs / 1000)} 秒`,
        after: `${Math.round(rp.maxRunDurationMs / 1000)} 秒`,
        changed: lp.maxRunDurationMs !== rp.maxRunDurationMs,
        mono: true,
      },
      {
        key: 'consecutiveToolFailureLimit',
        label: '连续工具失败熔断',
        before: `${lp.consecutiveToolFailureLimit} 次`,
        after: `${rp.consecutiveToolFailureLimit} 次`,
        changed: lp.consecutiveToolFailureLimit !== rp.consecutiveToolFailureLimit,
        mono: true,
      },
      {
        key: 'repeatToolCallThreshold',
        label: '重复调用死循环阈值',
        before: `${lp.repeatToolCallThreshold} 次`,
        after: `${rp.repeatToolCallThreshold} 次`,
        changed: lp.repeatToolCallThreshold !== rp.repeatToolCallThreshold,
        mono: true,
      },
      {
        key: 'memoryEnabled',
        label: 'L3 长期偏好记忆',
        before: lp.memoryEnabled ? '开启' : '关闭',
        after: rp.memoryEnabled ? '开启' : '关闭',
        changed: lp.memoryEnabled !== rp.memoryEnabled,
      },
      {
        key: 'keepRecentMessages',
        label: '上下文压缩保留条数',
        before: `${lp.keepRecentMessages} 条`,
        after: `${rp.keepRecentMessages} 条`,
        changed: lp.keepRecentMessages !== rp.keepRecentMessages,
        mono: true,
      },
      {
        key: 'outputComplianceMode',
        label: '输出合规模式',
        before:
          lp.outputComplianceMode === 'OFF'
            ? '关闭对话流自检'
            : lp.outputComplianceMode === 'BUFFER_BEFORE_SEND'
              ? '先审后发'
              : '流式后置标注',
        after:
          rp.outputComplianceMode === 'OFF'
            ? '关闭对话流自检'
            : rp.outputComplianceMode === 'BUFFER_BEFORE_SEND'
              ? '先审后发'
              : '流式后置标注',
        changed: lp.outputComplianceMode !== rp.outputComplianceMode,
      },
      {
        key: 'thinkingMode',
        label: '默认思考深度',
        before: lp.thinkingMode === 'DEEP' ? '深度思考' : '自动思考',
        after: rp.thinkingMode === 'DEEP' ? '深度思考' : '自动思考',
        changed: lp.thinkingMode !== rp.thinkingMode,
      },
      {
        key: 'sessionQueuePolicy',
        label: '同会话排队策略',
        before: `${SESSION_QUEUE_POLICY_LABELS[lp.sessionQueuePolicy] ?? lp.sessionQueuePolicy}（防抖 ${lp.debounceMs}ms）`,
        after: `${SESSION_QUEUE_POLICY_LABELS[rp.sessionQueuePolicy] ?? rp.sessionQueuePolicy}（防抖 ${rp.debounceMs}ms）`,
        changed: lp.sessionQueuePolicy !== rp.sessionQueuePolicy || lp.debounceMs !== rp.debounceMs,
      },
      {
        key: 'hitlActionOverrides',
        label: `分级审批覆写（变更 ${hitlDeltaCount} 项）`,
        before: formatHitlSummary(leftObj.hitlActionOverrides ?? {}),
        after: formatHitlSummary(rightObj.hitlActionOverrides ?? {}),
        changed: hitlDeltaCount > 0,
      },
    ];
    return onlyChanges ? allRows.filter((r) => r.changed) : allRows;
  }, [leftObj, rightObj, onlyChanges, chatProfiles, agentNameByCode, skillTitleByCode]);

  if (versions.length < 2) {
    return (
      <EmptyState
        icon={<GitCompare className="h-8 w-8" aria-hidden="true" />}
        title="暂无可对比的多个版本"
        description="当前仅存在 1 个版本，派生新草稿或产生历史版本后即可在此查看结构化差异。"
      />
    );
  }

  const versionOptions = versions.map((v) => ({
    value: String(v.version),
    label: `v${v.version}（${VERSION_STATUS_META[v.status].label}）`,
  }));

  return (
    <div className="space-y-5">
      <Surface
        tone="plain"
        border="hairline"
        radius="lg"
        padding="md"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-48">
            <SelectInput
              aria-label="基准版本"
              value={String(leftVersion)}
              options={versionOptions}
              onValueChange={(v) => setLeftVersion(Number(v))}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="对调左右对比版本"
            onClick={() => {
              setLeftVersion(rightVersion);
              setRightVersion(leftVersion);
            }}
          >
            <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
          </Button>
          <div className="w-48">
            <SelectInput
              aria-label="对比版本"
              value={String(rightVersion)}
              options={versionOptions}
              onValueChange={(v) => setRightVersion(Number(v))}
            />
          </div>
          <Tag tone="blue">结构化变更 {diffRows.filter((r) => r.changed).length} 项</Tag>
        </div>

        <div className="flex items-center gap-2">
          <Text as="span" size="label" tone="muted">
            仅看差异
          </Text>
          <Switch checked={onlyChanges} aria-label="仅看差异" onCheckedChange={setOnlyChanges} />
        </div>
      </Surface>

      {leftObj && rightObj ? (
        <div className="space-y-5">
          <VersionDiffTable
            fromVersionLabel={`v${leftObj.version}（${VERSION_STATUS_META[leftObj.status].label}）`}
            toVersionLabel={`v${rightObj.version}（${VERSION_STATUS_META[rightObj.status].label}）`}
            rows={diffRows}
          />

          <TextLineDiff
            beforeLabel={`v${leftObj.version} 工作指令`}
            afterLabel={`v${rightObj.version} 工作指令`}
            beforeText={leftObj.systemPrompt}
            afterText={rightObj.systemPrompt}
            onlyChanges={onlyChanges}
          />
        </div>
      ) : null}
    </div>
  );
}
