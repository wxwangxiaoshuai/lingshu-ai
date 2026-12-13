import { IntentStarterGrid, PulseStrip, WorkbenchHero, type PulseStripItem } from '@lingshu/ui';
import type { ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { getRoleIntentStarters, getWorkbenchGreeting } from './workbench-rules';

export interface WorkbenchEmptyCanvasProps {
  readonly userName?: string;
  readonly role: MerchantRole;
  readonly agentLabel: string;
  readonly composerSlot: ReactNode;
  /** 仅放 info / warning 等软脉搏；危险告警应走页头，避免切在画布中轴 */
  readonly pulseItems: readonly PulseStripItem[];
  readonly onPickStarter: (prompt: string) => void;
}

/** 工作台去 ERP 化液态首屏：灵枢机器人主视觉 → 通用聊天输入舞台 → 软脉搏 → 语义对齐的意图启动卡 */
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
    <WorkbenchHero greeting={greeting} description={subtitle}>
      {pulseItems.length > 0 ? (
        <div className="mb-3 flex justify-center">
          <PulseStrip items={pulseItems} density="compact" />
        </div>
      ) : null}
      {composerSlot}
      <div className="mt-5">
        <IntentStarterGrid items={starters} onPick={onPickStarter} />
      </div>
    </WorkbenchHero>
  );
}
