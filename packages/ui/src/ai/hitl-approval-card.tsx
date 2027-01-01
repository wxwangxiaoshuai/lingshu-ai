import {
  HITL_APPROVAL_STATUS_LABELS,
  HITL_LEVEL_LABELS,
  HITL_MATCH_SOURCE_LABELS,
  type HitlApprovalResolvedState,
  type HitlEditDiff,
  type HitlEditableField,
  type HitlLevel,
  type HitlOverrideMatchSource,
  type HitlProgressiveTrustSignal,
} from '@lingshu/shared';
import { AlertTriangle, WifiOff } from 'lucide-react';
import { useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { TextInput } from '../form-field.js';
import { StatusBadge } from '../tag.js';
import { Textarea } from '../textarea.js';
import { cn } from '../utils/cn.js';
import { A2uiLetter, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidSurfaceFrame, useLiquidActionDispatch } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

/** 结构化字段级 Diff：工作台用分块对照，审批详情用删除线 / 新值两行 */
export function HitlDiffView({
  diff,
  className,
  plain = false,
}: {
  readonly diff?: HitlEditDiff | null;
  readonly className?: string;
  readonly plain?: boolean;
}) {
  if (!diff || diff.changes.length === 0) {
    if (plain) return null;
    return <p className="text-label text-content-muted">本次审批按原方案执行，无字段修改记录。</p>;
  }
  if (plain) {
    return (
      <div className={cn('ops-diff', className)}>
        {diff.changes.map((item, idx) => (
          <div key={`${item.field}_${idx}`}>
            {diff.changes.length > 1 ? <div className="ops-meta">{item.field}</div> : null}
            <div className="ops-diff-before">{String(item.before ?? '（空）')}</div>
            <div className="ops-diff-after">{String(item.after ?? '（空）')}</div>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={cn('space-y-2.5', className)}>
      {diff.changes.map((item, idx) => (
        <div key={`${item.field}_${idx}`} className="rounded-md border border-hairline bg-surface-subtle/50 p-3 space-y-1.5">
          <div className="text-label font-semibold text-content">{item.field}</div>
          <div className="rounded-sm bg-danger-subtle/50 px-2.5 py-1.5 text-label text-danger line-through break-words">
            {String(item.before ?? '（空）')}
          </div>
          <div className="rounded-sm bg-success-subtle/50 px-2.5 py-1.5 text-label text-content break-words">
            {String(item.after ?? '（空）')}
          </div>
        </div>
      ))}
    </div>
  );
}

/** HitlApprovalCard 互斥状态机：严格保证单卡单态单操作栏（BR-11） */
export type HitlCardViewMode = 'preview' | 'editing' | 'rejecting' | 'converged';

export interface HitlApprovalCardProps {
  readonly approvalId: string;
  readonly level: HitlLevel;
  readonly title: string;
  readonly summary: string;
  readonly estimatedCreditPoints?: number | null;
  readonly editableFields?: readonly HitlEditableField[];
  readonly progressiveTrust?: HitlProgressiveTrustSignal;
  readonly allowAutoApproveOverride?: boolean;
  readonly desktopOffline?: boolean;
  readonly resolvedState?: HitlApprovalResolvedState | null;
  readonly hitlMatchSource?: HitlOverrideMatchSource;
  readonly hitlMatchedKey?: string | null;
  readonly canDecide?: boolean;
  readonly cannotDecideReason?: string;
  readonly readonlyMode?: boolean;
  readonly className?: string;
  /** 审批抽屉内去掉卡片外框，操作文案对齐原型单行 */
  readonly plain?: boolean;
  readonly actionCopy?: Partial<HitlActionCopy>;
}

export interface HitlActionCopy {
  readonly edit: string;
  readonly reject: string;
  readonly approve: string;
  readonly cancelEdit: string;
  readonly save: string;
  readonly cancelReject: string;
  readonly confirmReject: string;
}

const DEFAULT_HITL_COPY: HitlActionCopy = {
  edit: '行内微调',
  reject: '驳回',
  approve: '确认执行',
  cancelEdit: '取消编辑',
  save: '保存并批准执行',
  cancelReject: '返回',
  confirmReject: '确认驳回',
};

function budgetLabel(level: HitlLevel, points?: number | null): string {
  const rank = level === 'L1_AUTO' ? '自动执行' : level === 'L3_STRONG_APPROVAL' ? '重要操作 · 请核对' : '待确认';
  if (typeof points === 'number') {
    return points > 0 ? `${rank} · 预计消耗 ${points} 积分` : `${rank} · 本次免费`;
  }
  return rank;
}

function makeDecisionKey(approvalId: string, decision: string): string {
  const rand = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return `hitl_${approvalId}_${decision}_${rand}`;
}

/** 分级 HITL 原位确认卡（支持预览 / 原位变形微调 / 原位变形驳回 / 原地收敛四态互斥） */
function HitlApprovalCardInner({
  approvalId,
  level,
  title,
  summary,
  estimatedCreditPoints,
  editableFields = [],
  progressiveTrust,
  allowAutoApproveOverride = false,
  desktopOffline = false,
  resolvedState,
  hitlMatchSource,
  hitlMatchedKey,
  canDecide = true,
  cannotDecideReason,
  readonlyMode = false,
  className,
  plain = false,
  actionCopy,
}: HitlApprovalCardProps) {
  const copy = { ...DEFAULT_HITL_COPY, ...actionCopy };
  const { dispatch } = useLiquidActionDispatch();
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [preferenceCreatedId, setPreferenceCreatedId] = useState<string | null>(null);
  const effectiveResolved = resolvedState ?? localResolved;

  const [mode, setMode] = useState<HitlCardViewMode>(effectiveResolved ? 'converged' : 'preview');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(editableFields.map((f) => [f.key, f.value])),
  );
  const [rememberPreference, setRememberPreference] = useState(false);
  const [preferenceSummary, setPreferenceSummary] = useState('');
  const [autoApproveFuture, setAutoApproveFuture] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [conflictSyncing, setConflictSyncing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [complianceHits, setComplianceHits] = useState<readonly string[]>([]);

  const viewMode: HitlCardViewMode = effectiveResolved ? 'converged' : mode;
  const isActionDisabled = readonlyMode || !canDecide || desktopOffline || submitting || conflictSyncing;
  const isL2 = level === 'L2_INLINE_CONFIRM';
  const actionSize = plain ? 'md' : 'sm';
  const cancelVariant = 'secondary';

  async function submitDecision(decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED') {
    setSubmitting(true);
    setErrorMessage(null);
    setComplianceHits([]);
    try {
      const result = (await dispatch({
        kind: 'HITL_DECISION',
        approvalId,
        decision,
        ...(decision === 'APPROVED_WITH_EDITS'
          ? {
              editedArgs: fieldValues,
              rememberPreference,
              ...(preferenceSummary.trim() ? { preferenceSummary: preferenceSummary.trim() } : {}),
            }
          : {}),
        ...(decision === 'REJECTED' && rejectReason.trim() ? { reason: rejectReason.trim() } : {}),
        ...(isL2 && allowAutoApproveOverride && autoApproveFuture ? { autoApproveFuture: true } : {}),
        idempotencyKey: makeDecisionKey(approvalId, decision),
      })) as { readonly preferenceCreatedId?: string | null; readonly conflictSynced?: boolean } | undefined;

      if (result?.conflictSynced) {
        setErrorMessage(null);
        setMode('preview');
        setConflictSyncing(true);
        return;
      }
      if (result?.preferenceCreatedId) {
        setPreferenceCreatedId(result.preferenceCreatedId);
      }
      setLocalResolved({
        status: decision,
        decidedAt: new Date().toISOString(),
        decisionReason: decision === 'REJECTED' ? rejectReason.trim() || null : null,
      });
      setMode('converged');
    } catch (err) {
      const apiErr = err as { code?: string; message?: string; meta?: { hits?: Array<{ reason?: string; matched?: string }> } };
      if (apiErr?.code === 'COMPLIANCE_BLOCKED') {
        const hits = (apiErr.meta?.hits ?? []).map((h) => `${h.matched ? `「${h.matched}」` : ''}${h.reason ?? '命中合规红线'}`);
        setComplianceHits(hits.length > 0 ? hits : [apiErr.message ?? '改稿内容命中合规红线，请调整后重试']);
      } else {
        setErrorMessage(apiErr?.message ?? '提交审批失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (viewMode === 'converged' && effectiveResolved) {
    const statusLabel = HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理';
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        className={className}
        plain={plain}
        convergedSummary={
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-medium text-content">{title}</span>
            <span>·</span>
            <span>{statusLabel}</span>
            {effectiveResolved.decidedByName ? <span>（{effectiveResolved.decidedByName}）</span> : null}
          </span>
        }
        convergedAction={
          <>
            {preferenceCreatedId ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void dispatch({
                    kind: 'INSPECT_NAV',
                    target: { modalKind: 'preference_highlight', refId: preferenceCreatedId },
                  })
                }
              >
                已沉淀至 AI 偏好 · 查看
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                void dispatch({
                  kind: 'INSPECT_NAV',
                  target: { modalKind: 'approval_diff', refId: approvalId },
                })
              }
            >
              查看详情
            </Button>
          </>
        }
      />
    );
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={title}
      className={className}
      plain={plain}
      headerExtra={
        <>
          <StatusBadge tone={level === 'L3_STRONG_APPROVAL' ? 'red' : 'blue'}>
            {level === 'L3_STRONG_APPROVAL'
              ? typeof estimatedCreditPoints === 'number' && estimatedCreditPoints > 0
                ? `重要操作 · 预计 ${estimatedCreditPoints} 积分`
                : '重要操作 · 请核对'
              : typeof estimatedCreditPoints === 'number'
                ? estimatedCreditPoints > 0
                  ? `待确认 · 预计 ${estimatedCreditPoints} 积分`
                  : '待确认 · 本次免费'
                : '待确认'}
          </StatusBadge>
        </>
      }
      footerActions={
        !canDecide || readonlyMode ? null : viewMode === 'preview' ? (
          <>
            {plain ? <span className="ops-budget">{budgetLabel(level, estimatedCreditPoints)}</span> : null}
            {editableFields.length > 0 ? (
              <Button type="button" variant="link" className={plain ? undefined : 'mr-auto'} size={actionSize} disabled={submitting || conflictSyncing} onClick={() => setMode('editing')}>
                {copy.edit}
              </Button>
            ) : null}
            <Button type="button" variant="secondary" size={actionSize} disabled={submitting || conflictSyncing} onClick={() => setMode('rejecting')}>
              {copy.reject}
            </Button>
            <Button
              type="button"
              variant="primary"
              size={actionSize}
              disabled={isActionDisabled}
              onClick={() => void submitDecision('APPROVED')}
            >
              {submitting ? '提交中…' : copy.approve}
            </Button>
          </>
        ) : viewMode === 'editing' ? (
          <>
            {plain ? <span className="ops-budget">{budgetLabel(level, estimatedCreditPoints)}</span> : null}
            <Button type="button" variant={cancelVariant} size={actionSize} disabled={submitting} onClick={() => setMode('preview')}>
              {copy.cancelEdit}
            </Button>
            <Button
              type="button"
              variant="primary"
              size={actionSize}
              disabled={isActionDisabled}
              onClick={() => void submitDecision('APPROVED_WITH_EDITS')}
            >
              {submitting ? '复检并提交中…' : copy.save}
            </Button>
          </>
        ) : (
          <>
            {plain ? <span className="ops-budget">{budgetLabel(level, estimatedCreditPoints)}</span> : null}
            <Button type="button" variant={cancelVariant} size={actionSize} disabled={submitting} onClick={() => setMode('preview')}>
              {copy.cancelReject}
            </Button>
            <Button
              type="button"
              variant={plain ? 'primary' : 'danger-outline'}
              size={actionSize}
              disabled={readonlyMode || !canDecide || submitting || conflictSyncing}
              onClick={() => void submitDecision('REJECTED')}
            >
              {submitting ? '驳回中…' : copy.confirmReject}
            </Button>
          </>
        )
      }
    >
      {plain ? (
        <p className="ops-copy">{summary}</p>
      ) : (
        <A2uiLetter>{summary}</A2uiLetter>
      )}
      {plain && hitlMatchSource ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-label text-content-muted">
          <StatusBadge tone={hitlMatchSource === 'TOOL_DEFAULT' ? 'gray' : 'blue'}>
            规则来源：{HITL_MATCH_SOURCE_LABELS[hitlMatchSource]}
          </StatusBadge>
          {hitlMatchedKey ? (
            <span className="rounded-sm bg-surface-subtle px-1.5 py-0.5 font-mono text-label text-content">
              {hitlMatchedKey}
            </span>
          ) : null}
        </div>
      ) : null}

      {desktopOffline ? (
        plain ? (
          <div className="ops-notice ops-notice-urgent">
            电脑助手当前离线，恢复连接后才能派发。
            <Button
              type="button"
              variant="link"
              onClick={() => void dispatch({ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } })}
            >
              重连指引
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-subtle/50 px-3 py-2 text-label text-content">
            <span className="inline-flex items-center gap-1.5">
              <WifiOff className="h-4 w-4 text-warning" aria-hidden="true" />
              <span>电脑助手当前离线，恢复连接后才能派发执行</span>
            </span>
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => void dispatch({ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } })}
            >
              查看重连指引
            </Button>
          </div>
        )
      ) : null}

      {!canDecide ? (
        plain ? (
          <div className="ops-notice">{cannotDecideReason || '已提交门店负责人确认，通过后将自动继续执行'}</div>
        ) : (
          <InlineCallout tone="warn">
            {cannotDecideReason || '已提交门店负责人确认，通过后将自动继续执行'}
          </InlineCallout>
        )
      ) : null}

      {viewMode === 'preview' && editableFields.length > 0 ? (
        plain ? (
          <div>
            {editableFields.map((field) => (
              <div key={field.key}>
                <h3 className="ops-section">{field.label}</h3>
                <p className="ops-copy">{field.value}</p>
              </div>
            ))}
          </div>
        ) : (
          <div className="a2ui-letter space-y-2">
            {editableFields.map((field) => (
              <div key={field.key} className="space-y-0.5">
                <div className="text-label font-medium text-content-muted">{field.label}</div>
                <div className="whitespace-pre-wrap break-words text-label text-content">{field.value}</div>
              </div>
            ))}
          </div>
        )
      ) : null}

      {viewMode === 'editing' ? (
        <div className="space-y-3 border-t border-hairline pt-3">
          {editableFields.map((field) => (
            <div key={field.key} className="space-y-1">
              <label
                htmlFor={`hitl_edit_${approvalId}_${field.key}`}
                className={plain ? 'ops-section' : 'block text-label font-medium text-content'}
              >
                {field.label}
              </label>
              {field.multiline ? (
                <Textarea
                  id={`hitl_edit_${approvalId}_${field.key}`}
                  rows={plain ? 7 : 4}
                  value={fieldValues[field.key] ?? ''}
                  maxLength={field.maxLength}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                />
              ) : (
                <TextInput
                  id={`hitl_edit_${approvalId}_${field.key}`}
                  value={fieldValues[field.key] ?? ''}
                  maxLength={field.maxLength}
                  onChange={(e) => setFieldValues((prev) => ({ ...prev, [field.key]: e.target.value }))}
                />
              )}
            </div>
          ))}
          <div className="space-y-2 border-t border-hairline pt-2.5">
            <Checkbox
              checked={rememberPreference}
              onCheckedChange={(v) => setRememberPreference(v === true)}
              label={plain ? '记住本次修改偏好' : '以后也按这个风格来（自动记住我的修改习惯）'}
            />
            {rememberPreference ? (
              <TextInput
                aria-label="偏好摘要（可选）"
                placeholder="可选：补充一条偏好说明，留空将按改稿差异自动归纳…"
                value={preferenceSummary}
                onChange={(e) => setPreferenceSummary(e.target.value)}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {viewMode === 'rejecting' ? (
        <div className="space-y-1.5">
          <label htmlFor={`hitl_reject_${approvalId}`} className={plain ? 'ops-section' : 'block text-label font-medium text-content'}>
            {plain ? '驳回原因' : '驳回原因（填写后 AI 将按您的意见重新调整方案）'}
          </label>
          <Textarea
            id={`hitl_reject_${approvalId}`}
            rows={plain ? 3 : 2}
            placeholder={plain ? '说明需要调整的内容…' : '例如：语气太硬，请更偏本地邻里亲切风格…'}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
          />
        </div>
      ) : null}

      {isL2 && allowAutoApproveOverride && viewMode === 'preview' && canDecide && !readonlyMode ? (
        <Checkbox
          checked={autoApproveFuture}
          disabled={isActionDisabled}
          onCheckedChange={(v) => setAutoApproveFuture(v === true)}
          label="同类低风险操作今后自动执行（可随时在审批中心撤回）"
        />
      ) : null}

      {progressiveTrust?.eligibleForUpgradeToAuto && isL2 ? (
        <p className="text-label text-content-muted">
          已连续 {progressiveTrust.consecutiveApprovedCount} 次原样通过，可在审批中心开启「同类操作自动执行」。
        </p>
      ) : null}

      {complianceHits.length > 0 && !(plain && viewMode !== 'rejecting') ? (
        <div role="alert" className="rounded-md border border-danger/40 bg-danger-subtle/50 p-3 space-y-1 text-label text-danger">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>改稿二次合规复检未通过，请修改后重新提交：</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {complianceHits.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {plain && canDecide && !readonlyMode && !desktopOffline && viewMode !== 'rejecting' && (complianceHits.length > 0 || editableFields.length > 0) ? (
        <p
          role="status"
          className={cn('ops-note', complianceHits.length > 0 ? 'ops-note-urgent' : 'ops-note-good')}
        >
          {complianceHits.length > 0
            ? `复检未通过 · ${complianceHits.join('、')}`
            : viewMode === 'editing'
              ? '提交前将重新检查修改后的内容'
              : '已完成发布前合规检查'}
        </p>
      ) : null}

      {conflictSyncing ? (
        <div
          role="status"
          aria-live="polite"
          className="rounded-md border border-hairline bg-surface-subtle px-3 py-2 text-label text-content-muted"
        >
          该审批已被其他成员处理，正在同步最新状态…
        </div>
      ) : null}

      {errorMessage ? (
        <div role="status" aria-live="polite">
          <InlineCallout tone="error">{errorMessage}</InlineCallout>
        </div>
      ) : null}
    </LiquidSurfaceFrame>
  );
}


export function HitlApprovalCard(props: Parameters<typeof HitlApprovalCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="hitl_approval">
      <HitlApprovalCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
