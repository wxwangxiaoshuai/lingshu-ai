import type { ReactNode } from 'react';

export function LightTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className="overflow-x-auto focus-visible:outline-offset-[-2px]">
      <table aria-label={label} className="min-w-max w-full border-collapse text-left text-label">
        {children}
      </table>
    </div>
  );
}

export function InlineCallout({ tone = 'info', children }: {
  tone?: 'info' | 'success' | 'warn' | 'error';
  children: ReactNode;
}) {
  const colors = {
    info: 'bg-surface-selected text-brand-strong',
    success: 'bg-success-subtle text-success',
    warn: 'bg-warning-subtle text-warning',
    error: 'bg-danger-subtle text-danger',
  }[tone];
  return <div className={`rounded-lg px-3 py-2 text-body ${colors}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export function A2UISurface({ children }: { children: ReactNode }) {
  return <div className="space-y-3 rounded-2xl border border-outline bg-surface p-5">{children}</div>;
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

export function StepRail({ label, steps }: { label: string; steps: readonly StepRailItem[] }) {
  return (
    <ol aria-label={label} className="ml-2 space-y-3 border-l border-hairline pl-4">
      {steps.map((step) => (
        <li key={step.id} aria-current={step.status === 'current' ? 'step' : undefined} className="relative text-body">
          <span aria-hidden="true" className="absolute top-2 -left-5 size-2 rounded-full bg-brand ring-2 ring-surface" />
          <span className="font-medium">{step.label}</span>
          <span className="ml-2 text-label text-content-muted">{stepLabels[step.status]}</span>
          {step.detail && <p className="text-label text-content-muted">{step.detail}</p>}
        </li>
      ))}
    </ol>
  );
}
