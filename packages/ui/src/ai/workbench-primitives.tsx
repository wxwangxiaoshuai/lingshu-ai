import { SessionActions, type SessionActionsProps } from './session-actions.js';
import { ArrowDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { type DragEvent, type ReactNode } from 'react';
import { Button } from '../button.js';
import { Tooltip } from '../overlays.js';
import { cn } from '../utils/cn.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

export interface WorkbenchLayoutProps {
  /** 可选左侧会话轨道；不传时自动退化为无会话栏的单轴沉浸式画布 */
  readonly sidebar?: ReactNode;
  readonly sidebarOpen?: boolean;
  /** 桌面端分割线微浮收起/展开把手回调 */
  readonly onToggleSidebar?: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}

/** 工作台双栏画布：240px 会话轨道 + 纯白阅读区；分割线边缘微浮把手控制收起/展开，窄屏轨道展开时独占主区 */
export function WorkbenchLayout({
  sidebar,
  sidebarOpen = false,
  onToggleSidebar,
  children,
  className,
}: WorkbenchLayoutProps) {
  const railOpen = Boolean(sidebar && sidebarOpen);
  return (
    <div className={cn('relative flex h-full min-h-0 w-full overflow-hidden bg-surface', className)}>
      {railOpen ? (
        <aside
          aria-label="历史会话列表"
          className="relative flex w-workbench-rail shrink-0 flex-col border-r border-hairline bg-workbench-rail max-sm:w-full"
        >
          {sidebar}
          {onToggleSidebar ? (
            <button
              type="button"
              aria-label="收起会话列表"
              title="收起会话列表"
              aria-expanded={true}
              onClick={onToggleSidebar}
              className="absolute -right-3 top-4 z-20 hidden size-6 items-center justify-center rounded-full border border-hairline bg-surface text-content-muted shadow-xs transition-[color,background-color,border-color,box-shadow] duration-fast hover:border-control-outline hover:text-brand focus-visible:outline-2 focus-visible:outline-focus sm:inline-flex"
            >
              <ChevronLeft className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </aside>
      ) : null}
      <div className={cn('relative flex min-w-0 flex-1 flex-col overflow-hidden', railOpen && 'max-sm:hidden')}>
        {sidebar && !railOpen && onToggleSidebar ? (
          <button
            type="button"
            aria-label="展开会话列表"
            title="展开会话列表"
            aria-expanded={false}
            onClick={onToggleSidebar}
            className="absolute left-0 top-4 z-20 inline-flex h-8 w-5 items-center justify-center rounded-r-full border-y border-r border-hairline bg-surface text-content-muted shadow-xs transition-[color,background-color,border-color,width] duration-fast hover:w-6 hover:border-control-outline hover:text-brand focus-visible:outline-2 focus-visible:outline-focus"
          >
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        {children}
      </div>
    </div>
  );
}

export interface SessionListItemProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly active?: boolean;
  readonly hasActiveRun?: boolean;
  readonly hasPendingApproval?: boolean;
  readonly unread?: boolean;
  readonly archived?: boolean;
  /** 是否启用悬停右侧浮层展示完整标题（需外层包裹 TooltipProvider） */
  readonly showTooltip?: boolean;
  readonly onSelect: () => void;
  readonly menu?: Omit<SessionActionsProps, 'title' | 'archived' | 'running'>;
  readonly actions?: ReactNode;
}

/** 会话轨道列表项：单行截断不换行，悬停右侧展示完整标题；支持运行中呼吸点、待审批暖橙点与新结果未读点 */
export function SessionListItem({
  title,
  subtitle,
  active = false,
  hasActiveRun = false,
  hasPendingApproval = false,
  unread = false,
  archived = false,
  showTooltip = false,
  onSelect,
  menu,
  actions,
}: SessionListItemProps) {
  const triggerButton = (
    <button
      type="button"
      onClick={onSelect}
      title={showTooltip ? undefined : title}
      aria-current={active ? 'true' : undefined}
      className={cn(
        'flex w-full min-w-0 flex-col rounded-lg py-2 pl-3 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
        menu || actions ? 'pr-9 pointer-coarse:pr-12' : 'pr-3',
      )}
    >
      <div className="flex w-full min-w-0 items-center gap-1.5">
        {hasActiveRun ? (
          <span
            role="img"
            className="size-1.5 shrink-0 rounded-full bg-brand motion-safe:animate-pulse"
            aria-label="正在执行"
          />
        ) : hasPendingApproval ? (
          <span role="img" className="size-1.5 shrink-0 rounded-full bg-warning" aria-label="待审批" />
        ) : unread ? (
          <span role="img" className="size-1.5 shrink-0 rounded-full bg-success" aria-label="有新结果" />
        ) : null}
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-body leading-snug',
            active ? 'font-medium text-brand-action' : 'font-normal text-content',
          )}
        >
          {title}
        </span>
      </div>
      {subtitle ? (
        <span className="mt-0.5 max-w-full truncate font-normal text-workbench-meta text-content-muted">
          {archived ? '已归档 · ' : ''}
          {subtitle}
        </span>
      ) : null}
    </button>
  );

  return (
    <div
      className={cn(
        'group relative rounded-lg motion-safe:transition-colors duration-fast',
        active
          ? 'nav-merchant-active'
          : 'text-content hover:bg-brand/5 has-[[aria-expanded=true]]:bg-brand/5',
      )}
    >
      {showTooltip ? (
        <Tooltip content={title} side="right">
          {triggerButton}
        </Tooltip>
      ) : (
        triggerButton
      )}
      {menu || actions ? (
        <div className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
          {menu ? <SessionActions {...menu} title={title} archived={archived} running={hasActiveRun} /> : actions}
        </div>
      ) : null}
    </div>
  );
}

export interface WorkbenchHeaderProps {
  readonly leading?: ReactNode;
  readonly agentCode?: string;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
}

/** 工作台顶部半透明无底线悬浮工具栏 */
export function WorkbenchHeader({ leading, agentCode = 'orchestrator', title, meta, actions }: WorkbenchHeaderProps) {
  return (
    <header className="workbench-topbar-float relative z-10 flex h-14 shrink-0 items-center justify-between gap-3 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {leading}
        <AgentMechaAvatar roleCode={agentCode} size="sm" />
        <h1 className="truncate text-body font-semibold text-content">{title}</h1>
        {meta ? <div className="flex items-center gap-1.5">{meta}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export interface WorkbenchMessageStreamProps {
  readonly containerRef?: React.RefObject<HTMLDivElement | null>;
  readonly onScroll?: () => void;
  readonly showScrollToBottom?: boolean;
  readonly onScrollToBottom?: () => void;
  readonly children: ReactNode;
}

/** 单轴居中沉浸式文档流（max-w-[744px]）与悬浮「回到最新」胶囊 */
export function WorkbenchMessageStream({
  containerRef,
  onScroll,
  showScrollToBottom = false,
  onScrollToBottom,
  children,
}: WorkbenchMessageStreamProps) {
  return (
    <div className="relative flex-1 overflow-hidden">
      <div ref={containerRef} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-6">
        <div className="mx-auto w-full max-w-[744px] space-y-6">{children}</div>
      </div>
      {showScrollToBottom && onScrollToBottom ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onScrollToBottom}
            className="pointer-events-auto rounded-full shadow-card"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            回到最新
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export {
  WorkbenchUserBubble,
  WorkbenchAssistantTurn,
  WorkbenchTracePill,
  type WorkbenchUserBubbleProps,
  type WorkbenchAssistantTurnProps,
  type WorkbenchTracePillProps,
} from './workbench-feed-chrome.js';

export interface IntentComposerShellProps {
  readonly capsules?: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: 'skill' | 'file' | 'connector';
    readonly onRemove: () => void;
  }[];
  readonly slashMenu?: ReactNode;
  readonly inputSlot: ReactNode;
  readonly leadingSlot?: ReactNode;
  readonly trailingSlot?: ReactNode;
  readonly footerNotice?: ReactNode;
  readonly dragging?: boolean;
  readonly onDragOver?: (e: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave?: (e: DragEvent<HTMLDivElement>) => void;
  readonly onDrop?: (e: DragEvent<HTMLDivElement>) => void;
}

/** 一体化意图组装器外壳（顶部技能/附件胶囊区 + 输入框 + 左下角 968 扩展槽位 + 右下角主按钮） */
export function IntentComposerShell({
  capsules,
  slashMenu,
  inputSlot,
  leadingSlot,
  trailingSlot,
  footerNotice,
  dragging = false,
  onDragOver,
  onDragLeave,
  onDrop,
}: IntentComposerShellProps) {
  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn('workbench-composer relative px-3.5 pb-3 pt-3.5', dragging && 'ai-glow-focus')}
    >
      {slashMenu ? (
        <div className="absolute inset-x-0 bottom-full mb-2 z-20 rounded-xl border border-hairline bg-surface p-1.5 shadow-popover">
          {slashMenu}
        </div>
      ) : null}
      {capsules && capsules.length > 0 ? (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {capsules.map((cap) => (
            <span
              key={cap.id}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-label font-medium',
                cap.kind === 'skill'
                  ? 'bg-brand-soft text-brand'
                  : cap.kind === 'connector'
                    ? 'bg-brand-soft/60 text-brand'
                    : 'bg-surface-subtle text-content',
              )}
            >
              <span className="max-w-44 truncate" title={cap.label}>{cap.label}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`移除 ${cap.label}`}
                onClick={cap.onRemove}
                className="size-5 rounded-full p-0"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </Button>
            </span>
          ))}
        </div>
      ) : null}
      <div>{inputSlot}</div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-0.5">{leadingSlot}</div>
        <div className="flex shrink-0 items-center gap-2 [&>button]:rounded-full">{trailingSlot}</div>
      </div>
      {footerNotice ? <div className="mt-2.5 text-label text-content-subtle">{footerNotice}</div> : null}
    </div>
  );
}

export interface PulseStripItem {
  readonly id: string;
  readonly tone: 'warning' | 'info' | 'danger';
  readonly label: string;
  readonly actionLabel: string;
  readonly onClick: () => void;
}

/** 首屏「此刻需关注」液态脉搏带（有事浮现，无事零噪音；危险态宜置于页头而非画布中轴） */
export function PulseStrip({
  items,
  density = 'comfortable',
}: {
  readonly items: readonly PulseStripItem[];
  /** compact：页头细条；comfortable：画布内轻提示 */
  readonly density?: 'comfortable' | 'compact';
}) {
  if (items.length === 0) return null;
  return (
    <div
      className={cn(
        'flex flex-wrap items-center',
        density === 'compact' ? 'gap-1.5' : 'gap-2',
      )}
      role="region"
      aria-label="此刻需关注"
    >
      {items.map((item) => (
        <Button
          key={item.id}
          type="button"
          variant="ghost"
          size="sm"
          title={item.label}
          onClick={item.onClick}
          className={cn(
            'h-auto max-w-full gap-2 rounded-full border px-3',
            density === 'compact' ? 'py-1 text-label' : 'py-1.5',
            item.tone === 'danger'
              ? 'border-danger/25 bg-danger-soft/40 text-danger enabled:hover:bg-danger-soft'
              : item.tone === 'warning'
                ? 'border-warning/30 bg-warning-soft/40 text-content enabled:hover:bg-warning-soft'
                : 'border-brand/20 bg-brand-soft/40 text-brand enabled:hover:bg-brand-soft',
          )}
        >
          <span className="min-w-0 truncate font-normal">{item.label}</span>
          <span className="shrink-0 font-semibold text-inherit underline-offset-2 hover:underline">
            {item.actionLabel}
          </span>
        </Button>
      ))}
    </div>
  );
}

export {
  WorkbenchHero,
  IntentStarterGrid,
  type WorkbenchHeroProps,
  type IntentStarterIcon,
  type IntentStarterItem,
} from './workbench-home.js';
