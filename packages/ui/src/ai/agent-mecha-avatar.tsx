import { useId } from 'react';
import { cn } from '../utils/cn.js';
import { AiRobotAvatar } from './ai-robot-avatar.js';
import {
  isKnownMechaRole,
  MECHA_ROLE_PALETTES,
  renderMechaRoleGear,
  type AgentMechaRole,
} from './mecha-parts.js';

export type { AgentMechaRole };

export interface AgentMechaAvatarProps {
  /** 角色编码；未知编码自动回退至 AiRobotAvatar */
  readonly roleCode: string;
  readonly size?: 'sm' | 'md' | 'lg' | 'hero';
  /** 装饰性头像默认 aria-hidden="true"，避免读屏重复朗读邻近角色名 */
  readonly decorative?: boolean;
  readonly className?: string;
}

const SIZE_MAP = {
  sm: 'size-8',
  md: 'size-12',
  lg: 'size-16',
  hero: 'size-24',
} as const;

const FALLBACK_SIZE_MAP = {
  sm: 'xs',
  md: 'sm',
  lg: 'lg',
  hero: 'lg',
} as const;

/**
 * 11 位官方数字员工浅色机甲 SVG 头像：
 * 共用白瓷外壳、深海蓝玻璃面罩与眼睛基线，靠轮廓与装备区分职责，全 Token 驱动零硬编码 Hex。
 */
export function AgentMechaAvatar({
  roleCode,
  size = 'lg',
  decorative = true,
  className,
}: AgentMechaAvatarProps) {
  const uid = useId().replace(/:/g, '');

  if (!isKnownMechaRole(roleCode)) {
    return <AiRobotAvatar size={FALLBACK_SIZE_MAP[size]} animated={false} className={className} />;
  }

  const palette = MECHA_ROLE_PALETTES[roleCode];
  const shellGradId = `${uid}-shell`;
  const visorGradId = `${uid}-visor`;

  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : `${palette.label}机甲形象`}
      className={cn('relative inline-flex shrink-0 items-center justify-center select-none', SIZE_MAP[size], className)}
    >
      <svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" className="size-full">
        <defs>
          <linearGradient id={shellGradId} x1="14" y1="14" x2="50" y2="54" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-surface)" />
            <stop offset="55%" stopColor="var(--color-mecha-shell)" />
            <stop offset="100%" stopColor="var(--color-mecha-shell-shade)" />
          </linearGradient>
          <linearGradient id={visorGradId} x1="18" y1="22" x2="46" y2="44" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--color-mecha-visor-edge)" />
            <stop offset="45%" stopColor="var(--color-mecha-visor)" />
            <stop offset="100%" stopColor="var(--color-brand-strong)" />
          </linearGradient>
        </defs>

        {/* 底座轻影 */}
        <ellipse cx="32" cy="58.5" rx="15" ry="2.4" fill="var(--color-brand-strong)" opacity="0.14" />

        {/* 机身躯干与能量核心 */}
        <path
          d="M21 44Q32 40 43 44L41.5 53.5Q40 57 32 57Q24 57 22.5 53.5Z"
          fill={`url(#${shellGradId})`}
          stroke="var(--color-mecha-rim)"
          strokeWidth="1"
        />
        <rect x="27" y="48" width="10" height="4.5" rx="2.2" fill={palette.accent} />
        <rect x="29.5" y="49.5" width="5" height="1.5" rx="0.75" fill={palette.glow} />

        {/* 左右耳翼 */}
        <rect x="7" y="25" width="5.5" height="15" rx="2.75" fill={palette.accent} />
        <rect x="8.8" y="29" width="2" height="7" rx="1" fill={palette.glow} />
        <rect x="51.5" y="25" width="5.5" height="15" rx="2.75" fill={palette.accent} />
        <rect x="53.2" y="29" width="2" height="7" rx="1" fill={palette.glow} />

        {/* 白瓷头部外壳 */}
        <rect
          x="12"
          y="16"
          width="40"
          height="31"
          rx={palette.squareHead ? '11' : '15'}
          fill={`url(#${shellGradId})`}
          stroke="var(--color-mecha-rim)"
          strokeWidth="1.2"
        />
        <path d="M21 19.5H43" stroke="var(--color-surface)" strokeWidth="1.8" strokeLinecap="round" opacity="0.9" />

        {/* 深海蓝玻璃面罩 */}
        <rect x="17" y="22.5" width="30" height="19.5" rx="9.5" fill={`url(#${visorGradId})`} />

        {/* 发光双眼（统一基线） */}
        {palette.eyeStyle === 'smile' ? (
          <>
            <path d="M22.5 32.5Q25.5 28 28.5 32.5" stroke={palette.glow} strokeWidth="2.3" strokeLinecap="round" fill="none" />
            <path d="M35.5 32.5Q38.5 28 41.5 32.5" stroke={palette.glow} strokeWidth="2.3" strokeLinecap="round" fill="none" />
          </>
        ) : palette.eyeStyle === 'bar' ? (
          <>
            <rect x="22.5" y="30" width="5.5" height="3" rx="1.5" fill={palette.glow} />
            <rect x="36" y="30" width="5.5" height="3" rx="1.5" fill={palette.glow} />
          </>
        ) : (
          <>
            <rect x="23" y="28.5" width="4.4" height="6.8" rx="2.2" fill={palette.glow} />
            <rect x="36.6" y="28.5" width="4.4" height="6.8" rx="2.2" fill={palette.glow} />
            <circle cx="24.5" cy="30.2" r="0.9" fill="var(--color-surface)" opacity="0.9" />
            <circle cx="38.1" cy="30.2" r="0.9" fill="var(--color-surface)" opacity="0.9" />
          </>
        )}

        {palette.hasMouthSmile ? (
          <path d="M29.5 37.2Q32 39.2 34.5 37.2" stroke={palette.glow} strokeWidth="1.5" strokeLinecap="round" fill="none" />
        ) : null}

        {/* 角色专属头饰 / 装备 */}
        {renderMechaRoleGear(roleCode, palette)}
      </svg>
    </span>
  );
}
