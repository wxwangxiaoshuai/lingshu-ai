import type { ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from './utils/cn.js';

const appIconVariants = cva('inline-flex shrink-0 items-center justify-center', {
  variants: {
    hue: {
      blue: 'bg-hue-blue-bg text-hue-blue-fg',
      wathet: 'bg-hue-wathet-bg text-hue-wathet-fg',
      turquoise: 'bg-hue-turquoise-bg text-hue-turquoise-fg',
      green: 'bg-hue-green-bg text-hue-green-fg',
      yellow: 'bg-hue-yellow-bg text-hue-yellow-fg',
      orange: 'bg-hue-orange-bg text-hue-orange-fg',
      red: 'bg-hue-red-bg text-hue-red-fg',
    },
    size: { sm: 'size-6 rounded-xs', md: 'size-8 rounded-sm', lg: 'size-10 rounded-md' },
  },
  defaultVariants: { hue: 'blue', size: 'md' },
});

export type AppIconHue = 'blue' | 'wathet' | 'turquoise' | 'green' | 'yellow' | 'orange' | 'red';

/** 多彩图标块：浅底 + 加深图标色，用于导航、块头与统计卡（装饰性，默认对读屏隐藏） */
export function AppIcon({ hue, size, className, children }: { hue?: AppIconHue; size?: 'sm' | 'md' | 'lg'; className?: string; children: ReactNode }) {
  return (
    <span aria-hidden="true" className={cn(appIconVariants({ hue, size }), className)}>
      {children}
    </span>
  );
}
