import {
  HITL_APPROVAL_STATUS_LABELS,
  ROUTINE_TYPE_LABELS,
  type HitlApprovalResolvedState,
  type RoutineConfigConfirmProps,
} from '@lingshu/shared';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { StatusBadge } from '../tag.js';
import { A2uiFacts } from './a2ui-card-chrome.js';
import {
  LiquidActionButton,
  LiquidSurfaceFrame,
  type LiquidSurfaceState,
} from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface RoutineConfigConfirmCardComponentProps extends RoutineConfigConfirmProps {
  readonly readonlyMode?: boolean;
  readonly surfaceState?: LiquidSurfaceState;
}

/** 对话流主动托管 L2 配置确认卡（UI-02：单卡单态单操作栏，确认后原地收敛 COPY-04 且刷新不复活） */
function RoutineConfigConfirmCardInner({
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
      headerExtra={<StatusBadge tone="blue">待确认</StatusBadge>}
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
        {mode !== 'DELETE' ? (
          <p className="text-body font-medium text-content">
            开启后，管家将按「{ruleSummaryZh}」自动执行，并把结果准时送到顶栏「管家播报」。
          </p>
        ) : null}
        <A2uiFacts
          rows={[
            ['托管类型', ROUTINE_TYPE_LABELS[routineType]],
            ['执行规则', ruleSummaryZh],
            ...(nextRunAtLabel && mode !== 'DELETE' ? ([['下次执行', nextRunAtLabel]] as const) : []),
            ...(scopeLabel ? ([['适用范围', scopeLabel]] as const) : []),
            ...(recipientLabel && mode !== 'DELETE' ? ([['接收方式', recipientLabel]] as const) : []),
            ['积分与安全', costAndSafetyHint.replace(/能量点/g, '积分')],
          ]}
        />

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


export function RoutineConfigConfirmCard(props: Parameters<typeof RoutineConfigConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="routine_config_confirm">
      <RoutineConfigConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
