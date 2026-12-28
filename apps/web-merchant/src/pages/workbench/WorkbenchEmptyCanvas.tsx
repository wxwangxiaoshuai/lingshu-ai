import {
  IntentStarterGrid,
  WorkbenchHero,
  type WorkbenchHeroProps,
} from '@lingshu/ui';
import { useEffect, useState, type ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import {
  getDefaultWorkbenchGoal,
  getGoalIntentStarters,
  getGreetingByHour,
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
  readonly onboarding: WorkbenchHeroProps['onboarding'];
  readonly onRestoreGuide?: (() => void) | undefined;
  readonly desktopReady: boolean;
  readonly onPickStarter: (prompt: string, id: string) => void;
}

/** 门店欢迎区、轻量任务引导、真实输入框和角色对应的经营场景。 */
export function WorkbenchEmptyCanvas({
  userName,
  role,
  agentLabel,
  industry,
  composerSlot,
  onboarding,
  desktopReady,
  onRestoreGuide,
  onPickStarter,
}: WorkbenchEmptyCanvasProps) {
  const greeting = getGreetingByHour(new Date().getHours(), userName?.trim());
  const [activeGoal, setActiveGoal] = useState<WorkbenchGoalId>(() => getDefaultWorkbenchGoal(role));

  useEffect(() => {
    setActiveGoal(getDefaultWorkbenchGoal(role));
  }, [role]);

  const starters = getGoalIntentStarters(activeGoal, industry, desktopReady);
  return (
    <WorkbenchHero
      greeting={greeting}
      description={agentLabel === 'AI 经营总管家' ? undefined : `${agentLabel}在，今天想先推进哪件事？`}
      onRestoreGuide={onRestoreGuide}
      roleHint={getWorkbenchRoleHint(role)}
      onboarding={onboarding ?? null}
    >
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
