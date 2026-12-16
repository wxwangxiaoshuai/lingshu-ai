import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';

/** 轻表格容器：无竖向边框、仅保留水平极轻分割线、白底弱化列名、48px 行高与柔和悬停态 */
export function LightTable({ label, children, stickyActions }: { label: string; children: ReactNode; stickyActions?: boolean }) {
  const actionStyles = stickyActions
    ? '[&_tr>*:last-child]:sticky [&_tr>*:last-child]:right-0 [&_tr>*:last-child]:text-right [&_th:last-child]:bg-surface [&_td:last-child]:bg-surface'
    : '';
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto focus-visible:outline-offset-[-2px]">
      <table
        aria-label={label}
        className={`${actionStyles} w-full min-w-max border-collapse text-left text-body text-content [&_thead_tr]:border-b [&_thead_tr]:border-hairline [&_thead_tr]:bg-surface [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-label [&_th]:font-medium [&_th]:text-content-muted [&_tbody_tr]:border-b [&_tbody_tr]:border-hairline [&_tbody_tr]:motion-safe:transition-colors [&_tbody_tr:hover]:bg-workspace [&_td]:px-3 [&_td]:py-3`}
      >
        {children}
      </table>
    </div>
  );
}

export function A2UISurface({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-lg border border-surface/80 bg-surface p-5 shadow-xs">{children}</div>;
}

export interface StepRailDetailItem {
  readonly id: string;
  readonly label: string;
  readonly status: 'running' | 'done' | 'failed';
  readonly summary?: string;
}

export type StepRailItem = {
  id: string;
  label: string;
  detail?: string;
  status: 'pending' | 'current' | 'complete' | 'blocked';
  /** 多附件聚合步骤明细（>1 项时支持折叠展开，防止步骤轨刷屏） */
  details?: readonly StepRailDetailItem[];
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

const DETAIL_DOT_CLS: Record<StepRailDetailItem['status'], string> = {
  running: 'bg-brand motion-safe:animate-pulse',
  done: 'bg-success',
  failed: 'bg-danger',
};

function VerticalStepItem({ step }: { readonly step: StepRailItem }) {
  const [expanded, setExpanded] = useState(false);
  const details = step.details ?? [];
  const hasMultiDetails = details.length > 1;
  const singleDetail = details.length === 1 ? details[0] : undefined;

  return (
    <li aria-current={step.status === 'current' ? 'step' : undefined} className="relative text-label">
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
        {hasMultiDetails ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-caption text-brand hover:bg-brand-subtle focus-visible:outline-2 focus-visible:outline-focus"
          >
            {expanded ? (
              <ChevronDown className="size-3" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3" aria-hidden="true" />
            )}
            <span>{expanded ? '收起明细' : `查看 ${details.length} 项`}</span>
          </button>
        ) : null}
      </div>
      {step.detail ? <p className="mt-0.5 text-caption text-content-muted">{step.detail}</p> : null}
      {singleDetail && !step.detail ? (
        <p className="mt-0.5 text-caption text-content-muted">
          {singleDetail.summary ?? singleDetail.label}
        </p>
      ) : null}
      {hasMultiDetails && expanded ? (
        <ul className="mt-1.5 space-y-1 border-l border-hairline pl-3">
          {details.map((item) => (
            <li key={item.id} className="flex items-center gap-2 text-caption text-content-muted">
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${DETAIL_DOT_CLS[item.status]}`}
              />
              <span className="truncate font-medium text-content">{item.label}</span>
              {item.summary ? <span className="truncate">{item.summary}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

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
        <VerticalStepItem key={step.id} step={step} />
      ))}
    </ol>
  );
}
