import type { ReactNode } from 'react';

export interface BrandMarkProps {
  size?: 'sm' | 'md' | 'lg';
  src?: string;
}

const MARK_SIZE = {
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-9 w-9 rounded-xl',
  lg: 'h-12 w-12 rounded-xl',
} as const;

/** 灵枢 AI 官方品牌图标（使用仓库真源 assets/lingshu-logo.jpg） */
export function BrandMark(props: BrandMarkProps) {
  const boxCls = MARK_SIZE[props.size ?? 'sm'];
  const src = props.src ?? '/lingshu-logo.jpg';

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden bg-surface ${boxCls}`}
      aria-hidden="true"
    >
      <img
        src={src}
        alt=""
        className="h-full w-full scale-150 object-contain"
        decoding="async"
      />
    </span>
  );
}

export interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
  src?: string;
  showSubtitle?: boolean;
  badge?: ReactNode;
}

/** 灵枢 AI 完整品牌组合（官方 Logo + 灵枢 AI / LingShu AI 双行字标 + 可选端标签） */
export function BrandLogo(props: BrandLogoProps) {
  const size = props.size ?? 'sm';
  const showSubtitle = props.showSubtitle ?? true;
  const titleCls =
    size === 'lg'
      ? 'text-heading font-semibold tracking-tight text-content leading-tight'
      : 'text-body font-semibold tracking-tight text-content leading-tight';

  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      <BrandMark size={size} src={props.src} />
      <span className="flex min-w-0 flex-col">
        <span className={`truncate ${titleCls}`}>灵枢 AI</span>
        {showSubtitle ? (
          <span className="truncate text-[11px] font-medium leading-tight tracking-wider text-brand">
            LingShu AI
          </span>
        ) : null}
      </span>
      {props.badge ? <span className="ml-0.5 shrink-0">{props.badge}</span> : null}
    </span>
  );
}
