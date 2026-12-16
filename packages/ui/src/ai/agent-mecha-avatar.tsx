import { useEffect, useRef } from 'react';
import { cn } from '../utils/cn.js';
import { AiRobotAvatar } from './ai-robot-avatar.js';
import { paintMechaCanvas } from './mecha-canvas.js';
import { isKnownMechaRole, MECHA_ROLE_PALETTES, type AgentMechaRole } from './mecha-parts.js';

export type { AgentMechaRole };

export type AgentMechaAvatarSize =
  | 'sm'
  | 'md'
  | 'lg'
  | 'hero'
  | 'chat'
  | 'stage'
  | 'wing'
  | 'card'
  | 'scene'
  | 'bridge'
  | 'queue'
  | 'reach';

export interface AgentMechaAvatarProps {
  /** 角色编码；未知编码自动回退至 AiRobotAvatar */
  readonly roleCode: string;
  readonly size?: AgentMechaAvatarSize;
  /** 水平朝向（1 默认向右，-1 镜像翻转） */
  readonly face?: 1 | -1;
  /** 是否开启自然眨眼微动效（hero 尺寸默认开启） */
  readonly animated?: boolean;
  /** 是否开启定时随机眨眼（默认 true；设为 false 时仅在 wakeToken 递增时慢眨眼） */
  readonly autoBlink?: boolean;
  /** 错峰序号（0..N），避免同屏所有卡片同步眨眼 */
  readonly staggerIndex?: number;
  /** 外部悬停/聚焦触发轻抬头（由卡片 pointerenter/focusin 控制） */
  readonly lifted?: boolean;
  /** 数值递增时触发一次「唤醒抬头 + 眨眼」（档案弹窗打开时递增） */
  readonly wakeToken?: number;
  /** 弹窗打开时暂停背景卡片眨眼，避免视觉干扰 */
  readonly paused?: boolean;
  /** 装饰性头像默认 aria-hidden="true"，避免读屏重复朗读邻近角色名 */
  readonly decorative?: boolean;
  readonly className?: string;
}

const SIZE_MAP: Readonly<Record<AgentMechaAvatarSize, string>> = {
  sm: 'size-8',
  md: 'size-12',
  lg: 'size-16',
  hero: 'size-24',
  chat: 'workbench-mecha-chat',
  stage: 'workbench-mecha-stage',
  wing: 'workbench-mecha-wing',
  card: 'team-member-avatar',
  scene: 'team-bust',
  bridge: 'team-bridge-bust',
  queue: 'ops-mecha',
  reach: 'ops-reach-bust',
};

const FALLBACK_SIZE_MAP: Readonly<Record<AgentMechaAvatarSize, 'xs' | 'sm' | 'lg'>> = {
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
};

const BLINK_TOTAL_MS = 560;
const LIFT_TRANSITION_MS = 180;
const WAKE_LIFT_MS = 600;
const WAKE_BLINK_OFFSET_MS = 150;

/** 眼睑闭合曲线（560ms：180ms 平滑闭合 / 100ms 保持 / 280ms 平滑睁开，对齐 dossier/motion.js） */
export function computeMechaEyelidProgress(elapsedMs: number): number {
  const ease = (v: number) => v * v * (3 - 2 * v);
  if (elapsedMs <= 0 || elapsedMs >= BLINK_TOTAL_MS) return 0;
  if (elapsedMs < 180) return ease(elapsedMs / 180);
  if (elapsedMs <= 280) return 1;
  return 1 - ease((elapsedMs - 280) / 280);
}

/**
 * 11 位官方数字员工浅色 3D 珠光机甲头像：
 * - 480×480 Canvas 实时绘制白瓷外壳、深海玻璃面罩、胸口能量核心与专属装备
 * - 支持错峰自然眨眼、悬停/聚焦轻抬头与弹窗打开唤醒微动效
 * - 严格响应 prefers-reduced-motion、document.visibilitychange 与 IntersectionObserver，仅在动效窗口内运行 rAF
 */
export function AgentMechaAvatar({
  roleCode,
  size = 'lg',
  face = 1,
  animated,
  autoBlink = true,
  staggerIndex = 0,
  lifted = false,
  wakeToken = 0,
  paused = false,
  decorative = true,
  className,
}: AgentMechaAvatarProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const known = isKnownMechaRole(roleCode);
  const shouldAnimate = animated ?? size === 'hero';
  const stateRef = useRef({
    blinkStart: -2000,
    wake: false,
    hover: false,
    hoverFrom: 0,
    hoverLevel: 0,
    hoverChanged: -2000,
    inViewport: true,
    rafId: 0,
    timerId: 0 as ReturnType<typeof setTimeout> | 0,
    requestFrame: () => {},
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !known) return;
    const st = stateRef.current;

    const media = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

    const isMotionAllowed = () =>
      shouldAnimate && !paused && !(media?.matches ?? false);

    const paintRest = () => {
      paintMechaCanvas(canvas, roleCode, face, 0, 0);
    };

    const draw = (now: number) => {
      st.rafId = 0;
      if (!isMotionAllowed()) {
        st.hoverLevel = 0;
        paintRest();
        return;
      }
      const dt = now - st.blinkStart;
      const blinkElapsed = dt - (st.wake ? WAKE_BLINK_OFFSET_MS : 0);
      const blink = computeMechaEyelidProgress(blinkElapsed);
      const wakeLift =
        st.wake && dt >= 0 && dt < WAKE_LIFT_MS
          ? Math.sin((Math.PI * dt) / WAKE_LIFT_MS) ** 2
          : 0;
      const h = Math.max(0, Math.min(1, (now - st.hoverChanged) / LIFT_TRANSITION_MS));
      st.hoverLevel = st.hoverFrom + ((st.hover ? 1 : 0) - st.hoverFrom) * h;

      paintMechaCanvas(canvas, roleCode, face, blink, Math.max(wakeLift, st.hoverLevel));

      const stillBlinking = dt >= 0 && (blinkElapsed < BLINK_TOTAL_MS || (st.wake && dt < WAKE_LIFT_MS));
      if (stillBlinking || h < 1) {
        st.rafId = window.requestAnimationFrame(draw);
      }
    };

    const requestFrame = () => {
      if (!st.rafId && isMotionAllowed()) {
        st.rafId = window.requestAnimationFrame(draw);
      }
    };
    st.requestFrame = requestFrame;

    const triggerBlink = (wake = false) => {
      if (!isMotionAllowed()) return;
      st.blinkStart = performance.now();
      st.wake = wake;
      requestFrame();
    };

    const clearScheduled = () => {
      if (st.timerId) {
        clearTimeout(st.timerId);
        st.timerId = 0;
      }
      if (st.rafId) {
        window.cancelAnimationFrame(st.rafId);
        st.rafId = 0;
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (st.timerId) clearTimeout(st.timerId);
      if (!isMotionAllowed()) return;
      st.timerId = setTimeout(() => {
        if (isMotionAllowed() && !document.hidden && st.inViewport) {
          triggerBlink(false);
        }
        scheduleNext(3600 + Math.random() * 2400);
      }, delayMs);
    };

    paintRest();
    if (!isMotionAllowed()) {
      return () => clearScheduled();
    }

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        st.inViewport = entries[0]?.isIntersecting ?? true;
      });
      io.observe(canvas);
    }

    const onMediaChange = () => {
      clearScheduled();
      if (isMotionAllowed()) {
        if (autoBlink) scheduleNext(600 + (Math.max(0, staggerIndex) % 5) * 650);
      } else {
        st.hoverLevel = 0;
        paintRest();
      }
    };

    media?.addEventListener?.('change', onMediaChange);
    if (autoBlink) {
      scheduleNext(600 + (Math.max(0, staggerIndex) % 5) * 650);
    }

    return () => {
      clearScheduled();
      io?.disconnect();
      media?.removeEventListener?.('change', onMediaChange);
    };
  }, [known, roleCode, face, shouldAnimate, autoBlink, paused, staggerIndex]);

  useEffect(() => {
    if (!known || !shouldAnimate || paused) return;
    const st = stateRef.current;
    if (st.hover === lifted) return;
    st.hoverFrom = st.hoverLevel;
    st.hoverChanged = performance.now();
    st.hover = lifted;
    st.requestFrame();
  }, [known, shouldAnimate, paused, lifted]);

  useEffect(() => {
    if (!known || !shouldAnimate || paused || wakeToken <= 0) return;
    const media = typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;
    if (media?.matches) return;
    const st = stateRef.current;
    st.blinkStart = performance.now();
    st.wake = true;
    st.requestFrame();
  }, [known, shouldAnimate, paused, wakeToken]);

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
