import type { PlanBoardCardProps, PlanStepStatus } from '@lingshu/shared';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Loader2,
  SkipForward,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { cn } from '../utils/cn.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

const STEP_STATUS_META: Readonly<
  Record<PlanStepStatus, { readonly label: string; readonly tone: 'gray' | 'blue' | 'orange' | 'green' | 'red' }>
> = {
  pending: { label: '待执行', tone: 'gray' },
  in_progress: { label: '执行中', tone: 'blue' },
  waiting_approval: { label: '待确认', tone: 'orange' },
  completed: { label: '已完成', tone: 'green' },
  failed: { label: '失败', tone: 'red' },
  skipped: { label: '已跳过', tone: 'gray' },
};

function StepStatusIcon({ status }: { readonly status: PlanStepStatus }) {
  if (status === 'completed') return <CheckCircle2 className="h-4 w-4 text-success shrink-0" aria-hidden="true" />;
  if (status === 'in_progress') return <Loader2 className="h-4 w-4 text-brand animate-spin motion-reduce:animate-none shrink-0" aria-hidden="true" />;
  if (status === 'waiting_approval') return <Clock className="h-4 w-4 text-warning shrink-0" aria-hidden="true" />;
  if (status === 'failed') return <AlertCircle className="h-4 w-4 text-danger shrink-0" aria-hidden="true" />;
  if (status === 'skipped') return <SkipForward className="h-4 w-4 text-content-muted shrink-0" aria-hidden="true" />;
  return <Circle className="h-4 w-4 text-content-muted shrink-0" aria-hidden="true" />;
}

/** AI 总管家多步任务规划白板卡片（UI-01：竖向步骤轨 + 完成后自动折叠 + 失败原位重试/跳过） */
export function PlanBoardCard({
  planId,
  goal,
  steps,
  collapsedByDefault = false,
}: PlanBoardCardProps) {
  const [collapsed, setCollapsed] = useState(collapsedByDefault);

  useEffect(() => {
    if (collapsedByDefault) {
      setCollapsed(true);
    }
  }, [collapsedByDefault]);

  const totalCount = steps.length;
  const doneCount = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const allDone = totalCount > 0 && doneCount === totalCount;
  const hasFailed = steps.some((s) => s.status === 'failed');

  return (
    <LiquidSurfaceFrame state={allDone ? 'converged' : 'interactive'}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setCollapsed((prev) => !prev)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? '展开任务规划步骤' : '折叠任务规划步骤'}
            className="px-1.5"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </Button>
          <div className="min-w-0">
            <p className="text-body font-semibold text-content truncate">{goal}</p>
            <p className="text-caption text-content-muted">
              多步任务规划 · {allDone ? '全部步骤已完成' : hasFailed ? '存在失败步骤需处理' : '执行中'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-label font-medium tabular-nums text-content-muted">
            {doneCount}/{totalCount}
          </span>
          <StatusBadge tone={allDone ? 'green' : hasFailed ? 'red' : 'blue'}>
            {allDone ? '已完成' : hasFailed ? '需处理' : '进行中'}
          </StatusBadge>
        </div>
      </div>

      {!collapsed ? (
        <ol className="mt-3 space-y-2.5 pl-2" aria-label="任务规划步骤列表">
          {steps.map((step, index) => {
            const meta = STEP_STATUS_META[step.status];
            const isLast = index === steps.length - 1;
            return (
              <li key={step.stepId} className="relative flex gap-3">
                {!isLast ? (
                  <span
                    className="absolute left-2 top-5 bottom-0 w-px bg-hairline"
                    aria-hidden="true"
                  />
                ) : null}
                <div className="pt-0.5 relative z-10 bg-surface">
                  <StepStatusIcon status={step.status} />
                </div>
                <div className={cn('min-w-0 flex-1 pb-2', !isLast && 'border-b border-hairline/60')}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-label font-medium text-content">{step.title}</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-caption text-content-muted">{step.ownerLabel}</span>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>
                  </div>
                  {step.summary ? (
                    <p className="mt-1 text-caption text-content-muted break-words">{step.summary}</p>
                  ) : null}
                  {step.status === 'failed' ? (
                    <div className="mt-2 space-y-2">
                      {step.errorMessage ? (
                        <p className="text-caption text-danger break-words">{step.errorMessage}</p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2">
                        <LiquidActionButton
                          label="重试此步"
                          variant="secondary"
                          size="sm"
                          action={{
                            kind: 'AGENT_CONTINUE',
                            actionName: 'plan.retry_step',
                            readableIntent: `请重试任务计划（${planId}）中的失败步骤「${step.title}」（stepId=${step.stepId}）`,
                          }}
                        />
                        <LiquidActionButton
                          label="跳过继续"
                          variant="ghost"
                          size="sm"
                          action={{
                            kind: 'AGENT_CONTINUE',
                            actionName: 'plan.skip_step',
                            readableIntent: `请跳过任务计划（${planId}）中的步骤「${step.title}」（stepId=${step.stepId}）并继续后续步骤`,
                          }}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}
    </LiquidSurfaceFrame>
  );
}
