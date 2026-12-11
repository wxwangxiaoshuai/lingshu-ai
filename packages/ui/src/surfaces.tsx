import type { ReactNode } from 'react';
import { Check } from 'lucide-react';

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

export function A2UISurface({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-lg border border-surface/80 bg-surface p-5 shadow-xs">{children}</div>;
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

const H_BADGE_CLS: Record<StepRailItem['status'], string> = {
  pending: 'border border-control-outline bg-surface text-content-muted',
  current: 'bg-brand text-white ring-4 ring-brand/15',
  complete: 'bg-success text-white',
  blocked: 'bg-danger text-white ring-4 ring-danger/15',
};

const H_LABEL_CLS: Record<StepRailItem['status'], string> = {
  pending: 'text-content-muted',
  current: 'font-semibold text-content',
  complete: 'font-medium text-content',
  blocked: 'font-semibold text-danger',
};

export function StepRail({
  label,
  steps,
  orientation = 'vertical',
}: {
  label: string;
  steps: readonly StepRailItem[];
  orientation?: 'vertical' | 'horizontal';
}) {
  if (orientation === 'horizontal') {
    return (
      <ol aria-label={label} className="flex items-center justify-between gap-2">
        {steps.map((step, index) => (
          <li
            key={step.id}
            aria-current={step.status === 'current' ? 'step' : undefined}
            className={`flex items-center gap-2 ${index < steps.length - 1 ? 'min-w-0 flex-1' : 'shrink-0'}`}
          >
            <span
              aria-hidden="true"
              className={`num inline-flex size-6 shrink-0 items-center justify-center rounded-full text-label font-semibold ${H_BADGE_CLS[step.status]}`}
            >
              {step.status === 'complete' ? <Check className="size-3.5" strokeWidth={2.5} /> : index + 1}
            </span>
            <span className={`truncate text-body ${H_LABEL_CLS[step.status]}`}>{step.label}</span>
            {index < steps.length - 1 ? (
              <span
                aria-hidden="true"
                className={`h-px flex-1 ${step.status === 'complete' ? 'bg-brand' : 'bg-hairline'}`}
              />
            ) : null}
          </li>
        ))}
      </ol>
    );
  }

  return (
    <ol aria-label={label} className="ml-1.5 space-y-3 border-l border-hairline pl-4">
      {steps.map((step) => (
        <li key={step.id} aria-current={step.status === 'current' ? 'step' : undefined} className="relative text-label">
          <span
            aria-hidden="true"
            className={`absolute top-1.5 -left-[21px] size-2 rounded-full ${STEP_DOT_CLS[step.status]} ${
              step.status === 'current' ? 'motion-safe:animate-pulse' : ''
            }`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={
                step.status === 'pending'
                  ? 'font-medium text-content-muted'
                  : step.status === 'current'
                    ? 'font-semibold text-content'
                    : 'font-medium text-content'
              }
            >
              {step.label}
            </span>
            <span className={`text-caption ${STEP_STATUS_CLS[step.status]}`}>{stepLabels[step.status]}</span>
          </div>
          {step.detail && <p className="mt-0.5 text-caption text-content-muted">{step.detail}</p>}
        </li>
      ))}
    </ol>
  );
}
