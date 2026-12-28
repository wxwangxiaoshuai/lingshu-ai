import { History, Sparkles } from 'lucide-react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';
import { cn } from '../utils/cn.js';
import { SessionActions, type SessionActionsProps } from './session-actions.js';

export interface WorkbenchCanvasPlanPill {
  readonly label: string;
  readonly tooltip?: string;
  readonly tone: 'blue' | 'orange' | 'red';
  readonly pulsing?: boolean;
  readonly onClick: () => void;
}

export interface WorkbenchCanvasBarProps {
  readonly title?: string;
  readonly readonly?: boolean;
  readonly railOpen: boolean;
  readonly onToggleRail?: () => void;
  readonly onCreateNew?: () => void;
  readonly menu?: Omit<SessionActionsProps, 'title' | 'triggerLabel'>;
  /** 会话级未完结任务计划轻量胶囊（位于画布顶栏右侧，不挤占输入热区） */
  readonly activePlanPill?: WorkbenchCanvasPlanPill | null;
}

/** 对话画布标题栏：会话名与选项；会话栏收起时补回展开与新会话入口 */
export function WorkbenchCanvasBar({
  title,
  readonly = false,
  railOpen,
  onToggleRail,
  onCreateNew,
  menu,
  activePlanPill,
}: WorkbenchCanvasBarProps) {
  const showRailToggle = !railOpen && Boolean(onToggleRail);
  const showQuickNew = !railOpen && Boolean(title) && Boolean(onCreateNew);
  if (!title && !showRailToggle) return null;

  return (
    <header className="workbench-canvas-bar">
      {showRailToggle ? (
        <Button type="button" variant="ghost" size="sm" aria-label="展开会话栏" onClick={onToggleRail}>
          <History className="h-4 w-4" aria-hidden="true" />
          <span>会话栏</span>
        </Button>
      ) : null}
      {showQuickNew ? (
        <Button
          type="button"
          variant="primary"
          size="sm"
          aria-label="新会话"
          className="workbench-canvas-new"
          onClick={onCreateNew}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>新会话</span>
        </Button>
      ) : null}
      {title ? <div className="workbench-canvas-bar-title">{title}</div> : null}
      {title && readonly ? <StatusBadge tone="gray">只读</StatusBadge> : null}
      {title && !readonly && menu ? (
        <SessionActions {...menu} title={title} triggerLabel="会话选项" />
      ) : null}
      {activePlanPill ? (
        <button
          type="button"
          onClick={activePlanPill.onClick}
          title={activePlanPill.tooltip}
          className="workbench-exec-pill ml-auto shrink-0 focus-visible:outline-2 focus-visible:outline-focus"
        >
          <span
            className={cn(
              'h-2 w-2 shrink-0 rounded-full',
              activePlanPill.tone === 'orange'
                ? 'bg-warning'
                : activePlanPill.tone === 'red'
                  ? 'bg-danger'
                  : 'bg-brand',
              activePlanPill.pulsing && 'motion-safe:animate-pulse',
            )}
            aria-hidden="true"
          />
          <span className="tabular-nums">{activePlanPill.label}</span>
        </button>
      ) : null}
    </header>
  );
}
