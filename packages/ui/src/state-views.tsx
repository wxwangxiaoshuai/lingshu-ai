import type { ReactNode } from 'react';
import { Inbox, Sparkles } from 'lucide-react';
import { FeishuButton } from './index.js';

export type PageSkeletonVariant = 'dashboard' | 'table' | 'detail' | 'workbench';

export function PageSkeleton(props: { variant?: PageSkeletonVariant; label?: string }) {
  const variant = props.variant ?? 'detail';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={props.label ?? '页面加载中'}
      className="space-y-6 py-2"
    >
      {variant === 'dashboard' ? (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="space-y-2 rounded-2xl bg-surface-subtle p-4 motion-safe:animate-pulse">
                <div className="h-3 w-20 rounded bg-surface-hover" />
                <div className="h-7 w-24 rounded bg-surface-hover" />
                <div className="h-3 w-28 rounded bg-surface-hover" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-2xl border border-outline bg-surface p-5 motion-safe:animate-pulse">
            <div className="h-4 w-36 rounded bg-surface-subtle" />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 w-full rounded-lg bg-surface-subtle" />
            ))}
          </div>
        </>
      ) : variant === 'table' ? (
        <div className="space-y-3 rounded-2xl border border-outline bg-surface p-5 motion-safe:animate-pulse">
          <div className="flex items-center justify-between">
            <div className="h-4 w-40 rounded bg-surface-subtle" />
            <div className="h-4 w-20 rounded bg-surface-subtle" />
          </div>
          <div className="h-9 w-full rounded-lg bg-surface-subtle" />
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-11 w-full rounded-lg bg-surface-subtle/70" />
          ))}
        </div>
      ) : variant === 'workbench' ? (
        <div className="mx-auto max-w-[760px] space-y-5 py-8 motion-safe:animate-pulse">
          <div className="mx-auto h-7 w-48 rounded-lg bg-surface-subtle" />
          <div className="mx-auto h-4 w-72 rounded bg-surface-subtle" />
          <div className="h-28 w-full rounded-2xl border border-outline bg-surface-subtle/50" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-20 rounded-xl bg-surface-subtle" />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-2xl border border-outline bg-surface p-6 motion-safe:animate-pulse">
          <div className="h-5 w-44 rounded bg-surface-subtle" />
          <div className="h-4 w-72 rounded bg-surface-subtle" />
          <div className="h-32 w-full rounded-xl bg-surface-subtle/70" />
        </div>
      )}
    </div>
  );
}

export function EmptyState(props: {
  icon?: ReactNode;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex min-h-[260px] flex-col items-center justify-center rounded-2xl border border-outline bg-surface px-6 py-10 text-center"
    >
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-selected text-brand-action">
        {props.icon ?? <Inbox className="h-6 w-6" strokeWidth={1.6} aria-hidden="true" />}
      </div>
      <h2 className="text-section font-semibold text-content">{props.title}</h2>
      {props.description ? (
        <p className="mt-1.5 max-w-[420px] text-body text-content-muted">{props.description}</p>
      ) : null}
      {props.action ? (
        <div className="mt-5">{props.action}</div>
      ) : props.actionLabel && props.onAction ? (
        <div className="mt-5">
          <FeishuButton type="button" variant="primary" onClick={props.onAction}>
            {props.actionLabel}
          </FeishuButton>
        </div>
      ) : null}
    </div>
  );
}

export function ComingSoonState(props: {
  moduleName: string;
  description: string;
  homeLabel: string;
  onBackHome?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex min-h-[380px] flex-col items-center justify-center rounded-2xl border border-outline bg-surface px-6 py-12 text-center"
    >
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-selected text-brand-action">
        <Sparkles className="h-6 w-6" strokeWidth={1.6} aria-hidden="true" />
      </div>
      <h2 className="text-heading font-semibold text-content">{props.moduleName}即将上线</h2>
      <p className="mt-2 max-w-[460px] text-body text-content-muted">{props.description}</p>
      {props.onBackHome ? (
        <div className="mt-6">
          <FeishuButton type="button" variant="primary" onClick={props.onBackHome}>
            返回{props.homeLabel}
          </FeishuButton>
        </div>
      ) : null}
    </div>
  );
}
