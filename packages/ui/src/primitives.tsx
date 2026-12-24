import { createElement, type ElementType, type HTMLAttributes, type ReactNode } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

/**
 * 语义原语：apps/* 不得直接写颜色 / 字阶 / 圆角 / 阴影类（门禁 U4），
 * 需要这些视觉属性时经由 Text / Heading / Surface / Divider / Icon 的语义 props 表达。
 */

const textVariants = cva('', {
  variants: {
    size: { label: 'text-label', body: 'text-body', section: 'text-section', heading: 'text-heading' },
    tone: {
      default: 'text-content',
      muted: 'text-content-muted',
      subtle: 'text-content-subtle',
      brand: 'text-brand',
      'brand-action': 'text-brand-action',
      success: 'text-success',
      warning: 'text-warning',
      danger: 'text-danger',
    },
    weight: { normal: 'font-normal', medium: 'font-medium', semibold: 'font-semibold' },
    mono: { true: 'num font-mono', false: '' },
    truncate: { true: 'truncate', false: '' },
  },
  defaultVariants: { mono: false, truncate: false },
});

export interface TextProps
  extends Omit<HTMLAttributes<HTMLElement>, 'color'>,
    VariantProps<typeof textVariants> {
  readonly as?: ElementType;
  readonly children?: ReactNode;
}

/** 文本：字阶 + 语义色 + 字重；`mono` 用于金额 / 积分等数字 */
export function Text({ as = 'span', size, tone, weight, mono, truncate, className, ...rest }: TextProps) {
  return createElement(as, { className: cn(textVariants({ size, tone, weight, mono, truncate }), className), ...rest });
}

const headingVariants = cva('font-semibold tracking-tight text-content', {
  variants: {
    size: {
      section: 'text-section',
      'viral-section': 'text-viral-section',
      heading: 'text-heading',
      metric: 'text-metric',
      'display-sm': 'text-display-sm',
      'display-md': 'text-display-md',
      'display-lg': 'text-display-lg',
    },
  },
  defaultVariants: { size: 'heading' },
});

export interface HeadingProps extends HTMLAttributes<HTMLHeadingElement>, VariantProps<typeof headingVariants> {
  readonly level?: 1 | 2 | 3 | 4;
}

/** 标题：语义层级 level 与视觉字阶 size 解耦 */
export function Heading({ level = 2, size, className, ...rest }: HeadingProps) {
  return createElement(`h${level}`, { className: cn(headingVariants({ size }), className), ...rest });
}

const surfaceVariants = cva('', {
  variants: {
    tone: {
      none: '',
      plain: 'bg-surface',
      subtle: 'bg-surface-subtle',
      selected: 'bg-surface-selected',
      warning: 'bg-warning-subtle',
      danger: 'bg-danger-subtle',
      success: 'bg-success-subtle',
      plan: 'bg-plan-card',
    },
    radius: { none: '', sm: 'rounded-sm', md: 'rounded-md', lg: 'rounded-lg', xl: 'rounded-xl', full: 'rounded-full' },
    border: {
      none: '',
      hairline: 'border border-hairline',
      outline: 'border border-surface/80 shadow-xs',
      'top-hairline': 'border-t border-hairline',
      'bottom-hairline': 'border-b border-hairline',
    },
    elevation: { none: '', card: 'shadow-card', overlay: 'shadow-overlay' },
    padding: { none: '', sm: 'p-3', md: 'p-4', lg: 'p-6' },
    divided: { true: 'divide-y divide-hairline', false: '' },
  },
  defaultVariants: { radius: 'none', border: 'none', elevation: 'none', padding: 'none', divided: false },
});

export interface SurfaceProps extends HTMLAttributes<HTMLElement>, VariantProps<typeof surfaceVariants> {
  readonly as?: ElementType;
}

/** 表面容器：底色、圆角、描边、阴影、内边距均来自 Token 档位 */
export function Surface({ as = 'div', tone, radius, border, elevation, padding, divided, className, ...rest }: SurfaceProps) {
  return createElement(as, {
    className: cn(surfaceVariants({ tone, radius, border, elevation, padding, divided }), className),
    ...rest,
  });
}

export interface DividerProps {
  readonly orientation?: 'horizontal' | 'vertical';
  readonly strong?: boolean;
  readonly className?: string;
}

/** 分隔线：装饰性，默认对读屏隐藏 */
export function Divider({ orientation = 'horizontal', strong, className }: DividerProps) {
  const color = strong ? 'bg-outline' : 'bg-hairline';
  const shape = orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px self-stretch';
  return <div role="presentation" aria-hidden="true" className={cn('shrink-0', shape, color, className)} />;
}

const iconVariants = cva('inline-flex shrink-0 items-center justify-center', {
  variants: {
    tone: {
      inherit: '',
      default: 'text-content',
      muted: 'text-content-muted',
      subtle: 'text-content-subtle',
      brand: 'text-brand',
      success: 'text-success',
      warning: 'text-warning',
      danger: 'text-danger',
    },
  },
  defaultVariants: { tone: 'inherit' },
});

export interface IconProps extends VariantProps<typeof iconVariants> {
  readonly children: ReactNode;
  readonly className?: string;
}

/** 图标着色容器：装饰性，对读屏隐藏 */
export function Icon({ tone, className, children }: IconProps) {
  return (
    <span aria-hidden="true" className={cn(iconVariants({ tone }), className)}>
      {children}
    </span>
  );
}

const linkVariants = cva('font-medium', {
  variants: {
    tone: { brand: 'text-brand', warning: 'text-warning', muted: 'text-content-muted' },
    underline: { hover: 'hover:underline', always: 'underline' },
    size: { label: 'text-label', body: '' },
  },
  defaultVariants: { tone: 'brand', underline: 'hover' },
});

/** 文字链接的语义样式类：供 react-router `Link` / `<a>` 复用，避免业务层直写颜色类 */
export function linkClassName(options: VariantProps<typeof linkVariants> & { readonly className?: string } = {}): string {
  return cn(linkVariants({ tone: options.tone, underline: options.underline, size: options.size }), options.className);
}

/** 次级导航项（设置子导航等胶囊 Tab 链接）的语义样式类 */
export function subNavItemClassName(active: boolean): string {
  return cn(
    'rounded-lg px-3 py-1.5 text-label font-medium transition-colors',
    active ? 'bg-surface-selected text-brand-action' : 'text-content-muted hover:bg-surface-hover hover:text-content',
  );
}
