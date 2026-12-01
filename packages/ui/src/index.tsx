import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Toaster, toast } from 'sonner';

export { toast };
export { BrandMark, BrandLogo, type BrandMarkProps, type BrandLogoProps } from './brand-logo.js';
export { Modal, Drawer } from './dialog.js';
export { Notification } from './notification.js';
export { FormField, TextInput, PasswordInput } from './form-field.js';
export { LightTable, InlineCallout, A2UISurface, StepRail, type StepRailItem } from './surfaces.js';
export { TooltipProvider, Tooltip, Popover } from './overlays.js';
export {
  AppShell,
  PageContainer,
  type AppShellNavGroup,
  type AppShellNavItem,
  type AppShellProps,
  type PageContainerProps,
} from './app-shell.js';
export { AuthLayout, type AuthLayoutProps } from './auth-layout.js';
export {
  PageSkeleton,
  EmptyState,
  ComingSoonState,
  type PageSkeletonVariant,
} from './state-views.js';
export {
  ErrorPage,
  type ErrorPageProps,
  type ErrorPageVariant,
} from './error-page.js';
export { AppErrorBoundary, type AppErrorBoundaryProps } from './error-boundary.js';

/** 飞书极简零紫色按钮：单视觉区块内最多 1 个 primary 按钮 */
export function FeishuButton(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'secondary' | 'danger';
    size?: 'sm' | 'md' | 'lg';
    loading?: boolean;
  },
) {
  const { variant = 'secondary', size = 'md', className = '', loading = false, disabled, children, ...rest } = props;
  const heightCls = { sm: 'h-control-sm px-3 text-label', md: 'h-control-md px-4 text-label', lg: 'h-control-lg px-4 text-body' }[size];
  const variantCls =
    variant === 'primary'
      ? 'bg-brand-action text-on-action hover:bg-brand-strong'
      : variant === 'danger'
        ? 'bg-danger text-on-action hover:opacity-90'
        : 'bg-surface-subtle text-content hover:bg-surface-hover';

  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || rest['aria-busy']}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-colors disabled:opacity-50 ${heightCls} ${variantCls} ${className}`}
    >
      <span className="grid place-items-center">
        <span className={loading ? 'opacity-0 [grid-area:1/1]' : '[grid-area:1/1]'}>{children}</span>
        {loading && <span aria-hidden="true" className="size-3 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin [grid-area:1/1]" />}
      </span>
    </button>
  );
}

/** 飞书风语义状态胶囊 */
export function StatusBadge(props: {
  tone?: 'blue' | 'green' | 'orange' | 'red' | 'gray';
  children: ReactNode;
}) {
  const toneCls = {
    blue: 'bg-surface-selected text-brand-action',
    green: 'bg-success-subtle text-success',
    orange: 'bg-warning-subtle text-warning',
    red: 'bg-danger-subtle text-danger',
    gray: 'bg-surface-subtle text-content-muted',
  }[props.tone ?? 'gray'];

  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-label font-medium ${toneCls}`}>{props.children}</span>;
}

/** 轻盈指标胶囊（KPI 数字强制等宽字体 font-mono） */
export function MetricCapsule(props: {
  label: string;
  value: string;
  subText?: string;
  highlight?: boolean;
}) {
  return (
    <div className={`rounded-2xl p-4 space-y-1 ${props.highlight ? 'bg-surface-selected' : 'bg-surface-subtle'}`}>
      <div className={`text-label ${props.highlight ? 'text-brand-action' : 'text-content-muted'}`}>{props.label}</div>
      <div className={`text-metric font-semibold font-mono ${props.highlight ? 'text-brand-action' : 'text-content'}`}>{props.value}</div>
      {props.subText ? <div className="text-label text-content-muted">{props.subText}</div> : null}
    </div>
  );
}

/** 飞书 1px 极轻描边卡片容器 */
export function LarkCard(props: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-outline bg-surface p-5 ${props.className ?? ''}`}>{props.children}</div>;
}

/** L3 系统级顶部单行告警横幅 */
export function TopBanner(props: { tone: 'warn' | 'error'; message: string; action?: ReactNode }) {
  const cls = props.tone === 'error' ? 'bg-danger-subtle text-danger' : 'bg-warning-subtle text-warning';
  return (
    <div className={`flex min-h-10 flex-wrap items-center gap-2 py-2 justify-between px-6 text-label font-medium ${cls}`}>
      <span>{props.message}</span>
      {props.action}
    </div>
  );
}

/** L1 顶部居中轻 Toast 宿主（锚定飞书规范，不遮挡底部输入区） */
export function AppToaster() {
  return (
    <>
      <Toaster position="top-center" offset={24} duration={2500} visibleToasts={3} containerAriaLabel="消息提示" />
      <Toaster id="notification" position="top-right" containerAriaLabel="操作通知" />
    </>
  );
}
