import { useId, type ReactNode, type SVGProps } from 'react';

export type BrandMarkVariant = 'color' | 'dark' | 'mono';
export type BrandSizePreset = 'sm' | 'md' | 'lg';

export interface BrandMarkProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height' | 'viewBox' | 'children'> {
  /** 预设档位或像素值（16/24/32/48 或自定义） */
  size?: BrandSizePreset | number;
  /** color：浅色底；dark：深色底；mono：单色（随 currentColor） */
  variant?: BrandMarkVariant;
  /** 无障碍名称；传空字符串视为纯装饰（aria-hidden） */
  title?: string;
}

const SIZE_PX: Record<BrandSizePreset, number> = { sm: 32, md: 36, lg: 48 };

/** 枢纽三叶的单片花瓣路径，三片按 0/120/240° 绕中心 (24,24) 旋转 */
const PETAL =
  'M24 24C18.5 18 19.5 8.5 27.5 5C31.5 3.3 36.5 4.5 38.6 7.8C41 11.6 39 17 34.5 19.8C31.2 21.9 27.4 23 24 24Z';
const ROTATIONS = [0, 120, 240] as const;
const PETAL_KEYS = ['a', 'b', 'c'] as const;

/** 渐变端点全部来自 tokens.css 的 --brand-petal-*，组件内不出现十六进制 */
function petalStops(variant: Exclude<BrandMarkVariant, 'mono'>, key: (typeof PETAL_KEYS)[number]) {
  const prefix = variant === 'dark' ? '--brand-petal-dark' : '--brand-petal';
  return [`var(${prefix}-${key}1)`, `var(${prefix}-${key}2)`] as const;
}

function resolveSize(size: BrandMarkProps['size']): number {
  if (typeof size === 'number') return size;
  return SIZE_PX[size ?? 'sm'];
}

/**
 * 灵枢 AI 品牌标志「枢纽三叶」（内联 SVG，无外部图片请求）。
 * 使用 useId 生成渐变 id，避免同页多实例 / 多变体时 id 冲突导致渐变串色。
 */
export function BrandMark({ size, variant = 'color', title = '灵枢 AI', ...rest }: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const px = resolveSize(size);
  const decorative = title === '';
  const a11y = decorative ? { 'aria-hidden': true as const } : { role: 'img' as const, 'aria-label': title };

  return (
    <svg viewBox="0 0 48 48" width={px} height={px} focusable="false" className="shrink-0" {...a11y} {...rest}>
      {variant === 'mono' ? <MonoPetals /> : <ColorPetals uid={uid} variant={variant} />}
    </svg>
  );
}

function MonoPetals() {
  const opacities = [1, 0.72, 0.46] as const;
  return (
    <g fill="currentColor">
      {ROTATIONS.map((deg, i) => (
        <path key={deg} d={PETAL} opacity={opacities[i]} transform={`rotate(${deg} 24 24)`} />
      ))}
    </g>
  );
}

function ColorPetals({ uid, variant }: { uid: string; variant: Exclude<BrandMarkVariant, 'mono'> }) {
  return (
    <>
      <defs>
        {PETAL_KEYS.map((key) => {
          const [from, to] = petalStops(variant, key);
          return (
            <linearGradient key={key} id={`${uid}-${key}`} gradientUnits="userSpaceOnUse" x1="24" y1="24" x2="37" y2="8">
              <stop offset="0" style={{ stopColor: from }} />
              <stop offset="1" style={{ stopColor: to }} />
            </linearGradient>
          );
        })}
        {/* 高光层：由枢点向外渐显的白色，增加纵深 */}
        <linearGradient id={`${uid}-s`} gradientUnits="userSpaceOnUse" x1="24" y1="24" x2="37" y2="8">
          <stop offset="0" style={{ stopColor: 'var(--brand-hub)', stopOpacity: 0 }} />
          <stop offset="1" style={{ stopColor: 'var(--brand-hub)', stopOpacity: 0.35 }} />
        </linearGradient>
      </defs>
      {ROTATIONS.map((deg, i) => (
        <g key={deg} transform={`rotate(${deg} 24 24)`}>
          <path d={PETAL} fill={`url(#${uid}-${PETAL_KEYS[i]})`} />
          <path d={PETAL} fill={`url(#${uid}-s)`} />
        </g>
      ))}
      <circle cx="24" cy="24" r="2.4" style={{ fill: 'var(--brand-hub)' }} />
    </>
  );
}

export interface BrandLogoProps {
  size?: BrandSizePreset;
  variant?: BrandMarkVariant;
  showSubtitle?: boolean;
  badge?: ReactNode;
}

/** 横版组合标：标志 +「灵枢 AI」+「LINGSHU AI」 + 可选端标签 */
export function BrandLogo({ size = 'sm', variant = 'color', showSubtitle = true, badge }: BrandLogoProps) {
  const titleCls =
    size === 'lg'
      ? 'text-heading font-semibold tracking-tight text-content leading-tight'
      : 'text-body font-semibold tracking-tight text-content leading-tight';

  return (
    <span className="inline-flex min-w-0 items-center gap-2.5">
      <BrandMark size={size} variant={variant} title="" />
      <span className="flex min-w-0 flex-col">
        <span className={`truncate ${titleCls}`}>灵枢 AI</span>
        {showSubtitle ? (
          <span className="truncate text-label font-medium leading-tight tracking-wider text-brand">LINGSHU AI</span>
        ) : null}
      </span>
      {badge ? <span className="ml-0.5 shrink-0">{badge}</span> : null}
    </span>
  );
}
