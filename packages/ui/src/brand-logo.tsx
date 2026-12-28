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

const WING = 'M2 13L20 9Q22 8.6 24 9.2L37 14Q34 18 20 22Q26 16 2 13Z';
const BODY = 'M5 33Q11 25 27 20Q35 18 38 13Q41 9 46 12Q43 12 41 17Q38 24 30 28L9 38L23 26Q16 27 5 33Z';

/** 小尺寸保留翼缝，避免光晕吞掉燕尾。 */
export function BrandMark({ size = 'sm', variant = 'color', title = '畅营家', ...rest }: BrandMarkProps) {
  const uid = useId().replace(/:/g, '');
  const px = typeof size === 'number' ? size : SIZE_PX[size];
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true };
  return (
    <svg viewBox="0 0 48 48" width={px} height={px} focusable="false" className="shrink-0" {...a11y} {...rest}>
      {variant === 'mono' ? (
        <g fill="currentColor"><path d={WING} /><path d={BODY} /></g>
      ) : <Swallow uid={uid} dark={variant === 'dark'} glow={px >= 24 && px <= 96} />}
    </svg>
  );
}

function Swallow({ uid, dark, glow }: { uid: string; dark: boolean; glow: boolean }) {
  const tones = [
    ['sky', 'cyan'], ['azure', 'blue'], ['blue', 'azure'], ['deep', 'blue'],
  ];
  return (
    <g style={glow && dark ? { filter: 'var(--brand-glow)' } : undefined}>
      <defs>
        {tones.map(([from, to], i) => (
          <linearGradient key={i} id={`${uid}-plane${i}`} x2="25%" y2="100%">
            <stop stopColor={`var(--brand-${from})`} />
            <stop offset="1" stopColor={`var(--brand-${to})`} />
          </linearGradient>
        ))}
      </defs>
      <path d={WING} fill={`url(#${uid}-plane0)`} />
      <path d="M2 13Q26 16 20 22Q26 20.3 30 18.3Q18 14 2 13Z" fill={`url(#${uid}-plane1)`} />
      <path d={BODY} fill={`url(#${uid}-plane2)`} />
      <path d="M16 34.6L29 24Q35 23 38 21Q35 25.5 30 28Z" fill={`url(#${uid}-plane3)`} />
      {glow && <path d="M21 22.9Q35 18.6 37.6 13.8" fill="none" stroke="var(--brand-light)"
        strokeWidth="0.8" style={{ filter: 'var(--brand-glow)' }} />}
    </g>
  );
}

export interface BrandLogoProps {
  size?: BrandSizePreset;
  variant?: BrandMarkVariant;
  showSubtitle?: boolean;
  badge?: ReactNode;
  compactOnMobile?: boolean;
}

/** 畅营家横版字标：按深浅底自动切换品牌 Token 配色，保持清晰可读。 */
function Wordmark({ variant, size }: { variant: BrandMarkVariant; size: BrandSizePreset }) {
  const dark = variant === 'dark';
  const mono = variant === 'mono';
  const fontSize = { sm: 17, md: 20, lg: 26 }[size];
  const color = mono ? 'currentColor' : dark ? 'var(--brand-light)' : 'var(--ref-blue-900)';
  return (
    <span
      className="inline-flex items-baseline font-semibold leading-none tracking-[0.04em]"
      style={{ fontSize, color }}
      data-brand-tone={mono ? 'mono' : dark ? 'dark' : 'color'}
    >
      畅营家
    </span>
  );
}

export function BrandLogo({ size = 'sm', variant = 'color', showSubtitle = false, badge, compactOnMobile }: BrandLogoProps) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" translate="no">
      <BrandMark size={size} variant={variant} title="" />
      <span className={compactOnMobile ? 'max-sm:hidden' : undefined}>
        <Wordmark variant={variant} size={size} />
        {showSubtitle && <span className="block text-label font-medium tracking-wider">CYJHUB.COM</span>}
      </span>
      {badge && <span className="ml-0.5 shrink-0">{badge}</span>}
    </span>
  );
}
