import type {
  LiquidActionSpec,
  ManualReconcileCardProps as SharedManualReconcileCardProps,
  ReconcileDecision,
} from '@lingshu/shared';
import { ChevronDown, ChevronUp, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { AlertDialog } from '../alert-dialog.js';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { TextInput } from '../form-field.js';
import { StatusBadge } from '../tag.js';
import { Textarea } from '../textarea.js';
import { A2uiLetter } from './a2ui-card-chrome.js';
import { LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export interface ManualReconcileCardProps extends SharedManualReconcileCardProps {
  /** 由 BusinessCardHost 注入的 ctx.dispatch，确保经过 spec.allowedActionKinds 护栏（严禁卡内直调 fetch） */
  readonly onDispatch: (action: LiquidActionSpec) => Promise<unknown>;
  readonly readonlyMode?: boolean;
}

const CONVERGED_DECISION_LABELS: Readonly<Record<ReconcileDecision | 'EXPIRED', string>> = {
  CONFIRMED_DONE: '已确认生效',
  RETRY: '已安排重试',
  ABORT: '已放弃任务',
  EXPIRED: '已超时自动放弃',
};

function formatShortDeadline(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mi}`;
}

/**
 * L4 异常核实卡片（归属 lingshu.business，走 DIRECT_API: turn.reconcile_decide）：
 * - 零侧栏打断，仅「放弃任务」触发居中 AlertDialog 二次确认；
 * - 另两项单步提交并原地收敛；canDecide=false 或只读态时锁定操作并按原因展示提示。
 */
function ManualReconcileCardInner(props: ManualReconcileCardProps) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [externalRef, setExternalRef] = useState('');
  const [note, setNote] = useState('');
  const [abortDialogOpen, setAbortDialogOpen] = useState(false);
  const [submitting, setSubmitting] = useState<ReconcileDecision | null>(null);
  const [localResolved, setLocalResolved] = useState<SharedManualReconcileCardProps['resolvedState']>(undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveResolved = props.resolvedState ?? localResolved;
  if (effectiveResolved) {
    const decisionText = CONVERGED_DECISION_LABELS[effectiveResolved.decision] ?? '已处理';
    const timeText = formatShortTime(effectiveResolved.decidedAt);
    const isNeutral = effectiveResolved.decision === 'ABORT' || effectiveResolved.decision === 'EXPIRED';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isNeutral ? 'neutral' : 'success'}
        convergedSummary={
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>{props.toolDisplayName}</span>
            <span>·</span>
            <span>{decisionText}</span>
            {effectiveResolved.decidedByName ? (
              <>
                <span>·</span>
                <span>{effectiveResolved.decidedByName}</span>
              </>
            ) : null}
            {timeText ? (
              <>
                <span>·</span>
                <span className="font-mono tabular-nums">{timeText}</span>
              </>
            ) : null}
          </span>
        }
      />
    );
  }

  // P0-2 / P1-3：以单卡 props.canDecide（后端按 turn.triggeredBy 与当前用户精确计算）及只读态为准
  const lockedByPermission = props.canDecide === false || props.readonlyMode === true;
  const lockReasonText = props.readonlyMode
    ? '当前会话只读'
    : props.personalOnly
      ? '仅发起人本人可核实'
      : '仅发起人或同门店店长/老板可核实';
  const heldPoints = props.heldCreditPoints ?? 0;

  async function submitDecision(decision: ReconcileDecision) {
    if (submitting !== null || lockedByPermission) return;
    setSubmitting(decision);
    setErrorMsg(null);
    try {
      await props.onDispatch({
        kind: 'DIRECT_API',
        handlerKey: 'turn.reconcile_decide',
        idempotencyKey: `reconcile_${props.entryId}_${decision}`,
        payload: {
          turnId: props.turnId,
          entryId: props.entryId,
          decision,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(externalRef.trim() ? { externalRef: externalRef.trim() } : {}),
        },
      });
      setLocalResolved({
        decision,
        decidedAt: new Date().toISOString(),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '提交核实结果失败，请稍后重试');
    } finally {
      setSubmitting(null);
      setAbortDialogOpen(false);
    }
  }

  return (
    <>
      <LiquidSurfaceFrame
        state="interactive"
        title={props.toolDisplayName}
        headerExtra={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone="orange">需人工核实</StatusBadge>
            {heldPoints > 0 ? <StatusBadge tone="gray">冻结 {heldPoints} 积分</StatusBadge> : null}
            <StatusBadge tone="gray">截止 {formatShortDeadline(props.deadlineAt)}</StatusBadge>
          </div>
        }
        footerActions={
          lockedByPermission ? (
            <span className="text-label text-content-muted">{lockReasonText}</span>
          ) : (
            <>
              <Button
                type="button"
                variant="danger"
                size="sm"
                disabled={submitting !== null}
                onClick={() => setAbortDialogOpen(true)}
              >
                放弃任务
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={submitting === 'RETRY'}
                disabled={submitting !== null}
                onClick={() => void submitDecision('RETRY')}
              >
                未生效，重试
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                loading={submitting === 'CONFIRMED_DONE'}
                disabled={submitting !== null}
                onClick={() => void submitDecision('CONFIRMED_DONE')}
              >
                确认已生效
              </Button>
            </>
          )
        }
      >
        <A2uiLetter>
          <span className="inline-flex items-start gap-2.5">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
            <span>{props.summary}</span>
          </span>
        </A2uiLetter>

        {heldPoints > 0 ? (
          <p className="text-label text-content-muted">
            冻结 <strong className="font-mono font-semibold text-content tabular-nums">{heldPoints}</strong> 点
          </p>
        ) : null}

        {!lockedByPermission ? (
          <div className="space-y-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={noteOpen}
              onClick={() => setNoteOpen((prev) => !prev)}
            >
              {noteOpen ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>补充说明或外部单号（可选）</span>
            </Button>

            {noteOpen ? (
              <div className="space-y-2 rounded-lg border border-hairline bg-surface-subtle/40 p-3">
                <TextInput
                  name="reconcileExternalRef"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="外部单号"
                  placeholder="外部平台单号或链接（可选）…"
                  value={externalRef}
                  onChange={(e) => setExternalRef(e.target.value)}
                  maxLength={120}
                  disabled={submitting !== null}
                />
                <Textarea
                  name="reconcileNote"
                  autoComplete="off"
                  aria-label="核实补充说明"
                  placeholder="补充核实情况说明（可选）…"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  maxLength={500}
                  disabled={submitting !== null}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {errorMsg ? <InlineCallout tone="error">{errorMsg}</InlineCallout> : null}
      </LiquidSurfaceFrame>

      <AlertDialog
        open={abortDialogOpen}
        onOpenChange={setAbortDialogOpen}
        title="确认放弃本次任务？"
        description={`放弃后将终止当前执行步骤，并退还已冻结的 ${heldPoints} 点积分（若无冻结则不涉及退还）。该操作不可撤销。`}
        cancelLabel="取消"
        confirmLabel="确认放弃任务"
        tone="danger"
        loading={submitting === 'ABORT'}
        onConfirm={() => void submitDecision('ABORT')}
      />
    </>
  );
}


export function ManualReconcileCard(props: Parameters<typeof ManualReconcileCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="manual_reconcile">
      <ManualReconcileCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
