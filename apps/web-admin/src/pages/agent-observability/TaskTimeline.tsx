import {
  AGENT_TURN_STATUS_LABELS,
  type AdminTaskGraphNodeDto,
  type AdminTaskGraphStepDto,
} from '@lingshu/shared';
import { Button, Progress, StatusBadge, Surface, Text } from '@lingshu/ui';
import { formatDurationMs, formatStepStatus, resolveAgentDisplay } from './observability-helpers';
import { formatToolLabel } from './payload-formatter';

export const stepLabels: Record<AdminTaskGraphStepDto['entryKind'], string> = {
  LLM_STEP: '模型推理',
  TOOL_CALL: '调用工具',
  WAIT_SIGNAL: '等待反馈',
  DELEGATION: '委派任务',
  COMPACTION: '压缩上下文',
};

function TurnBadge({ status }: Pick<AdminTaskGraphNodeDto, 'status'>) {
  const tones = {
    COMPLETED: 'green',
    FAILED: 'red',
    CANCELLED: 'gray',
    QUEUED: 'gray',
    RUNNING: 'blue',
    WAITING: 'orange',
    PAUSED: 'orange',
    CANCELLING: 'orange',
  } as const;
  return <StatusBadge tone={tones[status]}>{AGENT_TURN_STATUS_LABELS[status]}</StatusBadge>;
}

function StepStatusBadge({ status }: Pick<AdminTaskGraphStepDto, 'status'>) {
  const meta = formatStepStatus(status);
  return <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>;
}

interface TimelineProps {
  readonly node: AdminTaskGraphNodeDto;
  readonly selected: AdminTaskGraphStepDto | null;
  readonly onSelect: (node: AdminTaskGraphNodeDto, step: AdminTaskGraphStepDto) => void;
  readonly busy: boolean;
}

/** 树形执行时间线：复用 Progress 展示相对耗时占比，支持递归展开多员工协同子任务 */
export function TaskTimeline({ node, selected, onSelect, busy }: TimelineProps) {
  const agentMeta = resolveAgentDisplay(node.agentCode, node.agentName);
  const maxStepMs = Math.max(
    node.totalDurationMs,
    ...node.steps.map((s) => s.durationMs ?? 0),
    1,
  );

  return (
    <Surface tone="plain" border="hairline" padding="sm">
      <div className="space-y-2.5 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Text size="body" weight="semibold">
              {agentMeta.displayName}
            </Text>
            {node.depth > 0 ? <StatusBadge tone="wathet">协同子任务</StatusBadge> : null}
          </div>
          <TurnBadge status={node.status} />
        </div>

        <div>
          <Text size="label" tone="muted" className="tabular-nums">
            总耗时 {formatDurationMs(node.totalDurationMs)} · 消耗 {node.consumedCredits} 积分
          </Text>
        </div>

        <div className="space-y-2">
          {node.steps.map((step) => {
            const isSelected = selected?.entryId === step.entryId;
            const pct = step.durationMs ? Math.min(100, Math.max(4, Math.round((step.durationMs / maxStepMs) * 100))) : 0;
            const labelText = step.toolName
              ? `#${step.stepSeq} · ${formatToolLabel(step.toolName)}`
              : `#${step.stepSeq} · ${stepLabels[step.entryKind]}`;
            return (
              <div key={step.entryId} className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      aria-pressed={isSelected}
                      variant={isSelected ? 'secondary' : 'ghost'}
                      size="sm"
                      disabled={busy}
                      onClick={() => onSelect(node, step)}
                    >
                      {labelText}
                    </Button>
                    <StepStatusBadge status={step.status} />
                  </div>
                  <Text size="label" tone="muted" className="tabular-nums">
                    {formatDurationMs(step.durationMs)} · 证据 {step.evidenceCount}
                  </Text>
                </div>
                {pct > 0 ? (
                  <Progress
                    value={pct}
                    tone={step.status === 'FAILED' || step.status === 'NEEDS_RECONCILE' ? 'danger' : 'brand'}
                    aria-label={`${labelText} 耗时占比 ${pct}%`}
                  />
                ) : null}
              </div>
            );
          })}
        </div>

        {node.children.map((child) => (
          <div key={child.turnId} className="pl-3">
            <TaskTimeline node={child} selected={selected} onSelect={onSelect} busy={busy} />
          </div>
        ))}
      </div>
    </Surface>
  );
}
