import {
  Check,
  FileText,
  MessageSquarePlus,
  Scissors,
  Search,
  SendHorizontal,
  ShieldCheck,
  Store,
  X,
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode } from 'react';
import { WorkbenchSilkMark, WorkbenchSilkWave } from './workbench-silk-mark.js';

export interface WorkbenchOnboardingStepItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly done: boolean;
  readonly onClick: () => void;
}

export interface WorkbenchHeroProps {
  readonly greeting: string;
  readonly description: string;
  readonly roleHint?: string;
  /** Feature 909：新客 3 步极简起步条（未完成且未收起时展示，绝不弹遮罩） */
  readonly onboarding?: {
    readonly steps: readonly WorkbenchOnboardingStepItem[];
    readonly onDismiss: () => void;
  } | null;
  readonly children?: ReactNode;
}

/**
 * 工作台空态首屏：丝绸徽标 + 两侧波面，输入优先，起步条与 4 目标场景卡清晰分层。
 */
export function WorkbenchHero({
  greeting,
  description,
  roleHint,
  onboarding,
  children,
}: WorkbenchHeroProps) {
  const completedCount = onboarding ? onboarding.steps.filter((s) => s.done).length : 0;

  return (
    <div className="workbench-home-stage h-full min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col items-center">
        <div className="workbench-home-column workbench-welcome mx-auto flex flex-col">
          <div className="workbench-sky" aria-hidden="true">
            <WorkbenchSilkWave />
            <WorkbenchSilkMark />
          </div>
          <h2 className="text-workbench-greeting text-center">{greeting}</h2>
          <p className="workbench-welcome-sub text-center">
            {description}
            {roleHint ? <span className="workbench-role-hint"> · {roleHint}</span> : null}
          </p>
          {onboarding && onboarding.steps.length > 0 ? (
            <section
              aria-label="新店 3 步快速上手"
              className="workbench-onboarding-strip mb-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-label font-medium text-content">
                  <span>3 分钟快速上手</span>
                  <span className="font-mono text-caption tabular-nums text-content-muted">
                    已完成 {completedCount}/{onboarding.steps.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onboarding.onDismiss}
                  aria-label="收起新手起步条"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-content-muted transition-colors hover:bg-surface-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
                >
                  <span>收起</span>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
              <div className="workbench-onboarding-steps">
                {onboarding.steps.map((step, idx) => (
                  <button
                    key={step.id}
                    type="button"
                    data-done={step.done ? 'true' : undefined}
                    onClick={step.onClick}
                    className="workbench-onboarding-step focus-visible:outline-2 focus-visible:outline-focus"
                  >
                    <span className="workbench-onboarding-badge" aria-hidden="true">
                      {step.done ? <Check className="h-3.5 w-3.5" strokeWidth={2.5} /> : idx + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label font-semibold text-content">
                        {step.title}
                      </span>
                      <span className="block truncate text-caption text-content-muted">
                        {step.subtitle}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}

export type IntentStarterIcon =
  | 'campaign'
  | 'analytics'
  | 'compliance'
  | 'crm'
  | 'note'
  | 'leads'
  | 'video'
  | 'reply'
  | 'search'
  | 'send'
  | 'store'
  | 'message'
  | 'scissors'
  | 'file';

export interface IntentStarterItem {
  readonly id: string;
  readonly title: string;
  /** 句中被浅色笔触托起的后半句；缺省时整句作为强调 */
  readonly emphasis?: string;
  readonly description: string;
  readonly prompt: string;
  readonly icon?: IntentStarterIcon;
  /** 前置预期轻标签（如「可直接体验」「需连电脑助手」「需连企微」） */
  readonly readinessHint?: string;
  readonly readyNow?: boolean;
}

export interface IntentGoalTab {
  readonly id: string;
  readonly label: string;
}

const ICON_BY_KIND: Record<IntentStarterIcon, LucideIcon> = {
  campaign: SendHorizontal,
  send: SendHorizontal,
  analytics: Search,
  search: Search,
  compliance: ShieldCheck,
  reply: ShieldCheck,
  crm: Store,
  store: Store,
  note: SendHorizontal,
  leads: MessageSquarePlus,
  message: MessageSquarePlus,
  video: Scissors,
  scissors: Scissors,
  file: FileText,
};

/** 场景化意图卡：支持上方 4 目标轻胶囊切换 + 前置预期标识，点击回填草稿 */
export function IntentStarterGrid({
  items,
  onPick,
  goals,
  activeGoalId,
  onSelectGoal,
}: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string) => void;
  readonly goals?: readonly IntentGoalTab[];
  readonly activeGoalId?: string;
  readonly onSelectGoal?: (goalId: string) => void;
}) {
  return (
    <div>
      {goals && goals.length > 0 && onSelectGoal ? (
        <div
          className="workbench-goal-tabs"
          role="tablist"
          aria-label="按经营目标浏览快捷场景"
        >
          {goals.map((goal) => {
            const selected = goal.id === activeGoalId;
            return (
              <button
                key={goal.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelectGoal(goal.id)}
                className="workbench-goal-pill focus-visible:outline-2 focus-visible:outline-focus"
              >
                {goal.label}
              </button>
            );
          })}
        </div>
      ) : null}

      <div
        className="workbench-intent-grid"
        role="group"
        aria-label="快捷意图（点击回填草稿，可修改后发送）"
      >
        {items.map((item) => {
          const Icon = ICON_BY_KIND[item.icon ?? 'campaign'];
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onPick(item.prompt)}
              aria-label={`${item.title}，填入提问：${item.prompt}`}
              className="workbench-intent-card focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="workbench-intent-tile" aria-hidden="true">
                <Icon size={17} strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <strong className="workbench-intent-title">{item.title}</strong>
                <small className="workbench-intent-desc">{item.description || item.prompt}</small>
                {item.readinessHint ? (
                  <span
                    className="workbench-intent-badge"
                    data-ready={item.readyNow ? 'true' : undefined}
                  >
                    {item.readinessHint}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
