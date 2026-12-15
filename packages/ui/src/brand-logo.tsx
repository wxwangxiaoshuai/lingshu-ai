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
export function BrandMark({ size = 'sm', variant = 'color', title = '灵枢 AI', ...rest }: BrandMarkProps) {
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

/** 用轮廓固定中文字形和 AI 的基线，避免系统字体替换导致组合标变形。 */
function Wordmark({ variant, height }: { variant: BrandMarkVariant; height: number }) {
  const dark = variant === 'dark';
  const mono = variant === 'mono';
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 388 104" height={height} width={height * 3.73}
      fill={mono ? 'currentColor' : dark ? 'var(--brand-light)' : 'var(--ref-blue-900)'}>
      <path d="M17 4H99Q105 4 105 10V40Q105 46 99 46H12V39H97V29H17V21H97V12H17Z
        M12 58L19 54L32 68L25 73Z M85 68L97 54L104 58L91 73Z
        M54 50H63Q64 86 119 96L116 103Q74 97 59 70Q45 96 3 103L0 96Q51 87 54 50Z" />
      <path d="M151 1H159V19H173V27H159V36L175 57L169 63L159 49V101H151V49L136 74L130 70Q144 47 150 27H134V19H151Z
        M253 4L256 7V12H186V91H259V99H184Q178 99 178 93V10Q178 4 184 4Z
        M193 25L201 21L215 42L229 21L237 25L220 50L240 77L232 81L215 58L198 81L191 77L210 50Z" />
      <path fillRule="evenodd" fill={mono ? 'currentColor' : dark ? 'var(--brand-azure)' : 'var(--brand-blue)'}
        style={dark ? { filter: 'var(--brand-glow)' } : undefined}
        d="M284 88L316 19H327L359 88H348L340 70H303L295 88ZM307 61H336L321.5 30Z M375 19H386V88H375Z" />
    </svg>
  );
}

export function BrandLogo({ size = 'sm', variant = 'color', showSubtitle = false, badge, compactOnMobile }: BrandLogoProps) {
  const height = { sm: 18, md: 21, lg: 28 }[size];
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" translate="no">
      <BrandMark size={size} variant={variant} title="" />
      <span className={compactOnMobile ? 'max-sm:hidden' : undefined}>
        <span className="sr-only">灵枢 AI</span>
        <Wordmark variant={variant} height={height} />
        {showSubtitle && <span className="block text-label font-medium tracking-wider">LINGSHU AI</span>}
      </span>
      {badge && <span className="ml-0.5 shrink-0">{badge}</span>}
    </span>
  );
}
