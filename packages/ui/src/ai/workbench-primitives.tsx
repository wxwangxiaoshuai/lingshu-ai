import {
  ArrowDown,
  ArrowUpRight,
  Clapperboard,
  Copy,
  FilePenLine,
  Megaphone,
  MessageCircleHeart,
  MessagesSquare,
  Paperclip,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { AiRobotAvatar } from './ai-robot-avatar.js';

export interface WorkbenchLayoutProps {
  /** 可选左侧会话轨道；不传时自动退化为无会话栏的单轴沉浸式画布 */
  readonly sidebar?: ReactNode;
  readonly sidebarOpen?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}

/** 工作台双栏/单轴沉浸式画布布局（左会话轨道可选 + 右单轴液态主区 + 极光光斑层） */
export function WorkbenchLayout({ sidebar, sidebarOpen = false, children, className }: WorkbenchLayoutProps) {
  return (
    <div className={cn('relative isolate flex h-full min-h-0 w-full overflow-hidden bg-ai-stage', className)}>
      {/* 漂浮极光光斑：纯装饰层，让整块画布通透、有呼吸感 */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <div className="ai-aurora-blob absolute -top-40 left-1/3 h-80 w-xl opacity-25" />
        <div className="ai-aurora-blob absolute -bottom-48 right-0 h-72 w-96 opacity-15" />
      </div>
      {sidebar && sidebarOpen ? (
        <aside aria-label="历史会话列表" className="flex w-64 shrink-0 flex-col border-r border-hairline/60 bg-surface/40 backdrop-blur-xs">
          {sidebar}
        </aside>
      ) : null}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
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
          ? 'bg-surface/90 text-content shadow-xs'
          : 'text-content-muted hover:bg-surface/60 hover:text-content',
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
    <header className="relative z-10 flex h-14 shrink-0 items-center justify-between gap-3 px-4">
      <div className="flex min-w-0 items-center gap-2.5">
        {leading}
        <AiRobotAvatar size="sm" animated={false} />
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
      <div className="flex items-center gap-1.5 text-label font-medium text-content-muted">
        <AiRobotAvatar size="xs" />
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
        <div className="flex items-center gap-3 pl-6 text-label text-content-subtle">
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
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <span aria-hidden="true" className="text-accent">
                ◇
              </span>
              <span>本轮消耗 {usagePoints} 积分</span>
            </span>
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
        'ai-glass relative rounded-xl px-5 pb-3 pt-4 transition-[box-shadow,background-color] duration-slow',
        dragging ? 'ai-glow-focus bg-brand-soft/30' : 'focus-within:ai-glow-focus',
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
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-0.5">{leadingSlot}</div>
        <div className="flex shrink-0 items-center gap-2 [&>button]:rounded-full">{trailingSlot}</div>
      </div>
      {footerNotice ? <div className="mt-2.5 text-caption text-content-subtle">{footerNotice}</div> : null}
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
  readonly description: string;
  readonly prompt: string;
  /** 与任务文案语义严格对应的图标类型 */
  readonly icon?: IntentStarterIcon;
}

export interface WorkbenchHeroProps {
  readonly greeting: string;
  readonly description: string;
  readonly children?: ReactNode;
}

/** 工作台空态首屏主视觉：灵枢机器人形象 + 渐变问候语 + 轻盈副标题；子节点承载通用聊天输入台 */
export function WorkbenchHero({ greeting, description, children }: WorkbenchHeroProps) {
  return (
    <div className="relative flex w-full flex-col items-center">
      <div className="relative flex flex-col items-center text-center">
        <AiRobotAvatar size="lg" className="mb-5" />
        <h2 className="text-display-sm font-semibold tracking-tight text-content">
          <span className="text-ai-gradient">{greeting}</span>
        </h2>
        <p className="mt-2 max-w-lg text-pretty text-body text-content-muted">{description}</p>
      </div>
      {children ? <div className="relative mt-8 w-full">{children}</div> : null}
    </div>
  );
}

const STARTER_ICON_MAP: Readonly<Record<IntentStarterIcon, { readonly icon: LucideIcon; readonly tile: string }>> = {
  campaign: { icon: Megaphone, tile: 'bg-hue-blue-bg text-hue-blue-fg' },
  analytics: { icon: TrendingUp, tile: 'bg-hue-turquoise-bg text-hue-turquoise-fg' },
  compliance: { icon: ShieldCheck, tile: 'bg-hue-green-bg text-hue-green-fg' },
  crm: { icon: MessageCircleHeart, tile: 'bg-hue-orange-bg text-hue-orange-fg' },
  note: { icon: FilePenLine, tile: 'bg-hue-blue-bg text-hue-blue-fg' },
  leads: { icon: Users, tile: 'bg-hue-turquoise-bg text-hue-turquoise-fg' },
  video: { icon: Clapperboard, tile: 'bg-hue-orange-bg text-hue-orange-fg' },
  reply: { icon: MessagesSquare, tile: 'bg-hue-blue-bg text-hue-blue-fg' },
};

const STARTER_FALLBACK_ORDER: readonly IntentStarterIcon[] = ['campaign', 'analytics', 'compliance', 'crm'];

/** 角色自适应意图启动流：极简无框单行命令流，图标与文案语义严格对应，悬停浮起淡玻璃高光 */
export function IntentStarterGrid({
  items,
  onPick,
}: {
  readonly items: readonly IntentStarterItem[];
  readonly onPick: (prompt: string) => void;
}) {
  return (
    <div className="divide-y divide-hairline/55 px-1">
      {items.map((item, index) => {
        const key = item.icon ?? STARTER_FALLBACK_ORDER[index % STARTER_FALLBACK_ORDER.length] ?? 'campaign';
        const visual = STARTER_ICON_MAP[key];
        const StarterIcon = visual.icon;
        return (
          <div key={item.id} className="py-1 first:pt-0 last:pb-0">
            <button
              type="button"
              onClick={() => onPick(item.prompt)}
              className="group flex w-full items-center gap-3 rounded-lg px-2.5 py-2.5 text-left transition-[background-color,box-shadow] duration-fast hover:bg-surface/75 hover:shadow-xs focus-visible:outline-2 focus-visible:outline-brand"
            >
              <span
                aria-hidden="true"
                className={cn(
                  'inline-flex size-7 shrink-0 items-center justify-center rounded-md transition-transform duration-fast group-hover:scale-105',
                  visual.tile,
                )}
              >
                <StarterIcon className="h-3.5 w-3.5" strokeWidth={1.9} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-2.5">
                <span className="shrink-0 text-body font-medium text-content transition-colors duration-fast group-hover:text-brand-action">
                  {item.title}
                </span>
                <span className="min-w-0 truncate text-label text-content-subtle">{item.description}</span>
              </span>
              <ArrowUpRight
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-content-subtle/50 transition-all duration-fast group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-brand"
              />
            </button>
          </div>
        );
      })}
    </div>
  );
}
