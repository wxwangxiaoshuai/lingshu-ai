import { TeamInviteSummary } from './team-invite-summary.js';
import {
  HITL_APPROVAL_STATUS_LABELS,
  type HitlApprovalResolvedState,
  type SystemOpConfirmCardProps,
} from '@lingshu/shared';
import { AlertTriangle, ArrowRight, ShieldAlert, Link2, ClipboardCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { resolveShareableUrl } from '../utils/resolve-url.js';
import { A2uiFacts } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';
export interface SystemOpConfirmCardComponentProps extends SystemOpConfirmCardProps {
  readonly readonlyMode?: boolean;
  /** FR-17：邀请回执在后续新轮次出现后默认收起，仍可按权限手动展开 */
  readonly collapsedByNextTurn?: boolean;
}
/**
 * UI-01：系统写操作分级确认与执行回执卡（system_op_confirm）
 * - CONFIRM 模式：展示 L2 需确认 / L3 强审批徽章、变更对比明细、L3 强影响提示（禁渐进授权）、唯一底部操作栏；
 * - RECEIPT 模式：执行完成后的轻量回执（如邀请链接 LOCAL_UI 一键复制、或 smsSent=false COPY-05 暖橙降级提示）。
 */
function SystemOpConfirmCardInner({
  mode = 'CONFIRM',
  approvalId = '',
  level = 'L2_INLINE_CONFIRM',
  operationTitle,
  targetDisplayName,
  diffRows = [],
  riskNotice,
  affectedNames = [],
  confirmLabel = '确认并执行',
  confirmTone = 'primary',
  canDecide = true,
  cannotDecideReason,
  resolvedState,
  receiptSummary,
  inviteId,
  copyableLink,
  copyableLinkLabel = '复制邀请链接',
  degradedNotice,
  fallbackRoutePath,
  fallbackRouteLabel = '前往团队管理页',
  readonlyMode = false,
  collapsedByNextTurn = false,
}: SystemOpConfirmCardComponentProps) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [receiptExpanded, setReceiptExpanded] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        globalThis.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);
  if (mode === 'RECEIPT') {
    // FR-17：邀请生成后本轮仍可复制，下一轮自动收起为紧凑行（保留受权展开入口）
    if (collapsedByNextTurn && !receiptExpanded && (inviteId || copyableLink)) {
      const compactTitle = targetDisplayName ? `${operationTitle} · ${targetDisplayName}` : operationTitle;
      return (
        <LiquidSurfaceFrame
          state="converged"
          convergedTone="success"
          convergedSummary={compactTitle}
          convergedAction={
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={false}
              onClick={() => setReceiptExpanded(true)}
            >
              展开回执
            </Button>
          }
        />
      );
    }
    // 相对路径（如 /invite/xxx）在浏览器环境自动拼接当前站点 origin，确保复制给员工可直接点击打开
    const fullLink = resolveShareableUrl(copyableLink);
    // 回执只下发组合名称，按最后一个分隔符切分，保留名称内的间隔号。
    const split = targetDisplayName?.lastIndexOf(' · ') ?? -1;
    const teamInvite = operationTitle === '团队邀请链接' && Boolean(inviteId || fullLink);
    const receiptFooter =
      inviteId || fullLink || fallbackRoutePath ? (
        <div className="flex flex-wrap gap-2" aria-live="polite">
          {inviteId ? (
            <LiquidActionButton
              label={inviteCopied ? '✓ 已复制' : copyableLinkLabel}
              variant="primary"
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'team.copy_invite_link',
                payload: { inviteId },
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setInviteCopied(true);
                if (copiedTimerRef.current !== null) {
                  globalThis.clearTimeout(copiedTimerRef.current);
                }
                copiedTimerRef.current = globalThis.setTimeout(() => {
                  copiedTimerRef.current = null;
                  setInviteCopied(false);
                }, 1500);
              }}
              onError={(err) => {
                setInviteCopied(false);
                setErrorMsg(err instanceof Error ? err.message : '复制邀请链接失败，请稍后重试');
              }}
            />
          ) : fullLink ? (
            <LiquidActionButton
              label={copyableLinkLabel}
              variant="primary"
              action={{ kind: 'LOCAL_UI', op: 'copy', payload: fullLink }}
            />
          ) : null}
          {fallbackRoutePath ? (
            <LiquidActionButton
              label={fallbackRouteLabel}
              variant="secondary"
              action={{ kind: 'INSPECT_NAV', target: { routePath: fallbackRoutePath } }}
            />
          ) : null}
        </div>
      ) : undefined;
    return (
      <LiquidSurfaceFrame state="interactive" className={teamInvite ? 'team-invite' : 'min-w-0'} footerActions={receiptFooter}>
        {teamInvite ? (
          <TeamInviteSummary receipt validity={receiptSummary}
            role={split < 0 ? targetDisplayName || operationTitle : (targetDisplayName ?? '').slice(split + 3)}
            store={split < 0 ? '' : (targetDisplayName ?? '').slice(0, split)} />
        ) : (
        <div className="flex items-start gap-3">
          <span className="rounded-lg bg-surface-subtle p-2 text-brand" aria-hidden="true">
            {inviteId || fullLink ? <Link2 size={18} /> : <ClipboardCheck size={18} />}
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h4 className="text-body font-semibold text-content">{operationTitle}</h4>
            {targetDisplayName ? <p className="text-label text-content">{targetDisplayName}</p> : null}
            {receiptSummary ? (
              <p className="text-label tabular-nums text-content-muted">{receiptSummary}</p>
            ) : null}
            {degradedNotice ? <StatusBadge tone="orange">短信发送失败</StatusBadge> : null}
          </div>
        </div>)}
        {degradedNotice ? <InlineCallout tone="warn">{degradedNotice}</InlineCallout> : null}
        {errorMsg ? <InlineCallout tone="error" aria-live="polite">{errorMsg}</InlineCallout> : null}
      </LiquidSurfaceFrame>
    );
  }
  const effectiveResolved = resolvedState ?? localResolved;
  if (effectiveResolved) {
    const statusText = HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理';
    const headline = targetDisplayName ? `${operationTitle} · ${targetDisplayName}` : operationTitle;
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {headline} · {statusText}
          </span>
        }
      />
    );
  }
  const isL3 = level === 'L3_STRONG_APPROVAL';
  const showButtons = canDecide && !readonlyMode && Boolean(approvalId);
  // 只有标准三字段邀请使用专属版式，额外变更和高风险审批必须完整展示。
  const field = (label: string) => diffRows.find(row => row.label === label)?.after;
  const store = field('目标门店'), role = field('预设角色'), days = field('有效期');
  const invite = !isL3 && operationTitle === '生成团队邀请链接' && diffRows.length === 3 &&
    !diffRows.some(row => row.before) && store && role && days;
  const displayTitle = targetDisplayName && !(operationTitle === '生成团队邀请链接' && diffRows.length > 0) ? `${operationTitle} · ${targetDisplayName}` : operationTitle;
  return (
    <LiquidSurfaceFrame
      state="interactive"
      className={invite ? 'team-invite' : '[overflow-wrap:anywhere]'}
      title={invite ? undefined : displayTitle}
      headerExtra={invite ? undefined :
        <StatusBadge tone={isL3 ? 'red' : 'blue'}>{isL3 ? '重要操作，请核对' : '待确认'}</StatusBadge>
      }
      footerActions={
        showButtons ? (
          <>
            <LiquidActionButton
              label={invite ? '取消' : '取消操作'}
              variant="secondary"
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'REJECTED',
                idempotencyKey: `sys_op_${approvalId}_reject`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
            />
            <LiquidActionButton
              label={invite && confirmLabel === '确认生成链接' ? '生成邀请链接' : confirmLabel}
              variant={confirmTone === 'danger' ? 'danger' : 'primary'}
              action={{
                kind: 'HITL_DECISION',
                approvalId,
                decision: 'APPROVED',
                idempotencyKey: `sys_op_${approvalId}_approve`,
              }}
              onSuccess={() => {
                setErrorMsg(null);
                setLocalResolved({ status: 'APPROVED', decidedAt: new Date().toISOString() });
              }}
              onError={(err) => setErrorMsg(err instanceof Error ? err.message : '提交失败，请稍后重试')}
            />
          </>
        ) : null
      }
    >
      {invite && store && role ? (
        <TeamInviteSummary store={store} role={role} validity={`链接 ${days}内有效`} />
      ) : diffRows.length > 0 ? (
        <A2uiFacts
          rows={diffRows.map((row) => [
            row.label,
            <span key={row.label} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
              {row.before ? (
                <>
                  <span className="text-content-muted line-through">{row.before}</span>
                  <ArrowRight className="h-3 w-3 shrink-0 text-content-muted" aria-hidden="true" />
                </>
              ) : null}
              <span className={row.highlight ? 'font-semibold text-brand' : 'text-content'}>{row.after}</span>
            </span>,
          ])}
        />
      ) : null}
      {affectedNames.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="text-label text-content-muted">受影响对象：</span>
          {affectedNames.slice(0, 8).map((name) => (
            <StatusBadge key={name} tone="orange">
              {name}
            </StatusBadge>
          ))}
          {affectedNames.length > 8 ? (
            <span className="text-label text-content-muted">等 {affectedNames.length} 项</span>
          ) : null}
        </div>
      ) : null}
      {riskNotice ? (
        <InlineCallout tone={isL3 ? 'error' : 'warn'}>
          <span className="inline-flex items-start gap-1.5">
            {isL3 ? (
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{riskNotice}</span>
          </span>
        </InlineCallout>
      ) : null}
      {!canDecide ? (
        <InlineCallout tone="warn">
          {cannotDecideReason || '当前账号角色无权执行此操作，请联系门店店长或企业主处理'}
        </InlineCallout>
      ) : null}
      {errorMsg ? (
        <InlineCallout tone="error" aria-live="polite">
          {errorMsg}
        </InlineCallout>
      ) : null}
    </LiquidSurfaceFrame>
  );
}

export function SystemOpConfirmCard(props: Parameters<typeof SystemOpConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="system_op_confirm">
      <SystemOpConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
