import {
  Check,
  ChevronRight,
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
import { Fragment, type ReactNode } from 'react';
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
  /** Feature 909：新客单行极轻起步条（不嵌套卡片、不打断「问候 → 输入框」主轴） */
  readonly onboarding?: {
    readonly steps: readonly WorkbenchOnboardingStepItem[];
    readonly onDismiss: () => void;
  } | null;
  readonly children?: ReactNode;
}

/**
 * 工作台空态首屏：丝绸徽标 + 问候 + 输入优先；单行极轻起步条与底线 Tab 场景卡位于输入区下方。
 */
export function WorkbenchHero({
  greeting,
  description,
  roleHint,
  onboarding,
  children,
}: WorkbenchHeroProps) {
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
          {children}
          {onboarding && onboarding.steps.length > 0 ? (
            <section
              aria-label="新店 3 步快速上手"
              className="workbench-onboarding-bar"
            >
              <span className="workbench-onboarding-label">
                <span>新手起步</span>
                <span className="font-mono text-caption font-normal tabular-nums text-content-muted">
                  {onboarding.steps.filter((s) => s.done).length}/{onboarding.steps.length}
                </span>
              </span>
              <div className="workbench-onboarding-track">
                {onboarding.steps.map((step, idx) => (
                  <Fragment key={step.id}>
                    {idx > 0 ? (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-content-subtle" aria-hidden="true" />
                    ) : null}
                    <button
                      type="button"
                      data-done={step.done ? 'true' : undefined}
                      title={step.subtitle}
                      onClick={step.onClick}
                      className="workbench-onboarding-node focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      <span className="workbench-onboarding-dot" aria-hidden="true">
                        {step.done ? <Check className="h-3 w-3" strokeWidth={2.5} /> : idx + 1}
                      </span>
                      <span>{step.title}</span>
                    </button>
                  </Fragment>
                ))}
              </div>
              <button
                type="button"
                onClick={onboarding.onDismiss}
                aria-label="收起新手起步条"
                className="ml-auto inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-content-subtle transition-colors hover:bg-surface-subtle hover:text-content focus-visible:outline-2 focus-visible:outline-focus"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </section>
          ) : null}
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
  readonly emphasis?: string;
  readonly description: string;
  readonly prompt: string;
  readonly icon?: IntentStarterIcon;
  /** 仅当依赖外部前置条件（如电脑助手/企微）时展示极淡中性灰标识 */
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

/** 场景化意图卡：左对齐底线 Tab 栏 + 2 行完整展示的纯白克制场景卡 */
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
        <div className="workbench-goal-bar">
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
          <span className="hidden pb-2 text-caption text-content-subtle sm:inline">
            点选填入即可提问
          </span>
        </div>
      ) : null}

      <div
        className="workbench-intent-grid"
        role="group"
        aria-label="快捷意图（点击回填草稿，可修改后发送）"
      >
        {items.map((item) => {
          const Icon = ICON_BY_KIND[item.icon ?? 'campaign'];
          const showPrereq = Boolean(item.readinessHint && !item.readyNow);
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onPick(item.prompt)}
              aria-label={`${item.title}，填入提问：${item.prompt}`}
              className="workbench-intent-card focus-visible:outline-2 focus-visible:outline-focus"
            >
              <span className="workbench-intent-tile" aria-hidden="true">
                <Icon size={16} strokeWidth={1.8} />
              </span>
              <span className="min-w-0 flex-1 text-left">
                <span className="flex items-center justify-between gap-2">
                  <strong className="workbench-intent-title truncate">{item.title}</strong>
                  {showPrereq ? (
                    <span className="workbench-intent-req">{item.readinessHint}</span>
                  ) : null}
                </span>
                <small className="workbench-intent-desc">{item.description || item.prompt}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
