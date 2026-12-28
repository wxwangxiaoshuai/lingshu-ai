import { IntentStarterGrid, PulseStrip, WorkbenchHero, type PulseStripItem } from '@lingshu/ui';
import type { ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { getRoleIntentStarters, getWorkbenchGreeting, getWorkbenchRoleHint } from './workbench-rules';

export interface WorkbenchEmptyCanvasProps {
  readonly userName?: string;
  readonly role: MerchantRole;
  readonly agentLabel: string;
  readonly composerSlot: ReactNode;
  /** 仅放 info / warning 等软脉搏；危险告警应走页头，避免切在画布中轴 */
  readonly pulseItems: readonly PulseStripItem[];
  readonly onPickStarter: (prompt: string) => void;
}

/** 工作台空态首屏：丝绸徽标 → 问候 → 脉搏 → 输入坞 → 角色意图卡 */
export function WorkbenchEmptyCanvas({
  userName,
  role,
  agentLabel,
  composerSlot,
  pulseItems,
  onPickStarter,
}: WorkbenchEmptyCanvasProps) {
  const greeting = getWorkbenchGreeting(userName);
  const starters = getRoleIntentStarters(role);
  const subtitle =
    agentLabel === 'AI 经营总管家' ? '今天想先推进哪件事？' : `${agentLabel}在，今天想先推进哪件事？`;

  return (
    <WorkbenchHero greeting={greeting} description={subtitle} roleHint={getWorkbenchRoleHint(role)}>
      {pulseItems.length > 0 ? <PulseStrip items={pulseItems} /> : null}
      {composerSlot}
      <IntentStarterGrid items={starters} onPick={onPickStarter} />
    </WorkbenchHero>
  );
}
