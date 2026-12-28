import { DesktopEvidencePreview } from './desktop-evidence-preview.js';
import { useState } from 'react';
import {
  isSafeExternalHttpUrl,
  type DesktopExecutionCardProps,
} from '@lingshu/shared';
import { ExternalLink, Monitor, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { A2uiDevice, A2uiLetter } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

const LIFECYCLE_BADGE: Record<
  DesktopExecutionCardProps['lifecycle'],
  { readonly label: string; readonly tone: 'gray' | 'blue' | 'green' | 'orange' | 'red' }
> = {
  AWAITING_CONFIRM: { label: '待确认执行', tone: 'blue' },
  QUEUED_OFFLINE: { label: '已入离线待领', tone: 'orange' },
  RUNNING: { label: '本机执行中', tone: 'blue' },
  NEED_HUMAN: { label: '需本机验证', tone: 'orange' },
  COMPLETED: { label: '已完成', tone: 'green' },
  FAILED: { label: '执行失败', tone: 'red' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};

export interface DesktopExecutionCardRenderProps extends DesktopExecutionCardProps {
  readonly readonlyMode?: boolean;
}

/**
 * 桌面端执行与知乎发布确认单卡（935 · 严格收口在 5 类 LiquidActionKind，零直调 fetch）
 */
function DesktopExecutionCardInner({
  executionId,
  approvalId,
  lifecycle,
  actionCode,
  publishMode,
  taskTitle,
  deviceName,
  slotLabel,
  storeName,
  compliancePassed,
  stepLabel,
  summary,
  evidenceFileId,
  externalUrl,
  offlineBlocked,
  canDecide = true,
  cannotDecideReason,
  resolvedState,
  errorMessage,
  collapsedWhenCompleted = false,
  safetyHint,
  readonlyMode = false,
}: DesktopExecutionCardRenderProps) {
  // 同一画布可能切换执行任务，折叠偏好只属于当前执行。
  const [fold, setFold] = useState<{ id: typeof executionId; closed: boolean } | null>(null);
  const badge = LIFECYCLE_BADGE[lifecycle];
  const actionLabel =
    actionCode === 'zhihu.article'
      ? publishMode === 'PUBLISH'
        ? '知乎发布'
        : '知乎草稿'
      : actionCode === 'content.search'
        ? '站内搜爆款'
        : actionCode === 'content.inspect'
          ? '单条作品深挖'
          : actionCode === 'geo.probe.batch'
            ? 'AI 搜店真机实测'
            : '网页探测';

  // 925 D-03：完成态原地单行折叠，统一包裹在 LiquidSurfaceFrame 液态收敛壳层
  const completed = lifecycle === 'COMPLETED';
  const closed = fold && fold.id === executionId ? fold.closed : collapsedWhenCompleted;
  const foldAction = completed ? (
    <LiquidActionButton label={closed ? '展开存证' : '收起为单行'} variant="link" size="sm"
      action={{ kind: 'LOCAL_UI', op: 'toggle' }}
      onSuccess={() => setFold({ id: executionId, closed: !closed })} />
  ) : null;
  if (closed && completed) {
    return (
      <div data-testid="desktop-execution-collapsed">
        <LiquidSurfaceFrame
          state="converged"
          convergedTone="success"
          convergedAction={foldAction}
          convergedSummary={
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-content">{taskTitle}</span>
              <span className="text-content-muted">· {slotLabel}</span>
            </span>
          }
        />
      </div>
    );
  }
  const safeExternalUrl = externalUrl && isSafeExternalHttpUrl(externalUrl) ? externalUrl : null;
  const isFinal =
    lifecycle === 'COMPLETED' || lifecycle === 'FAILED' || lifecycle === 'CANCELLED' || Boolean(resolvedState);
  // 仅有审批结果的历史帧保持回执。执行成功和失败要保留存证、目标链接和错误详情。
  const receiptOnly = isFinal && lifecycle !== 'COMPLETED' && lifecycle !== 'FAILED';
  const showConfirm = lifecycle === 'AWAITING_CONFIRM' && !offlineBlocked && compliancePassed !== false &&
    !resolvedState && approvalId && canDecide && !readonlyMode;
  const showCancel =
    (lifecycle === 'RUNNING' || lifecycle === 'QUEUED_OFFLINE' || lifecycle === 'NEED_HUMAN') &&
    executionId &&
    !readonlyMode;

  // 失败后只允许只读探测、检索类任务通过对话重试，避免发布或回填重复执行。
  const failed = lifecycle === 'FAILED' && !readonlyMode;
  const retryProbe = failed && canDecide && compliancePassed !== false && !offlineBlocked &&
    (actionCode === 'web.probe' || actionCode.startsWith('geo.probe.') ||
      actionCode === 'content.search' || actionCode === 'content.inspect');
  const showRecovery = offlineBlocked && !readonlyMode && !isFinal;
  const footerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {showConfirm ? (
        <>
          <LiquidActionButton
            label="取消"
            variant="secondary"
            size="sm"
            action={{
              kind: 'HITL_DECISION',
              approvalId,
              decision: 'REJECTED',
              idempotencyKey: `desktop_reject_${approvalId}`,
            }}
          />
          <LiquidActionButton
            label={publishMode === 'PUBLISH' ? '确认发布' : '确认存草稿'}
            variant="primary"
            size="sm"
            action={{
              kind: 'HITL_DECISION',
              approvalId,
              decision: 'APPROVED',
              idempotencyKey: `desktop_approve_${approvalId}`,
            }}
          />
        </>
      ) : null}
      {showCancel ? (
        <LiquidActionButton
          label="中止任务"
          variant="secondary"
          size="sm"
          action={{
            kind: 'DIRECT_API',
            handlerKey: 'desktop.cancel_execution',
            payload: { executionId },
            idempotencyKey: `desktop_cancel_${executionId}`,
          }}
        />
      ) : null}
      {showRecovery ? (
        <>
          <LiquidActionButton
            label="去检查电脑助手"
            variant="secondary"
            size="sm"
            action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }}
          />
          <LiquidActionButton
            label="重检在线状态"
            variant="primary"
            size="sm"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'desktop.recheck_online',
              readableIntent: `请重新检查电脑助手「${deviceName}」是否已上线并继续执行「${taskTitle}」`,
            }}
          />
        </>
      ) : null}
      {failed && (
        <LiquidActionButton label="检查电脑助手" variant="secondary" size="sm"
          action={{ kind: 'INSPECT_NAV', target: { routePath: '/settings/desktop' } }} />
      )}
      {retryProbe && (
        <LiquidActionButton label="重试执行" variant="primary" size="sm"
          action={{ kind: 'AGENT_CONTINUE', actionName: 'desktop.recheck_online',
            readableIntent: `请先检查电脑助手「${deviceName}」是否在线，再重试刚才失败的探测任务。` }} />
      )}
      {foldAction}
      {evidenceFileId ? (
        <LiquidActionButton
          label="查看全页存证"
          variant="link"
          size="sm"
          action={{ kind: 'INSPECT_NAV', target: { modalKind: 'image', refId: evidenceFileId } }}
        />
      ) : null}
    </div>
  );

  const isSuccessFinal =
    lifecycle === 'COMPLETED' ||
    resolvedState?.status === 'APPROVED' ||
    resolvedState?.status === 'APPROVED_WITH_EDITS';
  const finalSummaryText = errorMessage
    ? `${taskTitle} · ${badge.label}：${errorMessage}`
    : `${taskTitle} · ${actionLabel} · ${badge.label}`;

  return (
    <LiquidSurfaceFrame
      state={receiptOnly ? 'converged' : 'interactive'}
      title={taskTitle}
      headerExtra={!receiptOnly ? <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge> : undefined}
      convergedTone={isSuccessFinal ? 'success' : 'neutral'}
      convergedSummary={finalSummaryText}
      convergedAction={
        isFinal && evidenceFileId ? (
          <LiquidActionButton
            label="查看全页存证"
            variant="ghost"
            size="sm"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'image', refId: evidenceFileId } }}
          />
        ) : undefined
      }
      footerActions={showConfirm || showCancel || showRecovery || failed || completed || evidenceFileId ? footerActions : undefined}
    >
      <div className="flex flex-col gap-2">
        <A2uiDevice>
          <Monitor className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{deviceName}</span>
          <span className="text-content-subtle">→</span>
          <span>
            {actionLabel}
            {storeName ? ` · ${storeName}` : ''}
            {slotLabel ? ` · ${slotLabel}` : ''}
          </span>
        </A2uiDevice>

        {compliancePassed ? (
          <div className="flex items-center gap-1.5 text-label text-success">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>平台合规通过 · 由电脑助手执行，本次免费</span>
          </div>
        ) : null}

        {stepLabel && !isFinal ? <div className="a2ui-gen-pulse">{stepLabel}</div> : null}
        {compliancePassed === false && lifecycle === 'AWAITING_CONFIRM' ? (
          <p className="text-label text-danger">合规检查未通过，请调整内容后重试。</p>
        ) : null}
        {summary ? <A2uiLetter>{summary}</A2uiLetter> : null}
        {errorMessage ? <div className="text-label text-hue-red-fg">{errorMessage}</div> : null}
        {!canDecide && lifecycle === 'AWAITING_CONFIRM' && cannotDecideReason ? (
          <div className="text-label text-content-muted">{cannotDecideReason}</div>
        ) : null}

        {evidenceFileId && (
          <DesktopEvidencePreview key={evidenceFileId} evidenceFileId={evidenceFileId} taskTitle={taskTitle} />
        )}
        {safeExternalUrl ? (
          <a
            href={safeExternalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-label text-brand underline-offset-2 hover:underline"
          >
            <span>打开目标页面</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        ) : null}

        {safetyHint && (lifecycle === 'RUNNING' || lifecycle === 'NEED_HUMAN') ? (
          <div className="pt-1 text-caption text-content-muted">{safetyHint}</div>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function DesktopExecutionCard(props: Parameters<typeof DesktopExecutionCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="desktop_execution">
      <DesktopExecutionCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
