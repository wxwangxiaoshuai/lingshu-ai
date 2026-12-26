import type { PlanBoardCardProps, PlanBoardStep, PlanStepStatus } from '@lingshu/shared';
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
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { cn } from '../utils/cn.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export interface PlanBoardCardComponentProps extends PlanBoardCardProps {
  readonly readonlyMode?: boolean;
}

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

/** 合并相同状态步骤计数，生成紧凑可读摘要（FR-18） */
function buildProgressCountSummary(steps: readonly PlanBoardStep[]): string {
  const counts: Record<PlanStepStatus, number> = {
    completed: 0,
    in_progress: 0,
    waiting_approval: 0,
    failed: 0,
    skipped: 0,
    pending: 0,
  };
  for (const s of steps) {
    counts[s.status] += 1;
  }
  const parts: string[] = [];
  if (counts.completed > 0) parts.push(`已完成 ${counts.completed}`);
  if (counts.in_progress > 0) parts.push(`执行中 ${counts.in_progress}`);
  if (counts.waiting_approval > 0) parts.push(`待确认 ${counts.waiting_approval}`);
  if (counts.failed > 0) parts.push(`失败 ${counts.failed}`);
  if (counts.skipped > 0) parts.push(`已跳过 ${counts.skipped}`);
  if (counts.pending > 0) parts.push(`待执行 ${counts.pending}`);
  return parts.join(' · ');
}

/**
 * AI 总管家多步任务规划白板卡片（FR-18 升级）：
 * - 聚焦下一步（优先突出待确认/失败/进行中步骤），合并相同进度计数；
 * - 失败步骤按项独立展开/折叠，单步重试/跳过严格受 canOperate && !readonlyMode 门禁控制；
 * - 全部完成折叠时切 converged 且保留「展开步骤」与「完整计划」入口，不吞掉已交付步骤详情。
 */
export function PlanBoardCard({
  planId,
  goal,
  steps,
  collapsedByDefault = false,
  canOperate,
  readonlyReason,
  readonlyMode = false,
}: PlanBoardCardComponentProps) {
  const [collapsed, setCollapsed] = useState(collapsedByDefault);
  const [expandedFailedIds, setExpandedFailedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (collapsedByDefault) {
      setCollapsed(true);
    }
  }, [collapsedByDefault]);

  const totalCount = steps.length;
  const completedSteps = useMemo(() => steps.filter((s) => s.status === 'completed'), [steps]);
  const doneCount = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const allDone = totalCount > 0 && doneCount === totalCount;
  const hasFailed = steps.some((s) => s.status === 'failed');
  const progressSummary = useMemo(() => buildProgressCountSummary(steps), [steps]);
  const allowStepAction = canOperate !== false && !readonlyMode;

  const focusStep = useMemo(
    () =>
      steps.find((s) => s.status === 'waiting_approval') ??
      steps.find((s) => s.status === 'failed') ??
      steps.find((s) => s.status === 'in_progress') ??
      steps.find((s) => s.status === 'pending'),
    [steps],
  );

  const toggleFailedStep = (stepId: string) => {
    setExpandedFailedIds((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) {
        next.delete(stepId);
      } else {
        next.add(stepId);
      }
      return next;
    });
  };

  if (allDone && collapsed) {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="success"
        convergedSummary={`${goal} · ${progressSummary}`}
        convergedAction={
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCollapsed(false)}
              aria-expanded={false}
            >
              展开步骤
            </Button>
            <LiquidActionButton
              label="完整计划"
              variant="ghost"
              size="sm"
              action={{
                kind: 'INSPECT_NAV',
                target: { modalKind: 'plan_board_detail', refId: planId },
              }}
            />
          </div>
        }
      />
    );
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <LiquidActionButton
          label="查看完整计划"
          variant="ghost"
          size="sm"
          action={{
            kind: 'INSPECT_NAV',
            target: { modalKind: 'plan_board_detail', refId: planId },
          }}
        />
      }
    >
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
            <p className="text-label text-content-muted">{progressSummary}</p>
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

      {focusStep ? (
        <div className="rounded-md bg-surface-subtle px-3 py-2 text-label text-content-muted">
          <span className="font-medium text-content">
            {focusStep.status === 'waiting_approval'
              ? '下一步待确认：'
              : focusStep.status === 'failed'
                ? '需处理失败项：'
                : '当前聚焦：'}
          </span>
          <span>{focusStep.title}</span>
          {hasFailed && completedSteps.length > 0 ? (
            <span className="ml-2 text-content-subtle">
              （已保留 {completedSteps.length} 项已交付结果，可按项处理失败步骤）
            </span>
          ) : null}
        </div>
      ) : null}

      {!collapsed ? (
        <ol className="mt-2 space-y-2.5 pl-2" aria-label="任务规划步骤列表">
          {steps.map((step, index) => {
            const meta = STEP_STATUS_META[step.status];
            const isLast = index === steps.length - 1;
            const isFailedExpanded = expandedFailedIds.has(step.stepId);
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
                      <span className="text-label text-content-muted">{step.ownerLabel}</span>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>
                  </div>
                  {step.summary ? (
                    <p className="mt-1 text-label text-content-muted break-words">{step.summary}</p>
                  ) : null}
                  {step.deliveredSummary ? (
                    <p className="mt-1 text-label text-content break-words">
                      已交付：{step.deliveredSummary}
                    </p>
                  ) : null}
                  {step.status === 'failed' ? (
                    <div className="mt-2 space-y-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-expanded={isFailedExpanded}
                        onClick={() => toggleFailedStep(step.stepId)}
                        className="h-auto px-1.5 py-0.5 text-label text-danger"
                      >
                        {isFailedExpanded ? '收起失败详情' : '查看失败详情与处理'}
                      </Button>
                      {isFailedExpanded ? (
                        <div className="space-y-2 rounded-md bg-surface-subtle p-2.5">
                          {step.errorMessage ? (
                            <p className="text-label text-danger break-words">{step.errorMessage}</p>
                          ) : (
                            <p className="text-label text-content-muted">该步骤未能完成，未产生额外自动重试。</p>
                          )}
                          {allowStepAction ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <LiquidActionButton
                                label="重试此步"
                                variant="secondary"
                                size="sm"
                                action={{
                                  kind: 'AGENT_CONTINUE',
                                  actionName: 'plan.retry_step',
                                  readableIntent: `请重试失败步骤「${step.title}」，保留已完成步骤结果`,
                                  formValues: { planId, stepId: step.stepId },
                                }}
                              />
                              <LiquidActionButton
                                label="跳过继续"
                                variant="ghost"
                                size="sm"
                                action={{
                                  kind: 'AGENT_CONTINUE',
                                  actionName: 'plan.skip_step',
                                  readableIntent: `请跳过失败步骤「${step.title}」并继续后续步骤`,
                                  formValues: { planId, stepId: step.stepId },
                                }}
                              />
                            </div>
                          ) : (
                            <p className="text-label text-content-muted">
                              {readonlyReason ?? '当前仅支持查看，无权触发步骤重试或跳过'}
                            </p>
                          )}
                        </div>
                      ) : null}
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
