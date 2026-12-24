import * as ProgressPrimitive from '@radix-ui/react-progress';
import { cn } from './utils/cn.js';

export interface ProgressProps {
  /** 0–100；undefined 表示不确定进度 */
  readonly value?: number;
  readonly tone?: 'brand' | 'success' | 'warning' | 'danger';
  readonly 'aria-label': string;
  readonly className?: string;
}

const TONE_CLS = {
  brand: 'bg-meter-brand',
  success: 'bg-hue-green',
  warning: 'bg-hue-orange',
  danger: 'bg-hue-red',
} as const;

export interface ProgressRingProps {
  /** 0–100；undefined 表示尚无有效结果，只画空轨道 */
  readonly value?: number;
  readonly size?: number;
  readonly 'aria-label': string;
  readonly className?: string;
}

/** 环形进度：用于提及率等单一占比，中心数字由调用方另行展示 */
export function ProgressRing({ value, size = 72, className, ...rest }: ProgressRingProps) {
  const clamped = value === undefined ? 0 : Math.min(100, Math.max(0, value));
  return (
    <svg
      role="img"
      aria-label={rest['aria-label']}
      viewBox="0 0 110 110"
      width={size}
      height={size}
      className={cn('shrink-0', className)}
    >
      <circle cx="55" cy="55" r="47" fill="none" stroke="var(--color-surface-subtle)" strokeWidth="9" />
      <circle
        cx="55"
        cy="55"
        r="47"
        fill="none"
        stroke="var(--color-brand)"
        strokeWidth="9"
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${clamped} 100`}
        transform="rotate(-90 55 55)"
      />
    </svg>
  );
}

/** 线性进度条：6px 轨道，宽度过渡 300ms；减少动态效果时即时到位 */
export function Progress({ value, tone = 'brand', className, ...rest }: ProgressProps) {
  const clamped = value === undefined ? undefined : Math.min(100, Math.max(0, value));
  return (
    <ProgressPrimitive.Root
      value={clamped ?? null}
      aria-label={rest['aria-label']}
      className={cn('relative h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle', className)}
    >
      <ProgressPrimitive.Indicator
        className={cn(
          'h-full rounded-full transition-[width] duration-slow ease-standard motion-reduce:transition-none',
          TONE_CLS[tone],
          clamped === undefined && 'w-1/3 motion-safe:animate-pulse',
        )}
        style={clamped === undefined ? undefined : { width: `${clamped}%` }}
      />
    </ProgressPrimitive.Root>
  );
}
