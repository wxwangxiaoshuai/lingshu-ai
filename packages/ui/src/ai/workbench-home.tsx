import {
  FileText,
  MessageSquarePlus,
  Scissors,
  Search,
  SendHorizontal,
  ShieldCheck,
  Store,
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode } from 'react';
import { WorkbenchSilkMark, WorkbenchSilkWave } from './workbench-silk-mark.js';

export interface WorkbenchHeroProps {
  readonly greeting: string;
  readonly description: string;
  readonly roleHint?: string;
  readonly children?: ReactNode;
}

/**
 * 工作台空态首屏：丝绸徽标 + 两侧波面，输入优先，意图卡在输入坞下方。
 */
export function WorkbenchHero({ greeting, description, roleHint, children }: WorkbenchHeroProps) {
  return (
    <div className="workbench-home-stage h-full min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-h-full flex-col items-center">
        <div className="workbench-home-column workbench-welcome mx-auto flex flex-col">
          <div className="workbench-sky" aria-hidden="true">
            <WorkbenchSilkWave />
            <WorkbenchSilkMark />
          </div>
          <h2 className="text-workbench-greeting text-center">{greeting}</h2>
          <p className="workbench-welcome-sub text-center">
            {description}
            {roleHint ? <span className="workbench-role-hint"> · {roleHint}</span> : null}
          </p>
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
  /** 句中被浅色笔触托起的后半句；缺省时整句作为强调 */
  readonly emphasis?: string;
  readonly description: string;
  readonly prompt: string;
  readonly icon?: IntentStarterIcon;
}

const ICON_BY_KIND: Record<IntentStarterIcon, LucideIcon> = {
  campaign: SendHorizontal,
  send: SendHorizontal,
  analytics: Search,
  search: Search,
  compliance: ShieldCheck,
  reply: ShieldCheck,
  crm: Store,
  store: Store,
  note: SendHorizontal,
  leads: MessageSquarePlus,
  message: MessageSquarePlus,
  video: Scissors,
  scissors: Scissors,
  file: FileText,
};

/** 三张意图卡：图标块 + 标题 + 提问摘要，点击只回填草稿 */
export function IntentStarterGrid({
  items,
  onPick,
}: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string) => void;
}) {
  return (
    <div className="workbench-intent-grid" role="group" aria-label="快捷意图（点击回填草稿，可修改后发送）">
      {items.map((item) => {
        const Icon = ICON_BY_KIND[item.icon ?? 'campaign'];
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onPick(item.prompt)}
            aria-label={`${item.title}，填入提问：${item.prompt}`}
            className="workbench-intent-card focus-visible:outline-2 focus-visible:outline-focus"
          >
            <span className="workbench-intent-tile" aria-hidden="true">
              <Icon size={17} strokeWidth={1.8} />
            </span>
            <span className="min-w-0 flex-1 text-left">
              <strong className="workbench-intent-title">{item.title}</strong>
              <small className="workbench-intent-desc">{item.description || item.prompt}</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
