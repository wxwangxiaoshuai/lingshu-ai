import type { ReactNode } from 'react';
import { cn } from './utils/cn.js';

export interface ScrollAreaProps {
  readonly children: ReactNode;
  readonly orientation?: 'vertical' | 'horizontal' | 'both';
  readonly maxHeight?: string | number;
  readonly ariaLabel?: string;
  readonly className?: string;
}

/** L2 语义滚动容器：支持键盘焦点滚动与细滚动条视觉约束 */
export function ScrollArea({
  children,
  orientation = 'vertical',
  maxHeight,
  ariaLabel,
  className,
}: ScrollAreaProps) {
  const overflowClass =
    orientation === 'horizontal'
      ? 'overflow-x-auto overflow-y-hidden'
      : orientation === 'both'
        ? 'overflow-auto'
        : 'overflow-y-auto overflow-x-hidden';

  return (
    <div
      tabIndex={0}
      role={ariaLabel ? 'region' : undefined}
      aria-label={ariaLabel}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
      className={cn(
        overflowClass,
        'modal-scroll overscroll-contain focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus/30 rounded-md',
        className,
      )}
    >
      {children}
    </div>
  );
}
