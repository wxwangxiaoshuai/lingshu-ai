import type { ReactNode } from 'react';
import { Clock, Inbox, Sparkles } from 'lucide-react';
import { Button } from './index.js';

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
              <div key={i} className="space-y-2 rounded-md bg-surface-subtle p-4 motion-safe:animate-pulse">
                <div className="h-3 w-20 rounded-xs bg-surface-hover" />
                <div className="h-7 w-24 rounded-xs bg-surface-hover" />
                <div className="h-3 w-28 rounded-xs bg-surface-hover" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-lg border border-surface/80 bg-surface shadow-xs p-5 motion-safe:animate-pulse">
            <div className="h-4 w-36 rounded-xs bg-surface-subtle" />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-10 w-full rounded-sm bg-surface-subtle" />
            ))}
          </div>
        </>
      ) : variant === 'table' ? (
        <div className="space-y-3 rounded-lg border border-surface/80 bg-surface shadow-xs p-5 motion-safe:animate-pulse">
          <div className="flex items-center justify-between">
            <div className="h-4 w-40 rounded-xs bg-surface-subtle" />
            <div className="h-4 w-20 rounded-xs bg-surface-subtle" />
          </div>
          <div className="h-9 w-full rounded-sm bg-surface-subtle" />
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-11 w-full rounded-sm bg-surface-subtle/70" />
          ))}
        </div>
      ) : variant === 'workbench' ? (
        <div className="mx-auto max-w-[760px] space-y-5 py-8 motion-safe:animate-pulse">
          <div className="mx-auto h-7 w-48 rounded-sm bg-surface-subtle" />
          <div className="mx-auto h-4 w-72 rounded-xs bg-surface-subtle" />
          <div className="h-28 w-full rounded-lg border border-surface/80 bg-surface shadow-xs-subtle/50" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-20 rounded-lg bg-surface-subtle" />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-lg border border-surface/80 bg-surface shadow-xs p-6 motion-safe:animate-pulse">
          <div className="h-5 w-44 rounded-xs bg-surface-subtle" />
          <div className="h-4 w-72 rounded-xs bg-surface-subtle" />
          <div className="h-32 w-full rounded-md bg-surface-subtle/70" />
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
      className="flex min-h-[260px] flex-col items-center justify-center rounded-lg border border-surface/80 bg-surface shadow-xs px-6 py-10 text-center"
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-lg bg-surface-selected text-brand-action">
        {props.icon ?? <Inbox className="h-5 w-5" strokeWidth={1.6} aria-hidden="true" />}
      </div>
      <h2 className="text-section font-semibold text-content">{props.title}</h2>
      {props.description ? (
        <p className="mt-1.5 max-w-[420px] text-body text-content-muted">{props.description}</p>
      ) : null}
      {props.action ? (
        <div className="mt-5">{props.action}</div>
      ) : props.actionLabel && props.onAction ? (
        <div className="mt-5">
          <Button type="button" variant="primary" onClick={props.onAction}>
            {props.actionLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function ComingSoonState(props: {
  moduleName: string;
  description: string;
  /** 可选精炼说明：当外层 PageContainer 已展示完整 description 时用于避免文案复读 */
  hint?: string;
  /** 外层已展示模块标题时隐藏卡片内「xxx即将上线」，避免双标题 */
  hideModuleHeading?: boolean;
  /** 可选能力预告胶囊列表 */
  capabilities?: readonly string[];
  /** 端别视觉风格：merchant 保留科技网格与 AI 入口；admin 减弱装饰，克制控制台风格 */
  variant?: 'merchant' | 'admin';
  homeLabel: string;
  onBackHome?: () => void;
}) {
  const displayDesc = props.hint ?? props.description;
  const isAdmin = props.variant === 'admin';

  return (
    <div
      role="status"
      className={
        isAdmin
          ? 'relative flex min-h-[360px] flex-col items-center justify-center overflow-hidden rounded-xl border border-hairline bg-surface px-6 py-12 text-center shadow-xs'
          : 'relative flex min-h-[400px] flex-col items-center justify-center overflow-hidden rounded-xl border border-outline/70 bg-surface px-6 py-14 text-center shadow-card'
      }
    >
      {isAdmin ? null : (
        <div className="pointer-events-none absolute inset-0 bg-tech-grid opacity-80" aria-hidden="true" />
      )}
      <div className="relative z-10 flex max-w-[520px] flex-col items-center">
        {isAdmin ? (
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-outline/70 bg-surface-subtle text-content-muted">
            <Clock className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
        ) : (
          <div className="mb-5 flex h-14 w-14 items-center justify-center rounded-xl ai-border shadow-card">
            <Sparkles className="h-6 w-6 text-brand" strokeWidth={1.75} aria-hidden="true" />
          </div>
        )}
        <div className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-outline/70 bg-surface px-2.5 py-0.5 text-label font-medium text-content-muted shadow-xs">
          <span
            className={isAdmin ? 'h-1.5 w-1.5 rounded-full bg-brand/70' : 'h-1.5 w-1.5 rounded-full bg-accent'}
            aria-hidden="true"
          />
          <span>能力接入中</span>
        </div>
        {props.hideModuleHeading ? (
          <span className="sr-only">{props.moduleName}即将上线</span>
        ) : (
          <h2 className="text-balance text-heading font-semibold tracking-tight text-content">{props.moduleName}即将上线</h2>
        )}
        <p className={props.hideModuleHeading ? 'max-w-[440px] text-body text-content-muted' : 'mt-2 max-w-[440px] text-body text-content-muted'}>{displayDesc}</p>
        {props.capabilities && props.capabilities.length > 0 ? (
          <ul
            aria-label="即将开放的能力"
            className="mt-5 flex flex-wrap items-center justify-center gap-2"
          >
            {props.capabilities.map((cap) => (
              <li
                key={cap}
                className="inline-flex items-center gap-1.5 rounded-full border border-outline/70 bg-canvas/80 px-3 py-1 text-label font-medium text-content-muted"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-brand/70" aria-hidden="true" />
                <span>{cap}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {props.onBackHome ? (
          <div className="mt-7">
            <Button type="button" variant={isAdmin ? 'primary' : 'ai'} size="md" onClick={props.onBackHome}>
              {isAdmin ? null : <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />}
              <span>返回{props.homeLabel}</span>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
