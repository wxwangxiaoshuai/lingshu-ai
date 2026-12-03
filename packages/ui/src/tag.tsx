import type { ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

/** 多彩语义标签：7 色 + 灰；文字一律用加深后的 `-fg`，浅底用 `-bg`，保证 ≥ 4.5:1 */
export const tagVariants = cva('inline-flex items-center gap-1 rounded-xs font-medium leading-tight whitespace-nowrap', {
  variants: {
    tone: {
      blue: 'bg-hue-blue-bg text-hue-blue-fg',
      wathet: 'bg-hue-wathet-bg text-hue-wathet-fg',
      turquoise: 'bg-hue-turquoise-bg text-hue-turquoise-fg',
      green: 'bg-hue-green-bg text-hue-green-fg',
      yellow: 'bg-hue-yellow-bg text-hue-yellow-fg',
      orange: 'bg-hue-orange-bg text-hue-orange-fg',
      red: 'bg-hue-red-bg text-hue-red-fg',
      gray: 'bg-surface-subtle text-content-muted',
    },
    size: {
      sm: 'px-1.5 py-0.5 text-label',
      md: 'px-2 py-1 text-label',
    },
  },
  defaultVariants: { tone: 'gray', size: 'sm' },
});

export type TagTone = NonNullable<VariantProps<typeof tagVariants>['tone']>;

export interface TagProps extends VariantProps<typeof tagVariants> {
  readonly children: ReactNode;
  readonly className?: string;
  /** 前置圆点（状态含义用点 + 文字表达，不单靠颜色） */
  readonly dot?: boolean;
}

export function Tag({ tone, size, dot = false, className, children }: TagProps) {
  return (
    <span className={cn(tagVariants({ tone, size }), className)}>
      {dot ? <span aria-hidden="true" className="size-1.5 rounded-full bg-current" /> : null}
      {children}
    </span>
  );
}

/** 灵枢语义状态胶囊（保留 998 旧 API，内部委托 Tag；tone 已扩展到 7 色 + gray） */
export function StatusBadge({ tone = 'gray', children }: { tone?: TagTone; children: ReactNode }) {
  return <Tag tone={tone}>{children}</Tag>;
}
