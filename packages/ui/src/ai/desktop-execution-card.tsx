import { useEffect, useState } from 'react';
import {
  isSafeExternalHttpUrl,
  type DesktopExecutionCardProps,
} from '@lingshu/shared';
import { ExternalLink, Monitor, ShieldCheck } from 'lucide-react';
import { StatusBadge } from '../tag.js';
import { useLiquidActionDispatch, LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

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
export function DesktopExecutionCard({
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
  const { adapter } = useLiquidActionDispatch();
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setImgFailed(false);
    if (!evidenceFileId || !adapter?.resolveMediaUrl) {
      setResolvedUrl(null);
      return;
    }
    void adapter
      .resolveMediaUrl(evidenceFileId)
      .then((url: string | null) => {
        if (!cancelled) setResolvedUrl(url);
      })
      .catch(() => {
        if (!cancelled) setResolvedUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [adapter, evidenceFileId]);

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

  // 925 D-03：完成态原地单行折叠，防与紧随其后的公域情报/深挖/GEO 实测卡双大卡刷屏
  if (collapsedWhenCompleted && lifecycle === 'COMPLETED') {
    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-label"
        data-testid="desktop-execution-collapsed"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="h-2 w-2 shrink-0 rounded-full bg-hue-green-fg" aria-hidden="true" />
          <span className="truncate font-medium text-content-primary">{taskTitle}</span>
          <span className="truncate text-content-muted">· {slotLabel}</span>
        </div>
        <StatusBadge tone="green">已完成</StatusBadge>
      </div>
    );
  }
  const safeExternalUrl = externalUrl && isSafeExternalHttpUrl(externalUrl) ? externalUrl : null;
  const isFinal =
    lifecycle === 'COMPLETED' || lifecycle === 'FAILED' || lifecycle === 'CANCELLED' || Boolean(resolvedState);
  const showConfirm = lifecycle === 'AWAITING_CONFIRM' && !resolvedState && approvalId && canDecide && !readonlyMode;
  const showCancel =
    (lifecycle === 'RUNNING' || lifecycle === 'QUEUED_OFFLINE' || lifecycle === 'NEED_HUMAN') &&
    executionId &&
    !readonlyMode;

  const footerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {showConfirm ? (
        <>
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
      {offlineBlocked && !readonlyMode ? (
        <>
          <LiquidActionButton
            label="去查看桌面端"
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
              readableIntent: `请重新检查「${deviceName}」是否已上线并继续执行「${taskTitle}」`,
            }}
          />
        </>
      ) : null}
      {evidenceFileId ? (
        <LiquidActionButton
          label="查看全页存证"
          variant="ghost"
          size="sm"
          action={{ kind: 'INSPECT_NAV', target: { modalKind: 'image', refId: evidenceFileId } }}
        />
      ) : null}
    </div>
  );

  return (
    <LiquidSurfaceFrame
      state={isFinal ? 'converged' : 'interactive'}
      footerActions={!isFinal || evidenceFileId ? footerActions : undefined}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Monitor className="h-4 w-4 shrink-0 text-content-secondary" aria-hidden="true" />
            <div className="min-w-0">
              <div className="truncate text-body font-medium text-content-primary">{taskTitle}</div>
              <div className="truncate text-label text-content-muted">
                {actionLabel} · {deviceName} · {slotLabel}
                {storeName ? ` · ${storeName}` : ''}
              </div>
            </div>
          </div>
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
        </div>

        {compliancePassed ? (
          <div className="flex items-center gap-1.5 text-label text-hue-green-fg">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            <span>已通过平台合规检查 · 本地执行 0 积分</span>
          </div>
        ) : null}

        {stepLabel ? <div className="text-label text-content-secondary">{stepLabel}</div> : null}
        {summary ? <div className="text-body text-content-secondary">{summary}</div> : null}
        {errorMessage ? <div className="text-label text-hue-red-fg">{errorMessage}</div> : null}
        {!canDecide && lifecycle === 'AWAITING_CONFIRM' && cannotDecideReason ? (
          <div className="text-label text-content-muted">{cannotDecideReason}</div>
        ) : null}

        {resolvedUrl && !imgFailed ? (
          <img
            src={resolvedUrl}
            alt={`${taskTitle} 全页存证截图`}
            width={640}
            height={360}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="max-h-48 w-full rounded-lg border border-border-default object-cover object-top"
          />
        ) : imgFailed ? (
          <div className="rounded-lg border border-border-default px-3 py-2 text-label text-content-muted">
            存证截图预览链接已失效，可点击下方「查看全页存证」重新获取
          </div>
        ) : null}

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
