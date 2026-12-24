import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

export const cardVariants = cva('rounded-lg border border-hairline bg-surface shadow-xs', {
  variants: {
    padding: { none: '', sm: 'p-3', md: 'p-5', lg: 'p-6' },
    interactive: {
      false: '',
      true: 'transition-[border-color,box-shadow] duration-fast hover:border-brand/35 hover:shadow-card',
    },
  },
  defaultVariants: { padding: 'md', interactive: false },
});

export interface CardProps extends VariantProps<typeof cardVariants> {
  readonly children: ReactNode;
  readonly className?: string;
}

/** 1px 极轻描边卡片容器（`interactive` 时悬停升一级阴影） */
export function Card({ children, className, padding, interactive }: CardProps) {
  return <div className={cn(cardVariants({ padding, interactive }), className)}>{children}</div>;
}

/** 轻盈指标胶囊（KPI 数字强制等宽数字；传 onClick 时渲染为语义 button 支持键盘与焦点环） */
export function MetricCapsule(props: {
  label: string;
  value: string;
  subText?: string;
  highlight?: boolean;
  active?: boolean;
  onClick?: () => void;
  /** 左侧图形，如提及率环形进度 */
  visual?: ReactNode;
  /** 卡片内入口；仅在未传 onClick 时渲染，避免按钮套按钮 */
  action?: ReactNode;
}) {
  const { highlight, active, onClick } = props;
  const baseCls = cn(
    'rounded-md border p-4 text-left',
    props.visual ? 'flex items-center gap-3' : 'space-y-1',
    highlight || active ? 'border-brand/30 bg-surface-selected' : 'border-hairline bg-surface',
    onClick && 'w-full cursor-pointer transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40',
  );
  const body = (
    <div className={cn('min-w-0', props.visual ? 'flex-1 space-y-1' : 'space-y-1')}>
      <div className={cn('text-label', highlight || active ? 'text-brand-action' : 'text-content-muted')}>
        {props.label}
      </div>
      <div className={cn('num text-metric font-semibold', highlight || active ? 'text-brand-action' : 'text-content')}>
        {props.value}
      </div>
      {props.subText ? <div className="text-label text-content-subtle">{props.subText}</div> : null}
      {!onClick && props.action ? <div className="pt-1">{props.action}</div> : null}
    </div>
  );
  const content = (
    <>
      {props.visual}
      {body}
    </>
  );
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-pressed={active} className={baseCls}>
        {content}
      </button>
    );
  }
  return <div className={baseCls}>{content}</div>;
}

const HUE_ICON_CLS = {
  blue: 'bg-hue-blue-bg text-hue-blue-fg',
  wathet: 'bg-hue-wathet-bg text-hue-wathet-fg',
  turquoise: 'bg-hue-turquoise-bg text-hue-turquoise-fg',
  green: 'bg-hue-green-bg text-hue-green-fg',
  orange: 'bg-hue-orange-bg text-hue-orange-fg',
  red: 'bg-hue-red-bg text-hue-red-fg',
} as const;

export interface StatCardProps {
  readonly label: string;
  readonly value: string;
  readonly icon?: ReactNode;
  readonly hue?: keyof typeof HUE_ICON_CLS;
  /** 环比文案（如 +12%）；undefined 时显示占位「—」，不编造数据 */
  readonly delta?: string;
  readonly deltaDirection?: 'up' | 'down';
  /** 无数据时的占位说明（悬停提示），默认「数据接入中」 */
  readonly deltaHint?: string;
}

/** KPI 统计卡：多彩图标块 + 等宽大数字 + 环比（无接口时显示 —） */
export function StatCard({ label, value, icon, hue = 'blue', delta, deltaDirection = 'up', deltaHint = '数据接入中' }: StatCardProps) {
  const DeltaIcon = deltaDirection === 'down' ? ArrowDownRight : ArrowUpRight;
  return (
    <Card interactive>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1.5">
          <div className="text-label text-content-muted">{label}</div>
          <div className="num text-metric font-semibold text-content">{value}</div>
        </div>
        {icon ? (
          <span aria-hidden="true" className={cn('inline-flex size-9 shrink-0 items-center justify-center rounded-md', HUE_ICON_CLS[hue])}>
            {icon}
          </span>
        ) : null}
      </div>
      <div className="mt-3 text-label">
        {delta ? (
          <span className={cn('num inline-flex items-center gap-0.5 font-medium', deltaDirection === 'down' ? 'text-danger' : 'text-success')}>
            <DeltaIcon className="size-3.5" strokeWidth={2} aria-hidden="true" />
            {delta}
          </span>
        ) : (
          <span className="text-content-subtle" title={deltaHint}>
            —
          </span>
        )}
      </div>
    </Card>
  );
}
