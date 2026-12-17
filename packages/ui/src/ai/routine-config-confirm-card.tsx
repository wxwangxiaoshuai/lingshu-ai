import {
  HITL_APPROVAL_STATUS_LABELS,
  ROUTINE_TYPE_LABELS,
  type HitlApprovalResolvedState,
  type RoutineConfigConfirmProps,
} from '@lingshu/shared';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { StatusBadge } from '../tag.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  type LiquidSurfaceState,
} from './liquid-action-button.js';

export interface RoutineConfigConfirmCardComponentProps extends RoutineConfigConfirmProps {
  readonly readonlyMode?: boolean;
  readonly surfaceState?: LiquidSurfaceState;
}

/** 对话流主动托管 L2 配置确认卡（UI-02：单卡单态单操作栏，确认后原地收敛 COPY-04 且刷新不复活） */
export function RoutineConfigConfirmCard({
  mode,
  approvalId,
  routineType,
  routineName,
  ruleSummaryZh,
  nextRunAtLabel,
  scopeLabel,
  recipientLabel,
  costAndSafetyHint,
  quietAdjustedHint,
  duplicateNotice,
  canDecide = true,
  cannotDecideReason,
  confirmedNextRunAtLabel,
  resolvedState,
  readonlyMode = false,
  surfaceState,
}: RoutineConfigConfirmCardComponentProps) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const effectiveResolved = resolvedState ?? localResolved;

  if (surfaceState === 'skeleton' || surfaceState === 'streaming') {
    return <LiquidSurfaceFrame state={surfaceState} title={`主动托管 · ${routineName}`} />;
  }

  if (effectiveResolved) {
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    const nextLabel = confirmedNextRunAtLabel ?? nextRunAtLabel;
    const summaryNode =
      isApproved && mode !== 'DELETE' ? (
        <span>
          已启用「{routineName}」
          {nextLabel ? (
            <>
              {' '}
              · 下次执行 <span className="font-mono">{nextLabel}</span>
            </>
          ) : null}
        </span>
      ) : isApproved && mode === 'DELETE' ? (
        <span>已删除主动托管「{routineName}」</span>
      ) : (
        <span>
          主动托管「{routineName}」· {HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已取消'}
        </span>
      );

    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={summaryNode}
      />
    );
  }

  const titlePrefix =
    mode === 'DELETE' ? '删除主动托管' : mode === 'UPDATE' ? '修改主动托管' : '启用主动托管';
  const confirmLabel =
    mode === 'DELETE' ? '确认删除' : mode === 'UPDATE' ? '确认并更新' : '确认并启用';
  const showButtons = canDecide && !readonlyMode;
  const idempotencyBase = `routine_confirm_${approvalId}`;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`${titlePrefix} · ${routineName}`}
      headerExtra={<StatusBadge tone="blue">L2 需确认</StatusBadge>}
      footerActions={
        showButtons ? (
          <>
            <LiquidActionButton
              label="取消"
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'REJECTED',
                idempotencyKey: `${idempotencyBase}_reject`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
            <LiquidActionButton
              label={confirmLabel}
              variant={mode === 'DELETE' ? 'danger' : 'primary'}
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'APPROVED',
                idempotencyKey: `${idempotencyBase}_approve`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'APPROVED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '操作失败，请稍后重试')}
            />
          </>
        ) : undefined
      }
    >
      <div className="space-y-3">
        <p className="text-label text-content-muted">{ROUTINE_TYPE_LABELS[routineType]}</p>

        <dl className="grid grid-cols-1 gap-y-2 text-body sm:grid-cols-[96px_1fr] sm:gap-x-3">
          <dt className="text-label text-content-muted">执行规则</dt>
          <dd className="text-content font-medium">{ruleSummaryZh}</dd>

          {nextRunAtLabel && mode !== 'DELETE' ? (
            <>
              <dt className="text-label text-content-muted">下次执行</dt>
              <dd className="font-mono text-content">{nextRunAtLabel}</dd>
            </>
          ) : null}

          {scopeLabel ? (
            <>
              <dt className="text-label text-content-muted">适用范围</dt>
              <dd className="text-content">{scopeLabel}</dd>
            </>
          ) : null}

          {recipientLabel && mode !== 'DELETE' ? (
            <>
              <dt className="text-label text-content-muted">接收方式</dt>
              <dd className="text-content">{recipientLabel}</dd>
            </>
          ) : null}

          <dt className="text-label text-content-muted">算力与安全</dt>
          <dd className="text-label text-content-muted">{costAndSafetyHint}</dd>
        </dl>

        {quietAdjustedHint ? <InlineCallout tone="warn">{quietAdjustedHint}</InlineCallout> : null}
        {duplicateNotice ? <InlineCallout tone="warn">{duplicateNotice}</InlineCallout> : null}
        {!canDecide && cannotDecideReason ? (
          <InlineCallout tone="info">{cannotDecideReason}</InlineCallout>
        ) : null}
        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
