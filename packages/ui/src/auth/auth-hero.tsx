import { BarChart3, Check, PenLine, TrendingUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { AppIcon, type AppIconHue } from '../app-icon.js';
import { BrandMark } from '../brand-logo.js';
import { cn } from '../utils/cn.js';

/** 三位数字员工 + 商家本人：与 Logo 三叶、枢点一一对应；坐标基于 560×410 舞台 */
const HERO_TAGS: ReadonlyArray<{
  id: string;
  name: string;
  note: string;
  icon: ReactNode;
  hue: AppIconHue;
  left: number;
  top: number;
  delay: number;
  hub?: boolean;
}> = [
  { id: 'content', name: '内容', note: '选题、脚本、成片', icon: <PenLine className="size-4" strokeWidth={1.75} />, hue: 'blue', left: 432, top: 80, delay: 1.3 },
  { id: 'growth', name: '获客', note: '全平台线索增长', icon: <TrendingUp className="size-4" strokeWidth={1.75} />, hue: 'turquoise', left: 428, top: 316, delay: 1.5 },
  { id: 'ops', name: '经营', note: '数据复盘与建议', icon: <BarChart3 className="size-4" strokeWidth={1.75} />, hue: 'blue', left: -46, top: 178, delay: 1.7 },
  { id: 'you', name: '你', note: '关键决定，由你拍板', icon: <Check className="size-4" strokeWidth={2} />, hue: 'orange', left: 30, top: 350, delay: 2.0, hub: true },
];

const GRID_SIZE = { width: 560, height: 410 } as const;
const CENTER = { x: 260, y: 205 } as const;

export interface AuthHeroProps {
  /** 端变体：仅影响无障碍描述 */
  readonly variant?: 'merchant' | 'admin';
}

/** 同心光环 + 引线 + 圆点：纯装饰 SVG，色值全部引用 tokens.css 变量 */
function HeroLines() {
  const blue = 'var(--ref-blue-600)';
  const teal = 'var(--ref-hue-turquoise)';
  const navy = 'var(--ref-blue-900)';
  return (
    <svg className="absolute inset-0 size-full" viewBox="0 0 560 410" aria-hidden="true">
      <defs>
        <linearGradient id="auth-ring" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: blue, stopOpacity: 0.55 }} />
          <stop offset="1" style={{ stopColor: teal, stopOpacity: 0.25 }} />
        </linearGradient>
      </defs>
      <g fill="none" stroke="url(#auth-ring)" className="animate-hero-ring origin-center" style={{ transformOrigin: `${CENTER.x}px ${CENTER.y}px` }}>
        <circle cx={CENTER.x} cy={CENTER.y} r="110" strokeWidth="1" />
        <circle cx={CENTER.x} cy={CENTER.y} r="160" strokeWidth="1" strokeDasharray="1.5 7" strokeLinecap="round" />
        <circle cx={CENTER.x} cy={CENTER.y} r="200" strokeWidth="1" strokeOpacity="0.5" strokeDasharray="1 11" strokeLinecap="round" />
      </g>
      <g fill="none" strokeWidth="1.2" strokeLinecap="round" className="animate-hero-fade" style={{ animationDelay: '1s' }}>
        <path d="M320 118 C360 104 395 98 428 96" style={{ stroke: blue, strokeOpacity: 0.55 }} />
        <path d="M305 300 C340 318 385 328 424 332" style={{ stroke: teal, strokeOpacity: 0.6 }} />
        <path d="M155 196 C135 196 118 196 100 196" style={{ stroke: navy, strokeOpacity: 0.5 }} />
        <path d="M260 205 C230 260 190 318 150 356" strokeDasharray="2 4" style={{ stroke: 'var(--ref-gray-900)', strokeOpacity: 0.28 }} />
      </g>
      <g fill="var(--ref-white)" strokeWidth="2" className="animate-hero-fade" style={{ animationDelay: '1.2s' }}>
        <circle cx="320" cy="118" r="3.5" style={{ stroke: blue }} />
        <circle cx="305" cy="300" r="3.5" style={{ stroke: teal }} />
        <circle cx="155" cy="196" r="3.5" style={{ stroke: navy }} />
      </g>
      <g className="animate-hero-fade" style={{ animationDelay: '1.2s' }}>
        <circle cx="86" cy="96" r="2.5" opacity="0.35" style={{ fill: blue }} />
        <circle cx="470" cy="214" r="3" opacity="0.55" style={{ fill: teal }} />
        <circle cx="420" cy="30" r="2" opacity="0.4" style={{ fill: blue }} />
        <circle cx="40" cy="300" r="2.5" opacity="0.5" style={{ fill: teal }} />
        <circle cx="500" cy="380" r="2" opacity="0.3" style={{ fill: blue }} />
        <circle cx="238" cy="14" r="2" opacity="0.5" style={{ fill: teal }} />
      </g>
    </svg>
  );
}

/**
 * 登录页品牌光效主视觉：光晕 + 同心光环 + 三叶标志 + 引线标签。
 * 装饰层整体 aria-hidden，对读屏仅提供一句话描述；入场只播放一次（减少动态效果时直接落到完成态）。
 */
export function AuthHero({ variant = 'merchant' }: AuthHeroProps) {
  const description =
    variant === 'admin'
      ? '灵枢 AI 管理控制台：平台治理中枢'
      : '灵枢 AI 三位数字员工：内容、获客、经营，关键决定由你拍板';

  return (
    <div role="img" aria-label={description} className="relative mt-6 shrink-0" style={GRID_SIZE}>
      <div aria-hidden="true" className="absolute">
        <div className="auth-aurora animate-hero-fade absolute" style={{ left: -60, top: -40, width: 680, height: 500 }} />
      </div>
      <div aria-hidden="true" className="absolute inset-0">
        <HeroLines />
        <div className="auth-glow absolute animate-hero-logo" style={{ left: 100, top: 45 }}>
          <BrandMark size={320} title="" />
        </div>
        <div className="auth-logo-shadow absolute animate-hero-logo" style={{ left: 100, top: 45 }}>
          <BrandMark size={320} title="" />
        </div>
        {HERO_TAGS.map((tag) => (
          <div
            key={tag.id}
            className={cn('auth-glass absolute flex items-center gap-2.5 whitespace-nowrap rounded-lg py-2 pl-2 pr-3.5 animate-hero-tag', tag.hub && 'auth-glass-warm')}
            style={{ left: tag.left, top: tag.top, animationDelay: `${tag.delay}s` }}
          >
            <AppIcon hue={tag.hue} size="lg">{tag.icon}</AppIcon>
            <div>
              <div className="text-body font-semibold leading-snug text-content">{tag.name}</div>
              <div className="text-label leading-snug text-content-subtle">{tag.note}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
