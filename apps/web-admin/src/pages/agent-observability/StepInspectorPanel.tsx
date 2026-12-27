import type { AdminTaskGraphNodeDto, AdminTaskGraphStepDto } from '@lingshu/shared';
import { Divider, EmptyState, InlineCallout, StatusBadge, Surface, Text } from '@lingshu/ui';
import type { AdminReplayApprovalDto } from '../../api/agent-observability-api';
import {
  formatApprovalStatus,
  formatDurationMs,
  formatPrettyJsonOrText,
  formatRoleLabel,
  formatStepStatus,
} from './observability-helpers';
import { stepLabels } from './TaskTimeline';

export interface StepInspectorPanelProps {
  readonly node: AdminTaskGraphNodeDto | null;
  readonly step: AdminTaskGraphStepDto | null;
  readonly approvals: readonly AdminReplayApprovalDto[];
}

/** 右侧「步骤体检」面板：完整呈现状态、错误码、脱敏入参/出参、固定证据与关联人工审批 */
export function StepInspectorPanel({ node, step, approvals }: StepInspectorPanelProps) {
  if (!step) {
    return (
      <EmptyState
        title="请选择左侧对话步骤或时间线节点"
        description="点击对话流中的工具调用胶囊，或切换至「执行时间线」选择任意步骤查看入参、出参、报错与固定证据。"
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

  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      {isFailed ? (
        <InlineCallout tone="error">
          步骤执行异常{step.errorCode ? `（错误码：${step.errorCode}）` : ''}，请核对下方脱敏入参与返回摘要。
        </InlineCallout>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="space-y-0.5">
          <div>
            <Text size="label" tone="muted">
              步骤序号
            </Text>
          </div>
          <div>
            <Text size="body" weight="medium" className="tabular-nums">
              #{step.stepSeq}
            </Text>
          </div>
        </div>
        <div className="space-y-0.5">
          <div>
            <Text size="label" tone="muted">
              类型 / 工具
            </Text>
          </div>
          <div>
            <Text size="body" mono={Boolean(step.toolName)}>
              {step.toolName ?? stepLabels[step.entryKind]}
            </Text>
          </div>
        </div>
        <div className="space-y-0.5">
          <div>
            <Text size="label" tone="muted">
              执行耗时
            </Text>
          </div>
          <div>
            <Text size="body" className="tabular-nums">
              {formatDurationMs(step.durationMs)}
            </Text>
          </div>
        </div>
        <div className="space-y-0.5">
          <div>
            <Text size="label" tone="muted">
              状态
            </Text>
          </div>
          <div>
            <StatusBadge tone={stepStatusMeta.tone}>{stepStatusMeta.label}</StatusBadge>
          </div>
        </div>
      </div>

      <Divider />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Surface tone="plain" border="hairline" padding="sm">
          <div className="space-y-1.5">
            <Text size="label" tone="muted">
              脱敏入参摘要
            </Text>
            <pre tabIndex={0} className="max-h-48 overflow-auto whitespace-pre-wrap">
              <Text size="label" mono>
                {inputPretty || '无入参记录'}
              </Text>
            </pre>
          </div>
        </Surface>
        <Surface tone="plain" border="hairline" padding="sm">
          <div className="space-y-1.5">
            <Text size="label" tone="muted">
              脱敏返回摘要
            </Text>
            <pre tabIndex={0} className="max-h-48 overflow-auto whitespace-pre-wrap">
              <Text size="label" mono>
                {resultPretty || '无返回记录'}
              </Text>
            </pre>
          </div>
        </Surface>
      </div>

      <Divider />

      <div className="space-y-2">
        <Text size="label" tone="muted">
          固定证据快照（{step.pinnedEvidences.length}）
        </Text>
        {step.pinnedEvidences.length > 0 ? (
          step.pinnedEvidences.map((ev, i) => (
            <Surface key={`${ev.sourceId}-${i}`} tone="plain" border="hairline" padding="sm">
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
          ))
        ) : (
          <div>
            <Text size="label" tone="muted">
              当前步骤未记录固定查询证据。
            </Text>
          </div>
        )}
      </div>

      {turnApprovals.length > 0 ? (
        <>
          <Divider />
          <div className="space-y-2">
            <Text size="label" tone="muted">
              关联人工审批记录（{turnApprovals.length}）
            </Text>
            {turnApprovals.map((ap) => {
              const st = formatApprovalStatus(ap.status);
              return (
                <Surface key={ap.id} tone="plain" border="hairline" padding="sm">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Text size="body" weight="medium" mono>
                        {ap.toolName}
                      </Text>
                      <StatusBadge tone={st.tone}>{st.label}</StatusBadge>
                    </div>
                    <div>
                      <Text size="label" tone="muted">
                        审批角色：{formatRoleLabel(ap.decidedByRole)}
                        {ap.editDistanceBps !== null
                          ? ` · 人工改写幅度 ${(ap.editDistanceBps / 100).toFixed(1)}%`
                          : ''}
                      </Text>
                    </div>
                  </div>
                </Surface>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
