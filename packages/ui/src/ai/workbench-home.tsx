import {
  ArrowUpRight, ChevronRight, CircleCheck, HandCoins, MousePointerClick, Undo2, WifiOff, X,
} from 'lucide-react';
import { Fragment, memo, useId, type KeyboardEvent, type ReactNode } from 'react';
import { WorkbenchSilkWave } from './workbench-silk-mark.js';
import { OnboardingRocket, WorkbenchShop } from './workbench-shop.js';
import { WorkbenchSceneArt } from './workbench-scene-art.js';

export interface WorkbenchOnboardingStepItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly done: boolean;
  readonly onClick: () => void;
}

interface Onboarding {
  readonly steps: readonly WorkbenchOnboardingStepItem[];
  readonly activeId?: string | undefined;
  readonly onDismiss: () => void;
}

export interface WorkbenchHeroProps {
  readonly greeting: string;
  readonly description?: ReactNode;
  readonly roleHint?: string;
  readonly onRestoreGuide?: (() => void) | undefined;
  readonly onboarding?: Onboarding | null;
  readonly children?: ReactNode;
}

// 引导可以任选一项，选中的示例和已完成的步骤分别呈现。
function OnboardingGuide({ steps, activeId, onDismiss }: Onboarding) {
  const current = activeId ?? steps.find(step => !step.done)?.id;
  const doneCount = steps.filter(s => s.done).length;
  return (
    <section aria-label="新店 3 步快速上手" className="workbench-onboarding-bar">
      <span className="workbench-onboarding-label">
        <OnboardingRocket />
        <span className="workbench-onboarding-title">新手起步</span>
        <span className="workbench-progress-num" role="status" aria-label={`已完成 ${doneCount} 步，共 ${steps.length} 步`}>
          {doneCount}/{steps.length}
        </span>
      </span>
      <div className="workbench-onboarding-track">
        {steps.map((step, index) => (
          <Fragment key={step.id}>
            {index > 0 && <span className="workbench-wire" aria-hidden="true" />}
            <button type="button" data-done={step.done} title={step.subtitle}
              aria-current={current === step.id ? 'step' : undefined}
              aria-label={step.done ? step.title + '，已完成' : step.title}
              onClick={step.onClick} className="workbench-onboarding-node">
              {step.done ? (
                <CircleCheck size={20} strokeWidth={1.85} aria-hidden="true" />
              ) : (
                <span className="workbench-step-index" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
              )}
              <span>{step.title}</span>
            </button>
          </Fragment>
        ))}
      </div>
      <button type="button" onClick={onDismiss} aria-label="收起新手起步条" title="收起新手起步条"
        className="workbench-guide-close">
        <X size={15} aria-hidden="true" />
      </button>
    </section>
  );
}

const WelcomeArt = memo(function WelcomeArt() {
  return <div className="workbench-sky" aria-hidden="true"><WorkbenchSilkWave /><WorkbenchShop /></div>;
});

export function WorkbenchHero({ greeting, description, roleHint, onboarding, onRestoreGuide, children }: WorkbenchHeroProps) {
  return (
    <div className="workbench-home-stage h-full min-h-0 flex-1 overflow-y-auto">
      <div className="workbench-welcome mx-auto flex flex-col">
        <div className="workbench-welcome-hero">
          <WelcomeArt />
          <div className="workbench-salute">
            <h2 title={greeting}>{greeting}</h2>
            {roleHint && <span className="sr-only">{roleHint}</span>}
            <p>{description ?? (
              <>
                <span className="block">系统里的任何问题都可以<strong>问我</strong>，</span>
                <span className="block">任何功能都可以<strong>交给我操作</strong>。</span>
              </>
            )}</p>
            {onRestoreGuide && <button className="workbench-home-link" type="button" onClick={onRestoreGuide}>
              <Undo2 size={14} aria-hidden="true" />恢复新手引导
            </button>}
          </div>
        </div>
        {onboarding?.steps.length ? <OnboardingGuide {...onboarding} /> : null}
        {children}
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

interface GoalTabsProps {
  readonly goals: readonly IntentGoalTab[];
  readonly selected: string | undefined;
  readonly select: (goalId: string) => void;
  readonly group: string;
}

function GoalTabs({ goals, selected, select, group }: GoalTabsProps) {
  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const positions: Record<string, number> = {
      ArrowLeft: (index + goals.length - 1) % goals.length, ArrowRight: (index + 1) % goals.length,
      Home: 0, End: goals.length - 1,
    };
    const target = goals[positions[event.key] ?? -1];
    if (!target) return;
    event.preventDefault();
    select(target.id);
    document.getElementById(group + target.id)?.focus();
  }
  return (
    <div className="workbench-goal-bar">
      <div className="workbench-goal-tabs" role="tablist" aria-label="按经营目标浏览快捷场景">
        {goals.map((goal, idx) => (
          <button key={goal.id} type="button" role="tab" aria-selected={goal.id === selected}
            tabIndex={goal.id === selected ? 0 : -1} id={group + goal.id} aria-controls={group}
            onClick={() => select(goal.id)} onKeyDown={e => move(e, idx)}
            className="workbench-goal-pill">{goal.label}</button>
        ))}
      </div>
      <span className="workbench-goal-tip">
        <MousePointerClick size={15} aria-hidden="true" />
        <span>点选填入，发送前可修改</span>
      </span>
    </div>
  );
}

export function IntentStarterGrid({ items, onPick, goals, activeGoalId, onSelectGoal }: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string, id: string) => void;
  readonly goals?: readonly IntentGoalTab[];
  readonly activeGoalId?: string;
  readonly onSelectGoal?: (goalId: string) => void;
}) {
  const group = useId();
  const tabs = goals?.length ? onSelectGoal : undefined;
  return (
    <div className="workbench-ideas">
      {tabs && goals && <GoalTabs goals={goals} selected={activeGoalId} select={tabs} group={group} />}
      <div className="workbench-intent-grid" id={group}
        role={tabs ? 'tabpanel' : 'group'} aria-labelledby={tabs && activeGoalId ? group + activeGoalId : undefined}
        aria-label="快捷意图（点击回填草稿，可修改后发送）">
        {items.map(item => (
          <button key={item.id} type="button" onClick={() => onPick(item.prompt, item.id)}
            aria-label={`${item.title}，${item.readyNow ? '' : item.readinessHint ?? ''}填入提问：${item.prompt}`}
            className="workbench-intent-card">
            <WorkbenchSceneArt kind={item.icon ?? 'campaign'} />
            <ArrowUpRight size={17} aria-hidden="true" />
            <span className="workbench-intent-copy">
              <strong>{item.title}</strong>
              {item.readinessHint && !item.readyNow && <em>{item.readinessHint}</em>}
              <small>{item.description || item.prompt}</small>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function WorkbenchRestoreDraft({ onRestore }: { readonly onRestore: () => void }) {
  return (
    <button className="workbench-home-link" type="button" onClick={onRestore} aria-label="恢复原稿">
      <Undo2 size={15} aria-hidden="true" /><span>恢复原稿</span>
    </button>
  );
}

export function WorkbenchHomeNotice({ credit, hasDraft, onRecharge, onRestore, onReconnect }: {
  readonly credit: boolean;
  readonly hasDraft: boolean;
  readonly onRecharge?: (() => void) | undefined;
  readonly onRestore?: (() => void) | undefined;
  readonly onReconnect?: (() => void) | undefined;
}) {
  const warning = credit || Boolean(onReconnect);
  if (!warning && !onRestore) return null;
  const Icon = onReconnect ? WifiOff : credit ? HandCoins : Undo2;
  const notice = onReconnect ? '网络已断开，可继续编辑' : onRecharge ? '积分不足，充值后可发送' : '积分不足，请联系老板充值';
  return (
    <div className="workbench-home-notice" role={warning ? 'alert' : 'status'} aria-live="polite">
      <Icon size={17} aria-hidden="true" />
      <span>{warning ? notice + (hasDraft ? '。刷新会清空输入' : '') : '已填入示例，发送前可以修改。'}</span>
      {onReconnect ? (
        <button type="button" className="workbench-home-link" onClick={onReconnect}>
          重新连接<ChevronRight size={14} aria-hidden="true" />
        </button>
      ) : credit && onRecharge && (
        <button type="button" className="workbench-home-link" aria-label="去充值，前往订阅与账本" onClick={onRecharge}>
          去充值<ChevronRight size={14} aria-hidden="true" />
        </button>
      )}
      {!warning && onRestore && <WorkbenchRestoreDraft onRestore={onRestore} />}
    </div>
  );
}
