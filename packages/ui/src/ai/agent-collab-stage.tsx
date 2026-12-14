import { ArrowUpRight, CirclePlay, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { AgentCollabScene } from './agent-collab-scene.js';
import type { AgentMechaRole } from './agent-mecha-avatar.js';

export interface AgentCollabStep {
  readonly id: string;
  readonly label: string;
  readonly activeRole: AgentMechaRole;
  readonly headline: string;
  readonly deliverable: string;
}

export interface AgentCollabStageProps {
  readonly title: string;
  readonly description: string;
  readonly primaryActionLabel: string;
  readonly onPrimaryAction: () => void;
  /** 固定 4 步本地协作示例，纯本地状态机，绝不发请求 */
  readonly steps: readonly AgentCollabStep[];
  readonly demoButtonLabel?: string;
  /** 示例标题，默认周末到店活动文案 */
  readonly demoTitle?: string;
  /** ready：套餐内随时待命；metered：按次雇佣 */
  readonly availability?: 'ready' | 'metered';
  readonly className?: string;
}

const STEP_INTERVAL_MS = 3800;
const DEFAULT_DEMO_TITLE = '为周末到店活动准备一篇推广文案';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function platformOf(role: AgentMechaRole): 0 | 1 | 2 {
  if (role === 'acquisition') return 1;
  if (role === 'legal') return 2;
  return 0;
}

/**
 * 数字员工首屏：左文右舞台。日常静止；
 * 「看协作示例」后本地 4 步（分工 → 撰写 → 审校 → 汇总），支持暂停、手选、Esc 与减少动效。
 */
export function AgentCollabStage({
  title,
  description,
  primaryActionLabel,
  onPrimaryAction,
  steps,
  demoButtonLabel = '看协作示例',
  demoTitle = DEFAULT_DEMO_TITLE,
  availability = 'ready',
  className,
}: AgentCollabStageProps) {
  const [demoOpen, setDemoOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const demoTriggerRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const closeDemo = useCallback(() => {
    clearTimer();
    setPlaying(false);
    setDemoOpen(false);
    setStepIndex(0);
    queueMicrotask(() => demoTriggerRef.current?.focus());
  }, [clearTimer]);

  const openDemo = () => {
    setDemoOpen(true);
    setStepIndex(0);
    setPlaying(!prefersReducedMotion());
  };

  useEffect(() => {
    clearTimer();
    if (!demoOpen || !playing || steps.length === 0) return;
    if (stepIndex >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    timerRef.current = setTimeout(() => setStepIndex((p) => Math.min(p + 1, steps.length - 1)), STEP_INTERVAL_MS);
    return clearTimer;
  }, [clearTimer, demoOpen, playing, stepIndex, steps.length]);

  useEffect(() => {
    if (demoOpen) closeRef.current?.focus();
  }, [demoOpen]);

  useEffect(() => {
    if (!demoOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDemo();
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        clearTimer();
        setPlaying(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [clearTimer, closeDemo, demoOpen]);

  const current = steps[stepIndex] ?? steps[0];
  const atEnd = demoOpen && stepIndex >= steps.length - 1;
  const pauseLabel = playing ? '暂停示例' : atEnd ? '重新播放' : '继续播放';
  const activeIndex = demoOpen && current ? platformOf(current.activeRole) : null;

  const holdStep = (index: number) => {
    clearTimer();
    setPlaying(false);
    setStepIndex(index);
  };

  const onPause = () => {
    if (playing) {
      setPlaying(false);
      return;
    }
    const next = atEnd ? 0 : Math.min(stepIndex + 1, steps.length - 1);
    setStepIndex(next);
    setPlaying(!prefersReducedMotion());
  };

  return (
    <div className={cn('team-stage', className)}>
      <section className="team-lead" data-active={activeIndex === null ? undefined : String(activeIndex)} aria-label={demoOpen ? '协作示例舞台' : title}>
        <AgentCollabScene activeIndex={activeIndex} />
        {demoOpen && current ? (
          <div className="team-example">
            <div className="team-example-bar">
              <span className="team-example-kicker">协作示例</span>
              <button ref={closeRef} type="button" className="team-icon-btn" aria-label="关闭示例" onClick={closeDemo}>
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <h2 className="team-example-title">{demoTitle}</h2>
            <div
              role="tablist"
              aria-label="协作步骤"
              className="team-sequence"
              onKeyDown={(e) => {
                if (steps.length === 0) return;
                let nextIndex: number | null = null;
                if (e.key === 'ArrowRight') nextIndex = (stepIndex + 1) % steps.length;
                else if (e.key === 'ArrowLeft') nextIndex = (stepIndex - 1 + steps.length) % steps.length;
                else if (e.key === 'Home') nextIndex = 0;
                else if (e.key === 'End') nextIndex = steps.length - 1;
                if (nextIndex === null) return;
                e.preventDefault();
                holdStep(nextIndex);
                tabRefs.current[nextIndex]?.focus();
              }}
            >
              {steps.map((step, idx) => (
                <button
                  key={step.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={idx === stepIndex}
                  tabIndex={idx === stepIndex ? 0 : -1}
                  onClick={() => holdStep(idx)}
                >
                  {step.label}
                </button>
              ))}
            </div>
            <p className="team-example-copy" aria-live="polite">{current.headline}</p>
            <button type="button" className="team-pause" onClick={onPause}>{pauseLabel}</button>
          </div>
        ) : (
          <div className="team-intro">
            <div className={cn('team-status', availability === 'metered' && 'is-paid')}>
              {availability === 'metered' ? '按次雇佣' : '随时待命'}
            </div>
            <h2>{title}</h2>
            <p>{description}</p>
            <div className="team-actions">
              <Button type="button" variant="primary" className="team-cta" onClick={onPrimaryAction}>
                <span>{primaryActionLabel}</span>
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
              {steps.length > 0 ? (
                <Button ref={demoTriggerRef} type="button" variant="ghost" className="team-text-action" onClick={openDemo}>
                  <CirclePlay className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{demoButtonLabel}</span>
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
