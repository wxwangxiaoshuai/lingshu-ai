import { type DelegationTaskGraphCardProps, type DelegationTaskGraphCardStep } from '@lingshu/shared';
import { Users } from 'lucide-react';
import { useId, useState } from 'react';
import { StatusBadge, type TagTone } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

const STEP_STATUS_META: Readonly<Record<DelegationTaskGraphCardStep['status'], { readonly label: string; readonly tone: TagTone }>> = {
  QUEUED: { label: '排队中', tone: 'gray' },
  RUNNING: { label: '执行中', tone: 'blue' },
  WAITING_APPROVAL: { label: '待确认', tone: 'orange' },
  COMPLETED: { label: '已完成', tone: 'green' },
  FAILED: { label: '执行失败', tone: 'red' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};

export interface DelegationTaskGraphCardComponentProps extends DelegationTaskGraphCardProps {
  readonly readonlyMode?: boolean;
}

/** L5 多数字员工协同任务卡（严守五类动作契约与 U7/U8 门禁，depth=2 孙任务压平为单行轻附属摘要） */
export function DelegationTaskGraphCard({
  turnId,
  mode,
  totalCount,
  completedCount,
  steps,
  readonlyMode = false,
}: DelegationTaskGraphCardComponentProps) {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(true);

  const headerTitle =
    mode === 'ASYNC_DELEGATE'
      ? `后台协同任务 · ${completedCount}/${totalCount}`
      : `多员工协同任务 · ${completedCount}/${totalCount}`;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      convergedSummary={
        <span className="inline-flex items-center gap-2 tabular-nums">
          <Users className="h-4 w-4 text-brand" aria-hidden="true" />
          <span>{headerTitle}</span>
        </span>
      }
      footerActions={
        <LiquidActionButton
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          label={expanded ? '收起明细' : '展开明细'}
          variant="ghost"
          action={{ kind: 'LOCAL_UI', op: 'toggle', payload: { turnId } }}
          onSuccess={() => setExpanded((prev) => !prev)}
        />
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-brand" aria-hidden="true" />
            <span role="status" className="text-body font-semibold text-content tabular-nums">{headerTitle}</span>
          </div>
          <span className="shrink-0 text-caption text-content-muted">
            {mode === 'ASYNC_DELEGATE' ? '完成后通知' : '完成后汇总'}
          </span>
        </div>

        {expanded ? (
          <ol id={detailsId} className="ml-2">
            {steps.map((step) => {
              const meta = STEP_STATUS_META[step.status];
              return (
                <li
                  key={step.delegationId}
                  className="relative space-y-1.5 pb-4 pl-5 last:pb-0 [overflow-wrap:anywhere] before:absolute before:left-0 before:top-2.5 before:h-full before:w-px before:bg-hairline last:before:hidden"
                >
                  <span aria-hidden="true" className="absolute left-0 top-1.5 h-2 w-2 -translate-x-1/2 rounded-full bg-brand ring-2 ring-surface" />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-body font-medium text-content">{step.agentName}</span>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>
                    <div className="flex items-center gap-2 text-caption text-content-muted tabular-nums">
                      {typeof step.durationMs === 'number' ? (
                        <span>{(step.durationMs / 1000).toFixed(1)}s</span>
                      ) : null}
                      {typeof step.consumedCredits === 'number' && step.consumedCredits > 0 ? (
                        <span>{step.consumedCredits} 积分</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <p className="min-w-0 text-label text-content-secondary">{step.goal}</p>
                    {step.resultSummary ? (
                      <LiquidActionButton
                        label="查看结果"
                        variant="link"
                        className="text-label font-medium"
                        action={{
                          kind: 'INSPECT_NAV',
                          target: { modalKind: 'subagent_result', refId: step.delegationId },
                        }}
                      />
                    ) : null}
                  </div>

                  {step.nestedSummary ? (
                    <p className="text-caption text-content-muted">{step.nestedSummary}</p>
                  ) : null}

                  {step.failureReasonZh ? (
                    <p className="text-caption text-danger">{step.failureReasonZh}</p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5 pt-1 empty:hidden">
                    {!readonlyMode && step.canRetry ? (
                      <LiquidActionButton
                        label="重试"
                        variant="primary"
                        action={{
                          kind: 'DIRECT_API',
                          handlerKey: 'delegation.retry',
                          payload: { delegationId: step.delegationId },
                          idempotencyKey: `dlg_retry_${step.delegationId}`,
                        }}
                      />
                    ) : null}

                    {!readonlyMode && step.canCancel ? (
                      <LiquidActionButton
                        label="取消"
                        variant="ghost"
                        action={{
                          kind: 'DIRECT_API',
                          handlerKey: 'delegation.cancel',
                          payload: { delegationId: step.delegationId },
                          idempotencyKey: `dlg_cancel_${step.delegationId}`,
                        }}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
