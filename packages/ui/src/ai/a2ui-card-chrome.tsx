import { ArrowRight, Check, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn.js';

/** 设计稿正文灰底摘录块（审批原文、成稿预览） */
export function A2uiLetter({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <div className={cn('a2ui-letter', className)}>{children}</div>;
}

/** 设计稿元信息行：门店 / 渠道 / 规则来源 */
export function A2uiMeta({
  items,
  className,
}: {
  readonly items: readonly string[];
  readonly className?: string;
}) {
  return (
    <div className={cn('a2ui-meta', className)}>
      {items.filter(Boolean).map((item) => (
        <span key={item}>{item}</span>
      ))}
    </div>
  );
}

/** 设计稿积分进度条 */
export function A2uiMeter({
  ratio,
  label,
}: {
  readonly ratio: number;
  readonly label: string;
}) {
  const clamped = Math.max(0, Math.min(100, ratio));
  return (
    <div>
      <p className="mb-2 flex flex-wrap items-center justify-between gap-2 text-body font-medium text-content">
        <span>{label}</span>
        <span className="text-label font-normal tabular-nums text-content-muted">{clamped}%</span>
      </p>
      <span
        className="a2ui-meter-track"
        role="progressbar"
        aria-label="积分满足比例"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span className="a2ui-meter-fill" style={{ width: `${clamped}%` }} />
      </span>
    </div>
  );
}

/** 设计稿列表行容器 */
export function A2uiListItem({
  children,
  className,
  tone,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly tone?: 'current' | 'error';
}) {
  return (
    <li
      className={cn(
        'a2ui-list-item',
        tone === 'current' && 'border-brand/40 bg-surface-selected/40',
        tone === 'error' && 'border-danger/30 bg-danger-subtle/40',
        className,
      )}
    >
      {children}
    </li>
  );
}

/** 设计稿指标块 */
export function A2uiMetricTile({
  label,
  value,
  hint,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly hint?: string;
}) {
  return (
    <div className="a2ui-metric-tile">
      <small className="block text-label text-content-muted">{label}</small>
      <b className="mt-0.5 block text-section tabular-nums text-content">{value}</b>
      {hint ? <span className="text-label text-content-muted">{hint}</span> : null}
    </div>
  );
}

/** 设计稿键值事实表 */
export function A2uiFacts({
  rows,
  className,
}: {
  readonly rows: readonly (readonly [string, ReactNode])[];
  readonly className?: string;
}) {
  return (
    <dl className={cn('a2ui-facts', className)}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 设计稿设备/交接流向条 */
export function A2uiDevice({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <div className={cn('a2ui-device', className)}>{children}</div>;
}

/** 设计稿修订前后对照 */
export function A2uiChange({
  before,
  after,
  beforeLabel,
  afterLabel,
}: {
  readonly before: ReactNode;
  readonly after: ReactNode;
  readonly beforeLabel: string;
  readonly afterLabel: string;
}) {
  return (
    <div className="a2ui-change">
      <div>
        <small>{beforeLabel}</small>
        <div>{before}</div>
      </div>
      <ArrowRight className="mt-8 size-4 shrink-0 self-start text-content-muted" aria-hidden="true" />
      <div>
        <small>{afterLabel}</small>
        <div>{after}</div>
      </div>
    </div>
  );
}

/** 设计稿聚焦/进度条 */
export function A2uiMetaBar({
  left,
  right,
}: {
  readonly left: ReactNode;
  readonly right: ReactNode;
}) {
  return (
    <div className="a2ui-meta-bar">
      <span>{left}</span>
      <b className="font-medium text-content">{right}</b>
    </div>
  );
}

/** 设计稿指标条 */
export function A2uiStats({
  items,
}: {
  readonly items: readonly { readonly label: string; readonly value: ReactNode; readonly hint?: string }[];
}) {
  return (
    <div className="a2ui-stats">
      {items.map((item) => (
        <div key={item.label}>
          <small className="block text-label text-content-muted">{item.label}</small>
          <b className="text-content">{item.value}</b>
          {item.hint ? <span className="text-label text-content-muted">{item.hint}</span> : null}
        </div>
      ))}
    </div>
  );
}

export type A2uiTrackStatus = 'pending' | 'current' | 'done' | 'error';

/** 设计稿竖向步骤轨 */
export function A2uiTrack({
  label,
  steps,
}: {
  readonly label: string;
  readonly steps: readonly {
    readonly id: string;
    readonly title: string;
    readonly detail?: string;
    readonly status: A2uiTrackStatus;
  }[];
}) {
  return (
    <ol className="a2ui-track" aria-label={label}>
      {steps.map((step, index) => (
        <li
          key={step.id}
          className={
            step.status === 'done'
              ? 'is-done'
              : step.status === 'current'
                ? 'is-current'
                : step.status === 'error'
                  ? 'is-error'
                  : undefined
          }
          aria-current={step.status === 'current' ? 'step' : undefined}
        >
          <span aria-hidden="true">
            {step.status === 'done' ? (
              <Check className="size-3" strokeWidth={2.5} />
            ) : step.status === 'error' ? (
              <X className="size-3" strokeWidth={2.5} />
            ) : (
              index + 1
            )}
          </span>
          <b>{step.title}</b>
          {step.detail ? <small>{step.detail}</small> : null}
        </li>
      ))}
    </ol>
  );
}
