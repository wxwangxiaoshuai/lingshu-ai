import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, LockKeyhole, CalendarClock, Coins, Sparkles, X } from 'lucide-react';

const CALLOUT_STYLES = {
  info: { cls: 'border border-brand/15 bg-surface-selected/75 text-brand-strong', Icon: Info },
  success: { cls: 'border border-success/20 bg-success-subtle/75 text-success', Icon: CheckCircle2 },
  warn: { cls: 'border border-warning/25 bg-warning-subtle/80 text-warning', Icon: AlertTriangle },
  error: { cls: 'border border-danger/20 bg-danger-subtle/75 text-danger', Icon: AlertCircle },
} as const;

export function InlineCallout({
  tone = 'info',
  children,
  'aria-live': ariaLive,
}: {
  tone?: 'info' | 'success' | 'warn' | 'error';
  children: ReactNode;
  'aria-live'?: 'polite' | 'assertive' | 'off';
}) {
  const { cls, Icon } = CALLOUT_STYLES[tone];
  return (
    <div
      className={`flex items-start gap-2 rounded-md px-3 py-2 text-body ${cls}`}
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={ariaLive}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const TOP_BANNER_TONE_CLS = {
  info: 'bg-surface-selected text-brand-strong',
  warn: 'bg-warning-subtle text-warning',
  error: 'bg-danger-subtle text-danger',
} as const;

/** L3 系统级顶部单行告警横幅（紧贴主画布顶缘） */
export function TopBanner(props: {
  tone: 'info' | 'warn' | 'error';
  appearance?: 'default' | 'credit' | 'renewal' | 'frozen';
  message: string;
  action?: ReactNode;
  onDismiss?: () => void;
  dismissAriaLabel?: string;
}) {
  const cls = TOP_BANNER_TONE_CLS[props.tone];
  if (props.appearance === 'renewal' || props.appearance === 'credit') {
    const renewal = props.appearance === 'renewal';
    const NoticeIcon = renewal ? CalendarClock : Coins;
    return (
      <div
        role={renewal ? 'status' : 'alert'}
        className={`flex items-center justify-center gap-2 text-label leading-5 text-content-muted ${renewal ? 'merchant-renewal px-3 py-1.5' : ''}`}
      >
        <NoticeIcon className="size-4 shrink-0 text-brand-action" aria-hidden="true" />
        <span className="min-w-0">{props.message}</span>
        {props.action && <span className="shrink-0">{props.action}</span>}
      </div>
    );
  }
  if (props.appearance === 'frozen') {
    return (
      <div role="alert" className="px-3 py-2">
        <div className="mx-auto flex w-fit max-w-[min(100%,760px)] items-center gap-2 rounded-xl border border-outline/70 bg-surface/95 py-1.5 pl-2 pr-3 text-label shadow-sm">
          <span className={`inline-flex size-6 shrink-0 items-center justify-center rounded-lg ${cls}`}>
            <LockKeyhole className="size-3.5" strokeWidth={1.8} aria-hidden="true" />
          </span>
          <span className="min-w-0 break-words leading-5 text-content">{props.message}</span>
          {props.action ? (
            <span className="ml-1 flex shrink-0 items-center gap-1.5 before:mr-1 before:h-3 before:w-px before:bg-outline">
              {props.action}
            </span>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div
      role={props.tone === 'error' ? 'alert' : 'status'}
      className={`flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-hairline px-6 py-2 text-label font-medium ${cls}`}
    >
      <span className="min-w-0 flex-1">{props.message}</span>
      <div className="flex shrink-0 items-center gap-2">
        {props.action}
        {props.onDismiss ? (
          <button
            type="button"
            aria-label={props.dismissAriaLabel ?? '关闭提示'}
            onClick={props.onDismiss}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm transition-colors hover:bg-surface/60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** 灵枢轻量引导条（8px 圆角浅冰蓝细框，克制不喧宾夺主） */
export function DismissibleNoticeBar(props: {
  badge?: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  dismissAriaLabel?: string;
  onDismiss: () => void;
}) {
  return (
    <div className="px-6 pt-3.5 lg:px-8">
      <div
        role="status"
        className="mx-auto flex max-w-[1200px] items-center justify-between gap-3 rounded-md border border-brand/15 bg-surface-selected/60 px-3.5 py-2"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-brand/10 text-brand">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          {props.badge ? (
            <span className="hidden shrink-0 rounded-xs bg-brand/10 px-1.5 py-0.5 text-label font-medium text-brand sm:inline-flex">
              {props.badge}
            </span>
          ) : null}
          <span className="truncate text-label font-medium text-content">{props.message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {props.actionLabel && props.onAction ? (
            <button
              type="button"
              onClick={props.onAction}
              className="inline-flex h-7 items-center rounded-sm bg-surface px-2.5 text-label font-medium text-brand shadow-xs transition-colors hover:bg-brand hover:text-on-action"
            >
              {props.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={props.dismissAriaLabel ?? '关闭提示'}
            onClick={props.onDismiss}
            className="inline-flex h-6 w-6 items-center justify-center rounded-sm text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
