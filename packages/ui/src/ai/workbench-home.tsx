import { useId, type ReactNode } from 'react';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';
import { WorkbenchStarterArt } from './workbench-starter-art.js';
import { cn } from '../utils/cn.js';

export interface WorkbenchHeroProps {
  readonly greeting: string;
  readonly description: string;
  readonly children?: ReactNode;
}

/**
 * 工作台空态首屏（对齐 workbench.html 输入优先）：
 * 只展示居中眨眼的总管家，两侧机甲留到对话协作里再出现。
 */
export function WorkbenchHero({ greeting, description, children }: WorkbenchHeroProps) {
  return (
    <div className="workbench-home-stage h-full min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col justify-center">
        <div className="workbench-home-column mx-auto flex w-full max-w-[760px] flex-col px-4 py-8">
          <div className="mb-6 flex w-full flex-col items-center text-center">
            <div className="workbench-hero-art" aria-hidden="true">
              <div className="workbench-hero-orbit" />
              <AgentMechaAvatar
                roleCode="orchestrator"
                size="stage"
                animated
                className="workbench-mecha-center"
              />
            </div>
            <h2 className="text-workbench-greeting">{greeting}</h2>
            <p className="mt-1 text-section text-content-muted">{description}</p>
          </div>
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
  | 'reply';

export interface IntentStarterItem {
  readonly id: string;
  readonly title: string;
  /** 句中被浅色笔触托起的后半句；缺省时整句作为强调 */
  readonly emphasis?: string;
  readonly description: string;
  readonly prompt: string;
  readonly icon?: IntentStarterIcon;
}

const ART_BY_ICON: Record<IntentStarterIcon, 'megaphone' | 'growth' | 'shield'> = {
  campaign: 'megaphone',
  video: 'megaphone',
  note: 'megaphone',
  analytics: 'growth',
  leads: 'growth',
  crm: 'growth',
  compliance: 'shield',
  reply: 'shield',
};

const TONE_BY_ART = {
  megaphone: '',
  growth: 'workbench-starter-mint',
  shield: 'workbench-starter-sky',
} as const;

/** 三张横向紧凑任务卡：点击只回传草稿，不发送 */
export function IntentStarterGrid({
  items,
  onPick,
}: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string) => void;
}) {
  const baseId = useId().replace(/:/g, '');

  return (
    <div className="workbench-starter-grid" role="group" aria-label="从一个问题开始">
      {items.map((item) => {
        const art = ART_BY_ICON[item.icon ?? 'campaign'];
        const emphasis = item.emphasis ?? item.title;
        const lead = item.emphasis ? item.title : '';
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onPick(item.prompt)}
            className={cn('workbench-starter focus-visible:outline-2 focus-visible:outline-focus', TONE_BY_ART[art])}
          >
            <WorkbenchStarterArt kind={art} uid={`${baseId}-${item.id}`} />
            <span>
              {lead ? <span>{lead}</span> : null}
              <strong className="workbench-starter-mark">{emphasis}</strong>
            </span>
          </button>
        );
      })}
    </div>
  );
}
