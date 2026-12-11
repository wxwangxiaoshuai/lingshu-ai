import { ArrowDown, Copy, Paperclip, RotateCcw, Sparkles, X } from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export interface WorkbenchLayoutProps {
  readonly sidebar: ReactNode;
  readonly sidebarOpen: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}

/** 工作台双栏沉浸式画布布局（左会话轨道 + 右单轴液态主区） */
export function WorkbenchLayout({ sidebar, sidebarOpen, children, className }: WorkbenchLayoutProps) {
  return (
    <div className={cn('flex h-full min-h-0 w-full overflow-hidden bg-canvas', className)}>
      {sidebarOpen ? (
        <aside
          aria-label="历史会话列表"
          className="flex w-[260px] shrink-0 flex-col border-r border-hairline bg-surface"
        >
          {sidebar}
        </aside>
      ) : null}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-surface">{children}</div>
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
  readonly onSelect: () => void;
  readonly actions?: ReactNode;
}

/** 会话轨道列表项：支持运行中呼吸点、待审批暖橙点与新结果未读点；操作钮悬停浮层不挤占标题宽度 */
export function SessionListItem({
  title,
  subtitle,
  active = false,
  hasActiveRun = false,
  hasPendingApproval = false,
  unread = false,
  archived = false,
  onSelect,
  actions,
}: SessionListItemProps) {
  return (
    <div
      className={cn(
        'group relative rounded-lg px-2.5 py-2 transition-colors duration-fast',
        active
          ? 'bg-surface-selected text-content shadow-xs'
          : 'text-content-muted hover:bg-surface-subtle hover:text-content',
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        title={title}
        className="flex w-full min-w-0 flex-col text-left focus-visible:outline-2 focus-visible:outline-brand rounded-sm"
      >
        <div className="flex items-start gap-2 min-w-0">
          {hasActiveRun ? (
            <span
              role="img"
              className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand motion-safe:animate-pulse"
              aria-label="正在执行"
            />
          ) : hasPendingApproval ? (
            <span role="img" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-label="待审批" />
          ) : unread ? (
            <span role="img" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-label="有新结果" />
          ) : (
            <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-transparent" />
          )}
          <span
            className={cn(
              'line-clamp-2 text-pretty text-label',
              active ? 'font-semibold text-content' : 'font-medium text-content',
            )}
          >
            {title}
          </span>
        </div>
        {subtitle ? (
          <span className="mt-0.5 truncate pl-3.5 text-caption text-content-subtle">
            {archived ? '已归档 · ' : ''}
            {subtitle}
          </span>
        ) : null}
      </button>
      {actions ? (
        <div
          className={cn(
            'absolute right-1 top-1/2 z-10 flex -translate-y-1/2 items-center rounded-sm pl-1 opacity-0 shadow-xs transition-opacity duration-fast',
            'group-hover:opacity-100 group-focus-within:opacity-100',
            active ? 'bg-surface-selected' : 'bg-surface',
          )}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export interface WorkbenchHeaderProps {
  readonly leading?: ReactNode;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
}

/** 工作台顶部轻盈工具栏 */
export function WorkbenchHeader({ leading, title, meta, actions }: WorkbenchHeaderProps) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface/95 px-4 backdrop-blur-xs">
      <div className="flex min-w-0 items-center gap-2">
        {leading}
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

/** 单轴居中沉浸式文档流（max-w-[760px]）与悬浮「回到最新」胶囊 */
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
        <div className="mx-auto w-full max-w-[760px] space-y-6">{children}</div>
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

export interface WorkbenchUserBubbleProps {
  readonly content: string;
  readonly skillTags?: readonly string[];
  readonly attachments?: readonly { readonly id: string; readonly name: string; readonly isImage?: boolean }[];
  readonly onPreviewAttachment?: (id: string) => void;
  readonly onRefill?: (content: string) => void;
}

/** 商家用户指令右对齐轻气泡（含技能胶囊、附件胶囊与悬停复制/填入重发） */
export function WorkbenchUserBubble({
  content,
  skillTags,
  attachments,
  onPreviewAttachment,
  onRefill,
}: WorkbenchUserBubbleProps) {
  const [copied, setCopied] = useState(false);

  return (
    <div className="group flex flex-col items-end gap-1.5">
      <div className="max-w-[min(85%,36rem)] rounded-2xl rounded-br-md bg-surface-selected px-4 py-3 text-body leading-relaxed text-content">
        {skillTags && skillTags.length > 0 ? (
          <div className="mb-1.5 flex flex-wrap gap-1">
            {skillTags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-sm bg-surface px-1.5 py-0.5 text-caption font-medium text-brand"
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {tag}
              </span>
            ))}
          </div>
        ) : null}
        <p className="whitespace-pre-wrap break-words">{content}</p>
        {attachments && attachments.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {attachments.map((att) => (
              <button
                key={att.id}
                type="button"
                onClick={() => onPreviewAttachment?.(att.id)}
                className="inline-flex items-center gap-1 rounded-md border border-outline bg-surface px-2 py-1 text-caption text-content hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand"
              >
                <Paperclip className="h-3 w-3 text-content-muted" aria-hidden="true" />
                <span className="max-w-40 truncate">{att.name}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-1 opacity-0 transition-opacity duration-fast group-hover:opacity-100 group-focus-within:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            void navigator.clipboard?.writeText(content).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        >
          <Copy className="h-3 w-3" aria-hidden="true" />
          {copied ? '已复制' : '复制'}
        </Button>
        {onRefill ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onRefill(content)}>
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            填入重发
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface WorkbenchAssistantTurnProps {
  readonly agentLabel?: string;
  readonly children: ReactNode;
  readonly usagePoints?: number;
  readonly copyText?: string;
  readonly failedMessage?: string | null;
  readonly onRetry?: () => void;
  /** 流式尚未产出正文时的极轻调度提示（如「正在调度获客官…」） */
  readonly statusHint?: string | null;
}

/** AI 总管家无外框文档流回复块（平铺阅读 + 底部轻操作栏与等宽积分消耗） */
export function WorkbenchAssistantTurn({
  agentLabel = 'AI 经营总管家',
  children,
  usagePoints,
  copyText,
  failedMessage,
  onRetry,
  statusHint,
}: WorkbenchAssistantTurnProps) {
  const [copied, setCopied] = useState(false);

  return (
    <article className="space-y-3">
      <div className="flex items-center gap-1.5 text-caption font-medium text-content-muted">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand-soft text-brand">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
        </span>
        <span>{agentLabel}</span>
      </div>
      <div className="space-y-3 pl-6">
        {statusHint ? (
          <div className="inline-flex items-center gap-2 rounded-full border border-hairline bg-surface-subtle/80 px-3 py-1 text-caption text-content-muted">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse"
            />
            <span>{statusHint}</span>
          </div>
        ) : null}
        {children}
      </div>
      {failedMessage ? (
        <div className="ml-6 flex flex-wrap items-center justify-between gap-2 rounded-md border border-danger/30 bg-danger-soft/40 px-3 py-2 text-label text-danger">
          <span>{failedMessage}</span>
          {onRetry ? (
            <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
              重试
            </Button>
          ) : null}
        </div>
      ) : null}
      {copyText || typeof usagePoints === 'number' ? (
        <div className="flex items-center gap-3 pl-6 text-caption text-content-subtle">
          {copyText ? (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(copyText).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-brand"
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
              <span>{copied ? '已复制' : '复制内容'}</span>
            </button>
          ) : null}
          {typeof usagePoints === 'number' ? (
            <span className="font-mono tabular-nums">本轮消耗 {usagePoints} 积分</span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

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
      className={cn(
        'relative rounded-2xl border bg-surface p-3.5 shadow-card transition-[border-color,box-shadow,background-color] duration-fast',
        dragging
          ? 'border-brand bg-brand-soft/15 shadow-brand'
          : 'border-hairline focus-within:border-brand/60 focus-within:shadow-card',
      )}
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
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-medium',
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
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-0.5">{leadingSlot}</div>
        <div className="flex shrink-0 items-center gap-2">{trailingSlot}</div>
      </div>
      {footerNotice ? (
        <div className="mt-2 border-t border-hairline/80 pt-2 text-caption text-content-subtle">
          {footerNotice}
        </div>
      ) : null}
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
            density === 'compact' ? 'py-1 text-caption' : 'py-1.5',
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

export interface IntentStarterItem {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly prompt: string;
}

/** 角色自适应意图启动条：左侧品牌色竖线 + 悬停浮起，避免表格化卡片感 */
export function IntentStarterGrid({
  items,
  onPick,
}: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          onClick={() => onPick(item.prompt)}
          className="group flex items-stretch gap-3 rounded-lg px-3 py-2.5 text-left transition-[background-color,box-shadow,transform] duration-fast hover:bg-surface-subtle/80 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-brand active:translate-y-px"
        >
          <span
            aria-hidden="true"
            className="mt-1 w-0.5 shrink-0 self-stretch rounded-full bg-brand/35 transition-colors duration-fast group-hover:bg-brand"
          />
          <span className="min-w-0 flex-1">
            <span className="block text-pretty text-label font-medium text-content">{item.title}</span>
            <span className="mt-0.5 block line-clamp-1 text-pretty text-caption text-content-subtle">
              {item.description}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
