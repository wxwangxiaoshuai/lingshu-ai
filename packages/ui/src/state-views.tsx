import { useId, type ReactNode } from 'react';
import { Clock, Inbox, Sparkles, Star } from 'lucide-react';
import { BrandMark } from './brand-logo.js';
import { Button } from './button.js';
import { FeedbackArt, type FeedbackArtTone } from './feedback-art.js';

export interface AppLoadingViewProps {
  /** 加载状态主文案，默认「正在加载…」 */
  message?: string;
  /** 可选轻提示副文案 */
  hint?: string;
  /** 是否铺满视口并附带中心极淡蓝青极光，默认 true；内嵌区域时传 false */
  fullscreen?: boolean;
  /** 尺寸档位：md 用于整页，sm 用于局部面板或弹窗 */
  size?: 'sm' | 'md';
}

/** 全站轻盈品牌加载视图：飞燕徽标在极细蓝青光环中微浮，替代生硬白底纯文字。 */
export function AppLoadingView(props: AppLoadingViewProps) {
  const uid = useId().replace(/:/g, '');
  const fullscreen = props.fullscreen ?? true;
  const compact = props.size === 'sm';
  const orbClass = compact ? 'h-10 w-10' : 'h-16 w-16';
  const markSize = compact ? 18 : 30;
  const strokeWidth = compact ? 2.2 : 2;
  const message = props.message ?? '正在加载…';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={
        fullscreen
          ? 'app-loading-stage flex min-h-screen flex-col items-center justify-center gap-4 px-6 text-center'
          : 'flex min-h-[168px] flex-col items-center justify-center gap-3 px-4 py-8 text-center'
      }
    >
      <div className={`app-loading-orb ${orbClass}`} aria-hidden="true">
        <span className="app-loading-aura" />
        <svg viewBox="0 0 64 64" fill="none" className="app-loading-ring">
          <defs>
            <linearGradient id={`${uid}-arc`} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="var(--ref-blue-600)" />
              <stop offset="60%" stopColor="var(--brand-sky)" />
              <stop offset="100%" stopColor="var(--ref-teal-500)" stopOpacity="0.15" />
            </linearGradient>
          </defs>
          <circle
            cx="32"
            cy="32"
            r="28"
            stroke="var(--ref-blue-100)"
            strokeWidth={strokeWidth}
          />
          <circle
            cx="32"
            cy="32"
            r="28"
            stroke={`url(#${uid}-arc)`}
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeDasharray="64 116"
          />
        </svg>
        <span className="app-loading-mark">
          <BrandMark size={markSize} title="" />
        </span>
      </div>
      <div className="space-y-1">
        <p className={compact ? 'text-label font-medium text-content-muted' : 'text-body font-medium text-content-muted'}>
          {message}
        </p>
        {props.hint ? (
          <p className="text-label text-content-subtle">{props.hint}</p>
        ) : null}
      </div>
    </div>
  );
}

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
              <div key={i} className="space-y-2 rounded-md bg-surface-subtle p-4">
                <div className="feedback-skeleton-bar w-20" />
                <div className="feedback-skeleton-bar h-[25px] w-24" />
                <div className="feedback-skeleton-bar w-28" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-lg border border-hairline bg-surface p-5 shadow-xs">
            <div className="feedback-skeleton-bar w-36" />
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="grid grid-cols-[2fr_.8fr_.7fr_1fr] gap-6 border-b border-hairline py-4 last:border-0">
                <div className="feedback-skeleton-bar h-[25px] w-[86%]" />
                <div className="feedback-skeleton-bar" />
                <div className="feedback-skeleton-bar" />
                <div className="feedback-skeleton-bar" />
              </div>
            ))}
          </div>
        </>
      ) : variant === 'table' ? (
        <div className="space-y-0 rounded-lg border border-hairline bg-surface p-2 shadow-xs" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="grid grid-cols-[2fr_.8fr_.7fr_1fr] items-center gap-6 border-b border-hairline px-2.5 py-6 last:border-0"
            >
              <div className="feedback-skeleton-bar h-[25px] w-[86%]" />
              <div className="feedback-skeleton-bar" />
              <div className="feedback-skeleton-bar" />
              <div className="feedback-skeleton-bar" />
            </div>
          ))}
        </div>
      ) : variant === 'workbench' ? (
        <div className="mx-auto max-w-[760px] space-y-5 py-8">
          <div className="feedback-skeleton-bar mx-auto h-7 w-48" />
          <div className="feedback-skeleton-bar mx-auto w-72" />
          <div className="h-28 w-full rounded-lg border border-hairline bg-surface shadow-xs" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-20 rounded-lg bg-surface-subtle" />
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-4 rounded-lg border border-hairline bg-surface p-6 shadow-xs">
          <div className="feedback-skeleton-bar h-5 w-44" />
          <div className="feedback-skeleton-bar w-72" />
          <div className="h-32 w-full rounded-md bg-surface-subtle/70" />
        </div>
      )}
    </div>
  );
}

export function EmptyState(props: {
  icon?: ReactNode;
  tone?: FeedbackArtTone;
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  action?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex min-h-[248px] flex-col items-center justify-center px-6 py-12 text-center"
    >
      <FeedbackArt
        tone={props.tone}
        icon={props.icon ?? <Inbox className="size-5" strokeWidth={1.65} />}
      />
      <h2 className="mt-4 text-body font-semibold tracking-tight text-content">{props.title}</h2>
      {props.description ? (
        <p className="mt-1.5 max-w-[360px] text-label leading-relaxed text-content-muted">{props.description}</p>
      ) : null}
      {props.action ? (
        <div className="mt-5">{props.action}</div>
      ) : props.actionLabel && props.onAction ? (
        <div className="mt-5">
          <Button type="button" variant="primary" size="sm" onClick={props.onAction}>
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
  /** 端别视觉风格：merchant 对齐 feedback 插画；admin 克制控制台风格 */
  variant?: 'merchant' | 'admin';
  homeLabel: string;
  onBackHome?: () => void;
}) {
  const displayDesc = props.hint ?? props.description;
  const isAdmin = props.variant === 'admin';

  if (isAdmin) {
    return (
      <div
        role="status"
        className="relative flex min-h-[360px] flex-col items-center justify-center overflow-hidden rounded-xl border border-hairline bg-surface px-6 py-12 text-center shadow-xs"
      >
        <div className="relative z-10 flex max-w-[520px] flex-col items-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-lg border border-outline/70 bg-surface-subtle text-content-muted">
            <Clock className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="mb-2.5 inline-flex items-center gap-1.5 rounded-full border border-outline/70 bg-surface px-2.5 py-0.5 text-label font-medium text-content-muted shadow-xs">
            <span className="h-1.5 w-1.5 rounded-full bg-brand/70" aria-hidden="true" />
            <span>能力接入中</span>
          </div>
          {props.hideModuleHeading ? (
            <span className="sr-only">{props.moduleName}即将上线</span>
          ) : (
            <h2 className="text-balance text-heading font-semibold tracking-tight text-content">
              {props.moduleName}即将上线
            </h2>
          )}
          <p className={props.hideModuleHeading ? 'max-w-[440px] text-body text-content-muted' : 'mt-2 max-w-[440px] text-body text-content-muted'}>
            {displayDesc}
          </p>
          {props.capabilities && props.capabilities.length > 0 ? (
            <CapabilityCaps items={props.capabilities} />
          ) : null}
          {props.onBackHome ? (
            <div className="mt-7">
              <Button type="button" variant="primary" size="md" onClick={props.onBackHome}>
                <span>返回 {props.homeLabel}</span>
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="flex min-h-[320px] flex-col items-center justify-center px-3 py-9 text-center"
    >
      <FeedbackArt icon={<Star className="h-5 w-5" strokeWidth={1.6} aria-hidden="true" />} />
      {props.hideModuleHeading ? (
        <span className="sr-only">{props.moduleName}即将上线</span>
      ) : (
        <h2 className="mt-3 text-section font-semibold text-content">{props.moduleName}即将上线</h2>
      )}
      <p className="mt-1.5 max-w-[360px] text-body leading-relaxed text-content-muted">{displayDesc}</p>
      {props.capabilities && props.capabilities.length > 0 ? (
        <CapabilityCaps items={props.capabilities} />
      ) : null}
      {props.onBackHome ? (
        <div className="mt-5">
          <Button type="button" variant="ai" size="md" onClick={props.onBackHome}>
            <Sparkles className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
            <span>返回 {props.homeLabel}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CapabilityCaps(props: { readonly items: readonly string[] }) {
  return (
    <ul aria-label="即将开放的能力" className="mt-4 flex max-w-[440px] flex-wrap items-center justify-center gap-2">
      {props.items.map((cap) => (
        <li key={cap} className="feedback-cap-chip">
          {cap}
        </li>
      ))}
    </ul>
  );
}
