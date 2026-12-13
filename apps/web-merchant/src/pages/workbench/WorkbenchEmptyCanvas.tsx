import { IntentStarterGrid, PulseStrip, WorkbenchHero, type PulseStripItem } from '@lingshu/ui';
import type { ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { getGreetingByHour, getRoleIntentStarters } from './workbench-rules';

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
  const greeting = getGreetingByHour(new Date().getHours(), userName);
  const starters = getRoleIntentStarters(role);
  const subtitle =
    agentLabel === 'AI 经营总管家'
      ? '今天想先推进哪件经营大事？告诉我目标，剩下的交给我来拆解执行。'
      : `告诉我你想达成的目标，${agentLabel}随时为你拆解并推进。`;

  return (
    <div className="flex flex-1 flex-col items-center overflow-y-auto px-6 pb-16 pt-16">
      <div className="flex w-full max-w-[760px] flex-col items-stretch">
        <WorkbenchHero greeting={greeting} description={subtitle}>
          {composerSlot}
        </WorkbenchHero>

        {pulseItems.length > 0 ? (
          <div className="mt-5 flex justify-center">
            <PulseStrip items={pulseItems} density="compact" />
          </div>
        ) : null}

        <div className="mt-6">
          <IntentStarterGrid items={starters} onPick={onPickStarter} />
        </div>
      </div>
    </div>
  );
}
