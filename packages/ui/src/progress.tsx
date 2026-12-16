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
