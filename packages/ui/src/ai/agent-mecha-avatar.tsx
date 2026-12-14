import { useEffect, useRef } from 'react';
import { cn } from '../utils/cn.js';
import { AiRobotAvatar } from './ai-robot-avatar.js';
import { paintMechaCanvas } from './mecha-canvas.js';
import { isKnownMechaRole, MECHA_ROLE_PALETTES, type AgentMechaRole } from './mecha-parts.js';

export type { AgentMechaRole };

export interface AgentMechaAvatarProps {
  /** 角色编码；未知编码自动回退至 AiRobotAvatar */
  readonly roleCode: string;
  readonly size?: 'sm' | 'md' | 'lg' | 'hero' | 'chat' | 'stage' | 'wing' | 'card' | 'scene' | 'bridge' | 'queue' | 'reach';
  /** 水平朝向（1 默认向右，-1 镜像翻转） */
  readonly face?: 1 | -1;
  /** 是否开启 5.4s 周期自然眨眼动画（hero 尺寸默认开启） */
  readonly animated?: boolean;
  /** 装饰性头像默认 aria-hidden="true"，避免读屏重复朗读邻近角色名 */
  readonly decorative?: boolean;
  readonly className?: string;
}

const SIZE_MAP = {
  sm: 'size-8',
  md: 'size-12',
  lg: 'size-16',
  hero: 'size-24',
  /** 对话流旁 33px 头像 */
  chat: 'workbench-mecha-chat',
  /** 首屏总管家 124px */
  stage: 'workbench-mecha-stage',
  /** 首屏两侧搭档 72px */
  wing: 'workbench-mecha-wing',
  /** 数字员工团队卡 66px */
  card: 'team-member-avatar',
  /** 协作舞台平台上的半身机甲，尺寸由舞台定位 */
  scene: 'team-bust',
  /** 授权桥接页 78px */
  bridge: 'team-bridge-bust',
  /** 审批队列行内 39px */
  queue: 'ops-mecha',
  /** 直播与外呼能力卡 146px */
  reach: 'ops-reach-bust',
} as const;

const FALLBACK_SIZE_MAP = {
  sm: 'xs',
  md: 'sm',
  lg: 'lg',
  hero: 'lg',
  chat: 'xs',
  stage: 'lg',
  wing: 'sm',
  card: 'lg',
  scene: 'lg',
  bridge: 'lg',
  queue: 'xs',
  reach: 'lg',
} as const;

const BLINK_INTERVAL_MS = 5400;
const BLINK_DURATION_MS = 205;

/**
 * 11 位官方数字员工浅色 3D 珠光机甲头像（1:1 复刻冻结原型 auth.html / team-art.js）：
 * - 480×480 Canvas 实时绘制白瓷外壳、深海玻璃面罩、胸口能量核心与专属装备
 * - 支持 5.4s 周期平滑眨眼动画，遵循 prefers-reduced-motion 与页面可见性
 */
export function AgentMechaAvatar({
  roleCode,
  size = 'lg',
  face = 1,
  animated,
  decorative = true,
  className,
}: AgentMechaAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const known = isKnownMechaRole(roleCode);
  const shouldBlink = animated ?? size === 'hero';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !known) return;

    paintMechaCanvas(canvas, roleCode, face, 0);
    if (!shouldBlink) return;

    let rafId = 0;
    const timer = window.setInterval(() => {
      if (document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return;
      }
      const start = performance.now();
      const frame = (now: number) => {
        const p = Math.min(1, (now - start) / BLINK_DURATION_MS);
        const blink = Math.sin(p * Math.PI) ** 2;
        paintMechaCanvas(canvas, roleCode, face, blink);
        if (p < 1) {
          rafId = window.requestAnimationFrame(frame);
        }
      };
      rafId = window.requestAnimationFrame(frame);
    }, BLINK_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [known, roleCode, face, shouldBlink]);

  if (!known) {
    return <AiRobotAvatar size={FALLBACK_SIZE_MAP[size]} animated={false} className={className} />;
  }

  const palette = MECHA_ROLE_PALETTES[roleCode];

  return (
    <span
      role={decorative ? undefined : 'img'}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : `${palette.label}机甲形象`}
      className={cn('inline-flex shrink-0 items-center justify-center select-none', SIZE_MAP[size], className)}
    >
      <canvas
        ref={canvasRef}
        width={480}
        height={480}
        aria-label={decorative ? undefined : `${palette.label}机甲形象`}
        className="size-full block"
      />
    </span>
  );
}
