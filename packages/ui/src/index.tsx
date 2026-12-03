import type { ReactNode } from 'react';
import { Sparkles, X } from 'lucide-react';
import { Toaster, toast } from 'sonner';

export { toast };
export { cn } from './utils/cn.js';
export { Button, buttonVariants, type ButtonProps } from './button.js';
export { Textarea, type TextareaProps } from './textarea.js';
export { SelectInput, type SelectInputProps, type SelectOption } from './select.js';
export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  type DropdownMenuItemProps,
} from './dropdown-menu.js';
export { BrandMark, BrandLogo, type BrandMarkProps, type BrandLogoProps } from './brand-logo.js';
export { Modal, Drawer } from './dialog.js';
export { Notification } from './notification.js';
export {
  FormField,
  TextInput,
  PhoneInput,
  SmsCodeInput,
  PasswordInput,
  UnderlineTabs,
  type TextInputProps,
  type PhoneInputProps,
  type SmsCodeInputProps,
  type PasswordInputProps,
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

/** 灵枢语义状态胶囊 */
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
    <span className={`inline-flex items-center rounded-xs px-2 py-0.5 text-label font-medium leading-tight ${toneCls}`}>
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
    <div className={`space-y-1 rounded-md p-4 ${props.highlight ? 'bg-surface-selected' : 'bg-surface-subtle'}`}>
      <div className={`text-label ${props.highlight ? 'text-brand-action' : 'text-content-muted'}`}>{props.label}</div>
      <div className={`font-mono text-metric font-semibold tabular-nums ${props.highlight ? 'text-brand-action' : 'text-content'}`}>{props.value}</div>
      {props.subText ? <div className="text-label text-content-subtle">{props.subText}</div> : null}
    </div>
  );
}

/** 灵枢 1px 极轻描边卡片容器 */
export function Card(props: { children: ReactNode; className?: string }) {
  return <div className={`rounded-lg border border-outline bg-surface p-5 ${props.className ?? ''}`}>{props.children}</div>;
}

/** L3 系统级顶部单行告警横幅（紧贴主画布顶缘） */
export function TopBanner(props: { tone: 'warn' | 'error'; message: string; action?: ReactNode }) {
  const cls = props.tone === 'error' ? 'bg-danger-subtle text-danger' : 'bg-warning-subtle text-warning';
  return (
    <div className={`flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-hairline px-6 py-2 text-label font-medium ${cls}`}>
      <span>{props.message}</span>
      {props.action}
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
            <span className="hidden shrink-0 rounded-xs bg-brand/10 px-1.5 py-0.5 text-[11px] font-medium text-brand sm:inline-flex">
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

/** 灵枢 401/会话失效自动跳转过渡视图（免去用户手动点击确认，直接展示轻盈加载并跳转登录页） */
export function AuthRedirectingView(props: { message?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-surface px-6 text-center text-content"
    >
      <span
        aria-hidden="true"
        className="h-6 w-6 rounded-full border-2 border-brand/20 border-t-brand motion-safe:animate-spin"
      />
      <p className="text-body font-medium text-content-muted">
        {props.message ?? '登录状态已过期或尚未登录，正在前往登录页…'}
      </p>
    </div>
  );
}

/** L1 顶部居中白底胶囊轻 Toast 宿主（移除 richColors 避免彩底冲突，仅图标呈现语义色） */
export function AppToaster() {
  return (
    <>
      <Toaster
        position="top-center"
        offset={20}
        duration={2500}
        visibleToasts={3}
        containerAriaLabel="消息提示"
      />
      <Toaster id="notification" position="top-right" containerAriaLabel="操作通知" />
    </>
  );
}
