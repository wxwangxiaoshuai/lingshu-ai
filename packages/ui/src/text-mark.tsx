import type { ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

/**
 * 段落内高亮词块变体：全量复用 tokens.css 既有语义变量（DR-02）
 */
const textMarkVariants = cva(
  'inline rounded-sm px-1 py-0.5 font-medium transition-colors duration-150',
  {
    variants: {
      tone: {
        danger: 'bg-danger-subtle text-danger border-b border-danger-border',
        warning: 'bg-warning-subtle text-warning border-b border-warning/40',
        brand: 'bg-surface-selected text-brand border-b border-brand',
      },
      interactive: {
        true: 'cursor-pointer hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1',
        false: '',
      },
      active: {
        true: 'ring-2 ring-focus ring-offset-1',
        false: '',
      },
    },
    defaultVariants: {
      tone: 'warning',
      interactive: false,
      active: false,
    },
  },
);

export interface TextMarkProps extends VariantProps<typeof textMarkVariants> {
  readonly tone: 'danger' | 'warning' | 'brand';
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly children: ReactNode;
  readonly title?: string;
  readonly className?: string;
}

/**
 * 文本段落内可交互高亮标注原语（如合规检测按 start/end 精准高亮敏感词）。
 * 传入 onClick 时渲染语义化 <button type="button" aria-pressed={active}>，否则渲染 <mark>。
 */
export function TextMark({
  tone,
  active = false,
  onClick,
  children,
  title,
  className,
}: TextMarkProps) {
  const classes = cn(
    textMarkVariants({ tone, interactive: Boolean(onClick), active }),
    className,
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        title={title}
        className={classes}
      >
        {children}
      </button>
    );
  }
  return (
    <mark title={title} className={classes}>
      {children}
    </mark>
  );
}
