import { type DelegationTaskGraphCardProps, type DelegationTaskGraphCardStep } from '@lingshu/shared';
import { Users } from 'lucide-react';
import { useId, useState } from 'react';
import { StatusBadge, type TagTone } from '../tag.js';
import { A2uiListItem, A2uiMetaBar } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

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
  /** Feature 909：本轮已有最终结果卡或全部完成时默认折叠为单行 */
  readonly defaultCollapsed?: boolean;
}

/** L5 多数字员工协同任务卡（严守五类动作契约与 U7/U8 门禁，depth=2 孙任务压平为单行轻附属摘要） */
function DelegationTaskGraphCardInner({
  turnId,
  mode,
  totalCount,
  completedCount,
  steps,
  readonlyMode = false,
  defaultCollapsed = false,
}: DelegationTaskGraphCardComponentProps) {
  const detailsId = useId();
  const allCompleted = totalCount > 0 && completedCount >= totalCount && steps.every((s) => s.status === 'COMPLETED');
  const [expanded, setExpanded] = useState(!defaultCollapsed && !allCompleted);

  const headerTitle =
    mode === 'ASYNC_DELEGATE'
      ? `后台专员处理中 · ${completedCount}/${totalCount}`
      : `多位专员协同处理 · ${completedCount}/${totalCount}`;

  if (!expanded && (allCompleted || defaultCollapsed)) {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone="success"
        convergedSummary={
          <span className="inline-flex items-center gap-2 tabular-nums">
            <Users className="h-4 w-4 text-brand" aria-hidden="true" />
            <span>{headerTitle}</span>
          </span>
        }
        convergedAction={
          <LiquidActionButton
            aria-expanded={false}
            label="展开明细"
            variant="link"
            action={{ kind: 'LOCAL_UI', op: 'toggle', payload: { turnId } }}
            onSuccess={() => setExpanded(true)}
          />
        }
      />
    );
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={headerTitle}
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
          variant="link"
          action={{ kind: 'LOCAL_UI', op: 'toggle', payload: { turnId } }}
          onSuccess={() => setExpanded((prev) => !prev)}
        />
      }
    >
      <div className="space-y-3">
        <A2uiMetaBar
          left={mode === 'ASYNC_DELEGATE' ? '后台处理中 · 关掉页面也会继续' : '多位专员同时处理中'}
          right={`已完成 ${completedCount} / ${totalCount}`}
        />

        {expanded ? (
          <ol id={detailsId} className="space-y-2">
            {steps.map((step) => {
              const meta = STEP_STATUS_META[step.status];
              return (
                <A2uiListItem
                  key={step.delegationId}
                  tone={step.status === 'FAILED' ? 'error' : step.status === 'RUNNING' || step.status === 'WAITING_APPROVAL' ? 'current' : undefined}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="text-body font-medium text-content">{step.agentName}</span>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </div>
                    <div className="flex items-center gap-2 text-label text-content-muted tabular-nums">
                      {typeof step.durationMs === 'number' ? (
                        <span>{(step.durationMs / 1000).toFixed(1)}s</span>
                      ) : null}
                      {typeof step.consumedCredits === 'number' && step.consumedCredits > 0 ? (
                        <span>{step.consumedCredits} 积分</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <p className="min-w-0 text-label text-content-muted">{step.goal}</p>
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
                    <p className="text-label text-content-muted">{step.nestedSummary}</p>
                  ) : null}

                  {step.failureReasonZh ? (
                    <p className="text-label text-danger">{step.failureReasonZh}</p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-1.5 pt-1 empty:hidden">
                    {!readonlyMode && step.canRetry ? (
                      <LiquidActionButton
                        label="重试此步"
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
                </A2uiListItem>
              );
            })}
          </ol>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function DelegationTaskGraphCard(props: Parameters<typeof DelegationTaskGraphCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="delegation_task_graph">
      <DelegationTaskGraphCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
