import { FileText, Pause, Play, RotateCcw, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { AgentMechaAvatar, type AgentMechaRole } from './agent-mecha-avatar.js';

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
  /** 固定 4 步本地协作示例（分工 -> 撰写 -> 审校 -> 汇总），纯本地 UI 状态机，绝不发真实请求 */
  readonly steps: readonly AgentCollabStep[];
  readonly demoButtonLabel?: string;
  readonly className?: string;
}

const STEP_INTERVAL_MS = 3800;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * 数字员工首屏总管家主视觉与本地 4 步协作示例舞台：
 * - 日常打开时完全静止，仅在点击「看协作示例」后进入交互示意态
 * - 手选步骤立即停留；关闭、按 Esc、切换标签或卸载时强制 clearTimeout 并将焦点归还触发按钮
 * - 检测到 prefers-reduced-motion 时禁用自动轮播，仅逐步浏览
 */
export function AgentCollabStage({
  title,
  description,
  primaryActionLabel,
  onPrimaryAction,
  steps,
  demoButtonLabel = '看协作示例',
  className,
}: AgentCollabStageProps) {
  const [demoOpen, setDemoOpen] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const demoTriggerRef = useRef<HTMLButtonElement | null>(null);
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

  const currentStep = steps[stepIndex] ?? steps[0];
  const activeRole: AgentMechaRole = demoOpen && currentStep ? currentStep.activeRole : 'orchestrator';
  const finished = demoOpen && stepIndex >= steps.length - 1 && !playing;

  return (
    <section
      aria-label={demoOpen ? '协作示例舞台' : title}
      className={cn(
        'bg-mecha-stage relative overflow-hidden rounded-xl border border-outline/70 px-6 py-5 shadow-xs',
        className,
      )}
    >
      <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(280px,420px)]">
        {/* 左侧文案与控制区（纯浅色底，避开插画） */}
        <div className="min-w-0 space-y-3">
          {demoOpen && currentStep ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-outline/70 bg-surface px-2.5 py-0.5 text-label font-medium text-brand-action">
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>协作示例 · 本地示意</span>
                </span>
                <Button type="button" variant="ghost" size="sm" onClick={closeDemo} aria-label="退出协作示例">
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>退出</span>
                </Button>
              </div>
              <div aria-live="polite" className="space-y-1">
                <h2 className="text-balance text-section font-semibold text-content">{currentStep.headline}</h2>
                <p className="text-body text-content-muted">交付物：{currentStep.deliverable}</p>
              </div>
              <div
                role="tablist"
                aria-label="协作步骤"
                className="flex flex-wrap items-center gap-1.5 pt-1"
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    clearTimer();
                    setPlaying(false);
                    setStepIndex((prev) =>
                      e.key === 'ArrowRight'
                        ? (prev + 1) % steps.length
                        : (prev - 1 + steps.length) % steps.length,
                    );
                  }
                }}
              >
                {steps.map((step, idx) => {
                  const selected = idx === stepIndex;
                  return (
                    <button
                      key={step.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => {
                        clearTimer();
                        setPlaying(false);
                        setStepIndex(idx);
                      }}
                      className={cn(
                        'rounded-full border px-3 py-1 text-label font-medium transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-focus',
                        selected
                          ? 'border-brand bg-brand text-on-action'
                          : 'border-outline bg-surface text-content-muted hover:text-content',
                      )}
                    >
                      {idx + 1}. {step.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {finished ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setStepIndex(0);
                      setPlaying(!prefersReducedMotion());
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>重播示例</span>
                  </Button>
                ) : (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setPlaying((prev) => !prev)}>
                    {playing ? <Pause className="h-3.5 w-3.5" aria-hidden="true" /> : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{playing ? '暂停' : '继续'}</span>
                  </Button>
                )}
                <Button type="button" variant="ai" size="sm" onClick={onPrimaryAction}>
                  {primaryActionLabel}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="space-y-1.5">
                <h2 className="text-balance text-heading font-semibold tracking-tight text-content">{title}</h2>
                <p className="max-w-xl text-body leading-relaxed text-content-muted">{description}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <Button type="button" variant="ai" size="md" onClick={onPrimaryAction}>
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{primaryActionLabel}</span>
                </Button>
                {steps.length > 0 ? (
                  <Button
                    ref={demoTriggerRef}
                    type="button"
                    variant="secondary"
                    size="md"
                    onClick={openDemo}
                  >
                    {demoButtonLabel}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </div>

        {/* 右侧机甲团队舞台（总管家居中，获客官与法务官分居两侧约七成高） */}
        <div
          aria-hidden="true"
          className="relative flex min-h-[156px] items-end justify-center gap-4 pt-4 pb-2"
        >
          <div
            className={cn(
              'flex flex-col items-center transition-transform duration-200',
              demoOpen && activeRole === 'acquisition' && '-translate-y-1.5',
            )}
          >
            <AgentMechaAvatar roleCode="acquisition" size="lg" />
            <span className="mt-1 text-label text-content-muted">获客官</span>
          </div>

          <div
            className={cn(
              'relative z-10 flex flex-col items-center transition-transform duration-200',
              demoOpen && activeRole === 'orchestrator' && '-translate-y-1.5',
            )}
          >
            <AgentMechaAvatar roleCode="orchestrator" size="hero" />
            <span className="mt-1 text-label font-medium text-content">AI 经营总管家</span>
          </div>

          <div
            className={cn(
              'flex flex-col items-center transition-transform duration-200',
              demoOpen && activeRole === 'legal' && '-translate-y-1.5',
            )}
          >
            <AgentMechaAvatar roleCode="legal" size="lg" />
            <span className="mt-1 text-label text-content-muted">AI 法务官</span>
          </div>

          {/* 协作交接文件标签（仅示例打开时呈现，随当前步骤平滑平移） */}
          {demoOpen && currentStep ? (
            <div
              className={cn(
                'pointer-events-none absolute top-1 left-1/2 flex items-center gap-1.5 rounded-full border border-brand/25 bg-surface px-2.5 py-1 text-label font-medium text-brand-action shadow-xs transition-transform duration-300',
                activeRole === 'acquisition'
                  ? '-translate-x-[135%]'
                  : activeRole === 'legal'
                    ? 'translate-x-[35%]'
                    : '-translate-x-1/2',
              )}
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="max-w-32 truncate">{currentStep.label}</span>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
