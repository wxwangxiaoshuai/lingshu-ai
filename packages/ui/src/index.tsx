import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Sparkles, X } from 'lucide-react';
import { Toaster, toast } from 'sonner';

export { toast };
export { BrandMark, BrandLogo, type BrandMarkProps, type BrandLogoProps } from './brand-logo.js';
export { Modal, Drawer } from './dialog.js';
export { Notification } from './notification.js';
export {
  FormField,
  TextInput,
  PhoneInput,
  SmsCodeInput,
  PasswordInput,
  SelectInput,
  UnderlineTabs,
  type TextInputProps,
  type PhoneInputProps,
  type SmsCodeInputProps,
  type PasswordInputProps,
  type SelectInputProps,
  type UnderlineTabItem,
} from './form-field.js';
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
export { AuthVisualShowcase, type AuthVisualShowcaseProps } from './auth-visual-showcase.js';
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

/** 飞书极简零紫色按钮：轻盈圆角、单视觉区块内最多 1 个 primary 按钮 */
export function FeishuButton(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'secondary' | 'danger';
    size?: 'sm' | 'md' | 'lg';
    loading?: boolean;
  },
) {
  const { variant = 'secondary', size = 'md', className = '', loading = false, disabled, children, ...rest } = props;
  const heightCls = {
    sm: 'h-control-sm px-3 text-label',
    md: 'h-control-md px-4 text-body',
    lg: 'h-control-lg px-5 text-body',
  }[size];
  const variantCls =
    variant === 'primary'
      ? 'bg-brand text-on-action hover:bg-brand-action active:bg-brand-strong shadow-xs'
      : variant === 'danger'
        ? 'bg-danger text-on-action hover:opacity-90'
        : 'border border-outline bg-surface text-content hover:bg-surface-subtle';

  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || rest['aria-busy']}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50 ${heightCls} ${variantCls} ${className}`}
    >
      <span className="grid place-items-center">
        <span className={loading ? 'opacity-0 [grid-area:1/1]' : '[grid-area:1/1]'}>{children}</span>
        {loading && (
          <span
            aria-hidden="true"
            className="size-3.5 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin [grid-area:1/1]"
          />
        )}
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

  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-label font-medium ${toneCls}`}>
      {props.children}
    </span>
  );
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

/** 飞书风悬浮轻盈福利/引导条（圆角内嵌卡片、微渐变冰蓝底、紧凑 CTA 胶囊，替代生硬通栏横幅） */
export function DismissibleNoticeBar(props: {
  badge?: string;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  dismissAriaLabel?: string;
  onDismiss: () => void;
}) {
  return (
    <div className="px-6 pt-3.5">
      <div
        role="status"
        className="mx-auto flex max-w-[1200px] items-center justify-between gap-3 rounded-xl border border-brand/15 bg-gradient-to-r from-surface-selected/90 via-surface to-surface-selected/50 px-4 py-2.5 shadow-card"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-brand/10 text-brand">
            <Sparkles className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </span>
          {props.badge ? (
            <span className="hidden shrink-0 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-semibold text-brand sm:inline-flex">
              {props.badge}
            </span>
          ) : null}
          <span className="truncate text-label font-medium text-content">{props.message}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {props.actionLabel && props.onAction ? (
            <button
              type="button"
              onClick={props.onAction}
              className="inline-flex h-7 items-center rounded-full bg-brand/10 px-3 text-label font-medium text-brand transition-colors hover:bg-brand hover:text-on-action"
            >
              {props.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            aria-label={props.dismissAriaLabel ?? '关闭提示'}
            onClick={props.onDismiss}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-content-muted transition-colors hover:bg-surface-hover hover:text-content"
          >
            <X className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

/** 飞书风 401/会话失效自动跳转过渡视图（免去用户手动点击确认，直接展示轻盈加载并跳转登录页） */
export function AuthRedirectingView(props: { message?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface px-6 text-center text-content"
    >
      <span
        aria-hidden="true"
        className="h-7 w-7 rounded-full border-2 border-brand/25 border-t-brand motion-safe:animate-spin"
      />
      <p className="text-body font-medium text-content">
        {props.message ?? '登录状态已过期或尚未登录，正在前往登录页…'}
      </p>
    </div>
  );
}

/** L1 顶部居中轻 Toast 宿主（飞书风语义配色：成功绿、信息蓝、警告琥珀、错误珊瑚红） */
export function AppToaster() {
  return (
    <>
      <Toaster
        position="top-center"
        offset={20}
        duration={2500}
        visibleToasts={3}
        richColors
        containerAriaLabel="消息提示"
      />
      <Toaster id="notification" position="top-right" richColors containerAriaLabel="操作通知" />
    </>
  );
}
