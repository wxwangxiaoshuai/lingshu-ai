import { Heading, IntentStarterGrid, PulseStrip, Text, type PulseStripItem } from '@lingshu/ui';
import type { ReactNode } from 'react';
import type { MerchantRole } from '../../session/merchant-session';
import { getGreetingByHour, getRoleIntentStarters } from './workbench-rules';

export interface WorkbenchEmptyCanvasProps {
  readonly userName?: string;
  readonly role: MerchantRole;
  readonly agentLabel: string;
  readonly composerSlot: ReactNode;
  readonly pulseItems: readonly PulseStripItem[];
  readonly onPickStarter: (prompt: string) => void;
}

/** 工作台去 ERP 化液态首屏：动态问候 → 居中意图组装器 → 「此刻需关注」脉搏带 → 角色自适应意图启动器 */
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

  return (
    <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-10">
      <div className="w-full max-w-[760px] space-y-6">
        <div className="space-y-1.5 text-center">
          <Heading level={2}>{greeting}</Heading>
          <Text tone="muted">
            说出您的经营目标，{agentLabel}将为您拆解步骤、校验合规并协同数字员工完成。
          </Text>
        </div>

        <div>{composerSlot}</div>

        <PulseStrip items={pulseItems} />

        <div className="space-y-2.5 pt-2">
          <Text size="label" tone="muted">
            快速开始
          </Text>
          <IntentStarterGrid items={starters} onPick={onPickStarter} />
        </div>
      </div>
    </div>
  );
}
