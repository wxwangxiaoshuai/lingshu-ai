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
              <WorkbenchHeroWave />
              <div className="workbench-hero-orbit" />
              <AgentMechaAvatar
                roleCode="orchestrator"
                size="stage"
                animated
                className="workbench-mecha-center"
              />
            </div>
            <h2 className="text-workbench-greeting">{greeting}</h2>
            <p className="mt-1 text-workbench-lead">{description}</p>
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

/** 与设计稿同一组曲线：左右声波，中心留白给总管家。 */
function WorkbenchHeroWave() {
  const gradientId = useId().replace(/:/g, '');
  const lines = Array.from({ length: 36 }, (_, index) => {
    const t = index / 35;
    const d = `M-10 ${50 + t * 150} C200 ${310 - 350 * t} 306 ${20 + 280 * t} 550 155 S850 ${320 - t * 345} 950 ${154 - 60 * t} S1140 ${45 + t * 256} 1220 ${74 + 110 * t}`;
    return (
      <path
        key={index}
        d={d}
        strokeWidth={index % 8 === 0 ? 1.4 : 0.75}
        opacity={0.17 + 0.25 * t}
      />
    );
  });
  return (
    <svg
      viewBox="0 0 1200 280"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="workbench-hero-wave"
    >
      <defs>
        <linearGradient id={gradientId}>
          <stop stopColor="var(--ref-wb-ribbon-0)" />
          <stop offset="0.46" stopColor="var(--ref-wb-ribbon-1)" />
          <stop offset="0.78" stopColor="var(--ref-wb-ribbon-2)" />
          <stop offset="1" stopColor="var(--ref-wb-ribbon-3)" />
        </linearGradient>
      </defs>
      <g fill="none" stroke={`url(#${gradientId})`} className="workbench-hero-wave-lines">
        {lines}
      </g>
    </svg>
  );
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
