import { Heading, IntentStarterGrid, PulseStrip, Text, type PulseStripItem } from '@lingshu/ui';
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

/** 工作台去 ERP 化液态首屏：轻问候 → 居中意图舞台 → 软脉搏 → 轻量意图启动条 */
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
    <div className="flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 py-12">
      <div className="flex w-full max-w-[680px] flex-col items-stretch">
        <div className="mb-8 space-y-2 text-center">
          <Heading level={2}>{greeting}</Heading>
          <Text tone="muted" className="mx-auto max-w-[28rem]">
            直接说出目标，{agentLabel}会拆解步骤并协同数字员工完成。
          </Text>
        </div>

        <div className="mb-6">{composerSlot}</div>

        {pulseItems.length > 0 ? (
          <div className="mb-7 flex justify-center">
            <PulseStrip items={pulseItems} density="compact" />
          </div>
        ) : null}

        <div className="mt-2 space-y-2">
          <Text size="label" tone="subtle" className="px-1">
            或从这里开始
          </Text>
          <IntentStarterGrid items={starters} onPick={onPickStarter} />
        </div>
      </div>
    </div>
  );
}
