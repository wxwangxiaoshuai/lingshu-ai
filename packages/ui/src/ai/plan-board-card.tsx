import type { PlanBoardCardProps, PlanBoardStep, PlanStepStatus } from '@lingshu/shared';
import { ChevronDown, CircleDot, ListChecks } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { A2uiListItem } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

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
function PlanBoardCardInner({
  planId,
  goal,
  status,
  steps,
  collapsedByDefault,
  cancelReason,
  canOperate,
  readonlyReason,
  readonlyMode = false,
}: PlanBoardCardComponentProps) {
  const isCancelled = status === 'CANCELLED';
  // 显式展开优先，流式计划到达完成态时只自动收起一次。
  const shouldCollapse = isCancelled || (collapsedByDefault ?? (status === 'COMPLETED' ||
    steps.every(step => step.status !== 'failed' && step.status !== 'waiting_approval')));
  const [collapsed, setCollapsed] = useState(shouldCollapse);
  const [expandedFailedIds, setExpandedFailedIds] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    setCollapsed(shouldCollapse);
  }, [shouldCollapse, status]);

  const totalCount = steps.length;
  const completedSteps = useMemo(() => steps.filter((s) => s.status === 'completed'), [steps]);
  const doneCount = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const allDone = !isCancelled && totalCount > 0 && doneCount === totalCount;
  const isFinished = isCancelled || allDone;
  const hasFailed = !isCancelled && steps.some((s) => s.status === 'failed');
  const progressSummary = useMemo(() => buildProgressCountSummary(steps), [steps]);
  const allowStepAction = !isFinished && canOperate !== false && !readonlyMode;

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

  if ((allDone || isCancelled) && collapsed) {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isCancelled ? 'neutral' : 'success'}
        convergedSummary={
          isCancelled
            ? `${goal} · 已结束 · 已完成 ${completedSteps.length}/${totalCount}`
            : `${goal} · ${progressSummary}`
        }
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
      className="workbench-plan"
      footerActions={
        <>
          <Button type="button" variant="link" size="sm" className="mr-auto"
            onClick={() => setCollapsed((prev) => !prev)} aria-expanded={!collapsed}
            aria-label={collapsed ? '展开任务规划步骤' : '折叠任务规划步骤'}>
            {collapsed ? '展开步骤' : '收起步骤'}
            <ChevronDown className={collapsed ? '' : 'rotate-180'} size={14} aria-hidden="true" />
          </Button>
          {allowStepAction ? (
            <LiquidActionButton
              label="结束计划"
              variant="danger-outline"
              size="sm"
              action={{
                kind: 'INSPECT_NAV',
                target: { modalKind: 'plan_board_cancel', refId: planId },
              }}
            />
          ) : null}
          <LiquidActionButton
            label="查看完整计划"
            variant="secondary"
            size="sm"
            action={{
              kind: 'INSPECT_NAV',
              target: { modalKind: 'plan_board_detail', refId: planId },
            }}
          />
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <ListChecks className="shrink-0 text-brand-action" size={20} aria-hidden="true" />
        <h3 className="a2ui-exhibit-heading">{goal}</h3>
        <span className="text-label tabular-nums text-content-muted">已完成 <span>{doneCount}/{totalCount}</span> 步</span>
      </div>
      <div className="plan-segments" aria-hidden="true">
        {steps.map(step => <span key={step.stepId} data-status={step.status} />)}
      </div>
      <div className="flex items-center gap-1.5 text-label text-brand-action">
        <CircleDot size={15} aria-hidden="true" className="shrink-0" />
        <span>{isCancelled ? cancelReason || '计划已结束' : focusStep
          ? `${STEP_STATUS_META[focusStep.status].label} · ${focusStep.title}` : progressSummary}</span>
      </div>
      {hasFailed && completedSteps.length > 0 ? (
        <p className="text-label text-content-muted">
          已保留 {completedSteps.length} 项已交付结果，可按项处理失败步骤
        </p>
      ) : null}

      {!collapsed ? (
        <ol className="space-y-2" aria-label="任务规划步骤列表">
          {steps.map((step, index) => {
            const meta = STEP_STATUS_META[step.status];
            const isFailedExpanded = expandedFailedIds.has(step.stepId);
            return (
              <A2uiListItem
                key={step.stepId}
                tone={step.status === 'failed' ? 'error' : step.status === 'in_progress' || step.status === 'waiting_approval' ? 'current' : undefined}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-label font-medium text-content">
                      {index + 1}. {step.title}
                    </span>
                    <p className="mt-0.5 text-label text-content-muted">负责：{step.ownerLabel}</p>
                  </div>
                  <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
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
              </A2uiListItem>
            );
          })}
        </ol>
      ) : null}
    </LiquidSurfaceFrame>
  );
}


export function PlanBoardCard(props: Parameters<typeof PlanBoardCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="plan_board">
      <PlanBoardCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
