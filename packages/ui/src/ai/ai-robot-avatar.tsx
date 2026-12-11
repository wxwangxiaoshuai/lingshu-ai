import { useId } from 'react';
import { cn } from '../utils/cn.js';

export interface AiRobotAvatarProps {
  /** xs：消息流内嵌；sm：页头标识；lg：首屏主视觉 */
  readonly size?: 'xs' | 'sm' | 'lg';
  /** 是否开启轻盈悬浮与光晕呼吸（默认仅 lg 开启） */
  readonly animated?: boolean;
  readonly className?: string;
}

const SIZE_MAP = {
  xs: 'size-5',
  sm: 'size-7',
  lg: 'size-16',
} as const;

/**
 * 灵枢 AI 经营总管家机器人形象：
 * 珍珠白流线机身 + 深海蓝面罩 + 青蓝发光双眸与天线信号点，零紫粉、全 Token 驱动。
 */
export function AiRobotAvatar({ size = 'lg', animated, className }: AiRobotAvatarProps) {
  const uid = useId().replace(/:/g, '');
  const isAnimated = animated ?? size === 'lg';
  const showHalo = size === 'lg';

  const bodyGradId = `${uid}-body`;
  const visorGradId = `${uid}-visor`;
  const eyeGradId = `${uid}-eye`;
  const earGradId = `${uid}-ear`;

  return (
    <span
      aria-hidden="true"
      className={cn('relative inline-flex shrink-0 items-center justify-center select-none', SIZE_MAP[size], className)}
    >
      {showHalo ? <span className="ai-robot-halo pointer-events-none absolute -inset-4 -z-10" /> : null}
      <svg
        viewBox="0 0 64 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={cn('size-full drop-shadow-xs', isAnimated && 'ai-robot-float')}
      >
        <defs>
          <linearGradient id={bodyGradId} x1="12" y1="10" x2="52" y2="56" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-surface)" />
            <stop offset="68%" stopColor="var(--color-brand-subtle)" />
            <stop offset="100%" stopColor="var(--color-surface-selected-hover)" />
          </linearGradient>
          <linearGradient id={visorGradId} x1="16" y1="24" x2="48" y2="46" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-brand-strong)" />
            <stop offset="100%" stopColor="var(--color-brand-action)" />
          </linearGradient>
          <linearGradient id={eyeGradId} x1="22" y1="30" x2="42" y2="40" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-hue-wathet)" />
            <stop offset="100%" stopColor="var(--color-accent)" />
          </linearGradient>
          <linearGradient id={earGradId} x1="6" y1="26" x2="58" y2="42" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-brand)" />
            <stop offset="100%" stopColor="var(--color-accent)" />
          </linearGradient>
        </defs>

        {/* 顶部灵犀天线与青绿信号光点 */}
        <path
          d="M32 10.5V16.5"
          stroke={`url(#${earGradId})`}
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <circle cx="32" cy="8.5" r="3.6" fill="var(--color-accent)" />
        <circle cx="31" cy="7.5" r="1.2" fill="var(--color-surface)" opacity="0.9" />

        {/* 左右流线耳翼 */}
        <rect x="6" y="28" width="5.5" height="14" rx="2.75" fill={`url(#${earGradId})`} opacity="0.88" />
        <rect x="52.5" y="28" width="5.5" height="14" rx="2.75" fill={`url(#${earGradId})`} opacity="0.88" />

        {/* 珍珠白圆润头部外壳 */}
        <rect
          x="11"
          y="16"
          width="42"
          height="36"
          rx="16"
          fill={`url(#${bodyGradId})`}
          stroke="var(--color-brand)"
          strokeOpacity="0.22"
          strokeWidth="1.5"
        />
        {/* 顶部柔和镜面高光 */}
        <path
          d="M21 20.5H43"
          stroke="var(--color-surface)"
          strokeWidth="2"
          strokeLinecap="round"
          opacity="0.9"
        />

        {/* 深海蓝玻璃面罩 */}
        <rect x="16.5" y="24" width="31" height="20" rx="10" fill={`url(#${visorGradId})`} />

        {/* 发光青蓝双眸（支持轻微眨眼） */}
        <rect
          x="23"
          y="30.5"
          width="5.2"
          height="6.4"
          rx="2.6"
          fill={`url(#${eyeGradId})`}
          className={cn(isAnimated && 'ai-robot-eye')}
        />
        <rect
          x="35.8"
          y="30.5"
          width="5.2"
          height="6.4"
          rx="2.6"
          fill={`url(#${eyeGradId})`}
          className={cn(isAnimated && 'ai-robot-eye')}
        />
        {/* 眸内微光高光点 */}
        <circle cx="24.8" cy="32.2" r="1" fill="var(--color-surface)" opacity="0.9" />
        <circle cx="37.6" cy="32.2" r="1" fill="var(--color-surface)" opacity="0.9" />

        {/* 友善科技微弧微笑 */}
        <path
          d="M29.2 39.2C30.4 40.5 33.6 40.5 34.8 39.2"
          stroke="var(--color-accent)"
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity="0.9"
        />

        {/* 底座悬浮光影 */}
        <ellipse cx="32" cy="57.5" rx="13" ry="2.2" fill="var(--color-brand)" opacity="0.14" />
      </svg>
    </span>
  );
}
