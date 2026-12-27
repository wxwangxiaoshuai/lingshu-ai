import type { AdminTaskGraphNodeDto, AdminTaskGraphStepDto } from '@lingshu/shared';
import {
  Accordion,
  Button,
  Divider,
  EmptyState,
  InlineCallout,
  OpsKvRow,
  OpsStatsStrip,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { Copy } from 'lucide-react';
import type { AdminReplayApprovalDto } from '../../api/agent-observability-api';
import {
  formatApprovalStatus,
  formatDurationMs,
  formatPrettyJsonOrText,
  formatRoleLabel,
  formatStepStatus,
} from './observability-helpers';
import { extractStructuredKvRows, formatToolLabel } from './payload-formatter';
import { stepLabels } from './TaskTimeline';

export interface StepInspectorPanelProps {
  readonly node: AdminTaskGraphNodeDto | null;
  readonly step: AdminTaskGraphStepDto | null;
  readonly approvals: readonly AdminReplayApprovalDto[];
}

function PayloadSection({
  title,
  raw,
}: {
  readonly title: string;
  readonly raw: string | undefined;
}) {
  if (!raw || !raw.trim()) return null;
  const rows = extractStructuredKvRows(raw);

  return (
    <div className="space-y-2">
      <Text size="label" weight="semibold" tone="muted">
        {title}
      </Text>
      {rows.length > 0 ? (
        <Surface tone="plain" border="hairline" radius="md" padding="sm">
          <div className="space-y-1.5">
            {rows.map((r) => (
              <OpsKvRow key={r.key} label={r.label} value={r.value} mono={r.mono} />
            ))}
          </div>
        </Surface>
      ) : (
        <Surface tone="subtle" radius="md" padding="sm">
          <Text size="body">{raw}</Text>
        </Surface>
      )}
    </div>
  );
}

/** 精装修「步骤体检」面板：OpsStatsStrip 顶部摘要 + 结构化键值行 + 按需折叠原始 JSON */
export function StepInspectorPanel({ node, step, approvals }: StepInspectorPanelProps) {
  if (!step) {
    return (
      <EmptyState
        title="请选择左侧对话步骤或时间线节点"
        description="点击对话流中的任意工具条，或切换至「执行时间线」选择步骤查看结构化入参、结果与证据。"
      />
    );
  }

  const turnApprovals = node
    ? approvals.filter((a) => !a.turnId || a.turnId === node.turnId)
    : approvals;

  const isFailed = step.status === 'FAILED' || step.status === 'NEEDS_RECONCILE' || Boolean(step.errorCode);
  const stepStatusMeta = formatStepStatus(step.status);
  const inputPretty = formatPrettyJsonOrText(step.inputSummary);
  const resultPretty = formatPrettyJsonOrText(step.resultSummary);
  const rawCombined = [
    inputPretty ? `// 入参\n${inputPretty}` : '',
    resultPretty ? `// 返回\n${resultPretty}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const handleCopyRaw = async () => {
    try {
      await navigator.clipboard.writeText(rawCombined);
      toast.success('已复制原始脱敏载荷');
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  };

  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      {isFailed ? (
        <InlineCallout tone="error">
          步骤执行异常{step.errorCode ? `（错误码：${step.errorCode}）` : ''}，请核对下方执行详情。
        </InlineCallout>
      ) : null}

      <OpsStatsStrip
        ariaLabel="步骤关键信息"
        items={[
          { key: 'seq', label: '步骤序号', value: `#${step.stepSeq}` },
          {
            key: 'kind',
            label: '执行动作',
            value: step.toolName ? formatToolLabel(step.toolName) : stepLabels[step.entryKind],
          },
          { key: 'dur', label: '执行耗时', value: formatDurationMs(step.durationMs) },
          {
            key: 'status',
            label: '执行状态',
            value: <StatusBadge tone={stepStatusMeta.tone}>{stepStatusMeta.label}</StatusBadge>,
          },
        ]}
      />

      {step.inputSummary || step.resultSummary ? (
        <div className="space-y-3">
          <PayloadSection title="执行入参" raw={step.inputSummary} />
          <PayloadSection title="执行结果" raw={step.resultSummary} />
        </div>
      ) : (
        <Surface tone="subtle" radius="md" padding="sm">
          <Text size="label" tone="muted">
            当前步骤未记录入参或返回载荷。
          </Text>
        </Surface>
      )}

      {step.pinnedEvidences.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-2">
            <Text size="label" weight="semibold" tone="muted">
              固定证据快照（{step.pinnedEvidences.length}）
            </Text>
            {step.pinnedEvidences.map((ev, i) => (
              <Surface key={`${ev.sourceId}-${i}`} tone="plain" border="hairline" radius="md" padding="sm">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Text size="body" weight="medium">
                      {ev.sourceTitle}
                    </Text>
                    <Text size="label" tone="muted" mono>
                      {ev.versionOrHash}
                    </Text>
                  </div>
                  <div>
                    <Text size="label" tone="subtle">
                      {ev.snippetDigest}
                    </Text>
                  </div>
                </div>
              </Surface>
            ))}
          </div>
        </>
      ) : null}

      {turnApprovals.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-2">
            <Text size="label" weight="semibold" tone="muted">
              关联人工审批（{turnApprovals.length}）
            </Text>
            {turnApprovals.map((ap) => {
              const st = formatApprovalStatus(ap.status);
              return (
                <Surface key={ap.id} tone="plain" border="hairline" radius="md" padding="sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div>
                        <Text size="body" weight="medium">
                          {formatToolLabel(ap.toolName)}
                        </Text>
                      </div>
                      <div>
                        <Text size="label" tone="muted">
                          审批角色：{formatRoleLabel(ap.decidedByRole)}
                          {ap.editDistanceBps !== null
                            ? ` · 人工改写 ${(ap.editDistanceBps / 100).toFixed(1)}%`
                            : ''}
                        </Text>
                      </div>
                    </div>
                    <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                  </div>
                </Surface>
              );
            })}
          </div>
        </>
      ) : null}

      {rawCombined ? (
        <Accordion
          type="single"
          collapsible
          items={[
            {
              value: 'raw-json',
              title: (
                <Text size="label" weight="medium" tone="muted">
                  查看原始脱敏载荷（JSON）
                </Text>
              ),
              content: (
                <div className="space-y-2">
                  <div className="flex justify-end">
                    <Button variant="ghost" size="sm" onClick={() => void handleCopyRaw()}>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      复制 JSON
                    </Button>
                  </div>
                  <Surface tone="subtle" radius="md" padding="sm">
                    <pre tabIndex={0} className="max-h-60 overflow-auto whitespace-pre-wrap">
                      <Text size="label" mono>
                        {rawCombined}
                      </Text>
                    </pre>
                  </Surface>
                </div>
              ),
            },
          ]}
        />
      ) : null}
    </div>
  );
}
