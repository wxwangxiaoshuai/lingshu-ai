import { AGENT_TURN_STATUS_LABELS, type AdminTaskGraphNodeDto, type AdminTaskGraphStepDto } from '@lingshu/shared';
import { Button, StatusBadge, Surface, Text } from '@lingshu/ui';

export const stepLabels: Record<AdminTaskGraphStepDto['entryKind'], string> = {
  LLM_STEP: '模型推理', TOOL_CALL: '调用工具', WAIT_SIGNAL: '等待反馈',
  DELEGATION: '委派任务', COMPACTION: '压缩上下文',
};

function TurnBadge({ status }: Pick<AdminTaskGraphNodeDto, 'status'>) {
  const tones = {
    COMPLETED: 'green', FAILED: 'red', CANCELLED: 'gray', QUEUED: 'gray',
    RUNNING: 'blue', WAITING: 'orange', PAUSED: 'orange', CANCELLING: 'orange',
  } as const;
  return <StatusBadge tone={tones[status]}>{AGENT_TURN_STATUS_LABELS[status]}</StatusBadge>;
}

type Node = AdminTaskGraphNodeDto;
type Step = AdminTaskGraphStepDto;

interface TimelineProps {
  readonly node: Node;
  readonly selected: Step | null;
  readonly onSelect: (node: Node, step: Step) => void;
  readonly busy: boolean;
}

/** 每层复用同一时间线，避免子员工只能查看第一步。 */
export function TaskTimeline({ node, selected, onSelect, busy }: TimelineProps) {
  return (
    <Surface tone="plain" border="hairline" padding="sm">
      <div className="space-y-2 [overflow-wrap:anywhere]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body" weight="semibold">{node.agentName}</Text>
          <TurnBadge status={node.status} />
        </div>
        <Text size="label" tone="muted" className="tabular-nums">
          {(node.totalDurationMs / 1000).toLocaleString('zh-CN')} 秒 · {node.consumedCredits} 积分
        </Text>
        {node.steps.map((step) => (
          <div key={step.entryId} className="flex flex-wrap items-center justify-between gap-2">
            <Button
              aria-pressed={selected?.entryId === step.entryId}
              variant={selected?.entryId === step.entryId ? 'secondary' : 'ghost'}
              size="sm"
              disabled={busy}
              onClick={() => onSelect(node, step)}
            >
              步骤 #{step.stepSeq} · {stepLabels[step.entryKind]}
            </Button>
            <Text size="label" tone="muted" className="tabular-nums">
              {step.durationMs == null ? '—' : step.durationMs.toLocaleString('zh-CN') + ' 毫秒'} · 证据 {step.evidenceCount}
            </Text>
          </div>
        ))}
        {node.children.map((child) => (
          <div key={child.turnId} className="pl-2">
            <TaskTimeline node={child} selected={selected} onSelect={onSelect} busy={busy} />
          </div>
        ))}
      </div>
    </Surface>
  );
}
