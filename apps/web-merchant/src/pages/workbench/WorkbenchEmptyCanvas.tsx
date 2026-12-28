import {
  IntentStarterGrid,
  PulseStrip,
  WorkbenchHero,
  type PulseStripItem,
  type WorkbenchOnboardingStepItem,
} from '@lingshu/ui';
import { useEffect, useState, type ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import {
  getDefaultWorkbenchGoal,
  getGoalIntentStarters,
  getWorkbenchGreeting,
  getWorkbenchRoleHint,
  WORKBENCH_GOAL_TABS,
  type WorkbenchGoalId,
} from './workbench-rules';

export interface WorkbenchEmptyCanvasProps {
  readonly userName?: string;
  readonly role: MerchantRole;
  readonly agentLabel: string;
  readonly industry?: string | null;
  readonly composerSlot: ReactNode;
  /** 仅放 info / warning 等软脉搏；危险告警应走页头，避免切在画布中轴 */
  readonly pulseItems: readonly PulseStripItem[];
  /** Feature 909：新客 3 步极简起步条 */
  readonly onboarding?: {
    readonly steps: readonly WorkbenchOnboardingStepItem[];
    readonly onDismiss: () => void;
  } | null;
  readonly onPickStarter: (prompt: string) => void;
}

/** 工作台空态首屏：丝绸徽标 → 问候 → 3 步起步条/脉搏 → 输入坞 → 4 大经营目标行业自适应场景卡 */
export function WorkbenchEmptyCanvas({
  userName,
  role,
  agentLabel,
  industry,
  composerSlot,
  pulseItems,
  onboarding,
  onPickStarter,
}: WorkbenchEmptyCanvasProps) {
  const greeting = getWorkbenchGreeting(userName);
  const [activeGoal, setActiveGoal] = useState<WorkbenchGoalId>(() => getDefaultWorkbenchGoal(role));

  useEffect(() => {
    setActiveGoal(getDefaultWorkbenchGoal(role));
  }, [role]);

  const starters = getGoalIntentStarters(activeGoal, industry);
  const subtitle =
    agentLabel === 'AI 经营总管家' ? '今天想先推进哪件事？' : `${agentLabel}在，今天想先推进哪件事？`;

  return (
    <WorkbenchHero
      greeting={greeting}
      description={subtitle}
      roleHint={getWorkbenchRoleHint(role)}
      onboarding={onboarding}
    >
      {pulseItems.length > 0 ? <PulseStrip items={pulseItems} /> : null}
      {composerSlot}
      <IntentStarterGrid
        goals={WORKBENCH_GOAL_TABS}
        activeGoalId={activeGoal}
        onSelectGoal={(id) => setActiveGoal(id as WorkbenchGoalId)}
        items={starters}
        onPick={onPickStarter}
      />
    </WorkbenchHero>
  );
}
