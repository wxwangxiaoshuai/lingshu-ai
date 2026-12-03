import type { ReactNode } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from 'lucide-react';

/** 轻表格容器：无竖向边框、仅保留水平极轻分割线、表头浅灰 12px、48px 行高与柔和悬停态 */
export function LightTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto focus-visible:outline-offset-[-2px]">
      <table
        aria-label={label}
        className="w-full min-w-max border-collapse text-left text-body text-content [&_thead_tr]:border-b [&_thead_tr]:border-hairline [&_thead_tr]:bg-surface-subtle [&_th]:px-4 [&_th]:py-2.5 [&_th]:text-label [&_th]:font-medium [&_th]:text-content-muted [&_tbody_tr]:border-b [&_tbody_tr]:border-hairline [&_tbody_tr]:transition-colors [&_tbody_tr:hover]:bg-surface-subtle/60 [&_td]:px-4 [&_td]:py-3"
      >
        {children}
      </table>
    </div>
  );
}

const CALLOUT_STYLES = {
  info: { cls: 'bg-surface-selected text-brand-strong', Icon: Info },
  success: { cls: 'bg-success-subtle text-success', Icon: CheckCircle2 },
  warn: { cls: 'bg-warning-subtle text-warning', Icon: AlertTriangle },
  error: { cls: 'bg-danger-subtle text-danger', Icon: AlertCircle },
} as const;

export function InlineCallout({ tone = 'info', children }: {
  tone?: 'info' | 'success' | 'warn' | 'error';
  children: ReactNode;
}) {
  const { cls, Icon } = CALLOUT_STYLES[tone];
  return (
    <div
      className={`flex items-start gap-2 rounded-md px-3 py-2 text-body ${cls}`}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function A2UISurface({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-lg border border-outline bg-surface p-5">{children}</div>;
}

export type StepRailItem = {
  id: string;
  label: string;
  detail?: string;
  status: 'pending' | 'current' | 'complete' | 'blocked';
};

const stepLabels = {
  pending: '待处理',
  current: '进行中',
  complete: '已完成',
  blocked: '受阻',
} satisfies Record<StepRailItem['status'], string>;

const STEP_DOT_CLS: Record<StepRailItem['status'], string> = {
  pending: 'border-2 border-control-outline bg-surface',
  current: 'bg-brand ring-4 ring-brand/15',
  complete: 'bg-success',
  blocked: 'bg-danger ring-4 ring-danger/15',
};

const STEP_STATUS_CLS: Record<StepRailItem['status'], string> = {
  pending: 'text-content-subtle',
  current: 'font-medium text-brand',
  complete: 'text-success',
  blocked: 'font-medium text-danger',
};

export function StepRail({ label, steps }: { label: string; steps: readonly StepRailItem[] }) {
  return (
    <ol aria-label={label} className="ml-2 space-y-3.5 border-l border-hairline pl-4">
      {steps.map((step) => (
        <li key={step.id} aria-current={step.status === 'current' ? 'step' : undefined} className="relative text-body">
          <span
            aria-hidden="true"
            className={`absolute top-2 -left-[21px] size-2.5 rounded-full ${STEP_DOT_CLS[step.status]}`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className={step.status === 'pending' ? 'font-medium text-content-muted' : 'font-medium text-content'}>
              {step.label}
            </span>
            <span className={`text-label ${STEP_STATUS_CLS[step.status]}`}>{stepLabels[step.status]}</span>
          </div>
          {step.detail && <p className="mt-0.5 text-label text-content-muted">{step.detail}</p>}
        </li>
      ))}
    </ol>
  );
}
