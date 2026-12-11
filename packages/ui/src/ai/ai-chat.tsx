import { ArrowUp, Brain, ChevronDown, ChevronRight, Sparkles, Square } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../utils/cn.js';
import { Button } from '../button.js';
import { Progress } from '../progress.js';
import { Tag } from '../tag.js';
import { AiMarkdown } from './ai-markdown.js';

export interface AiConversationProps {
  readonly children: ReactNode;
  readonly isEmpty?: boolean;
  readonly emptyTitle?: string;
  readonly emptyDescription?: string;
  readonly autoScrollKey?: string | number;
  readonly className?: string;
}

/** 灵枢 AI 对话画布容器：支持流式增量自动粘底与优雅空态引导 */
export function AiConversation({
  children,
  isEmpty = false,
  emptyTitle = '开始一次对话测试',
  emptyDescription = '在下方输入提示词或点击快捷样例，实时验证模型思考过程与回复质量。',
  autoScrollKey,
  className,
}: AiConversationProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [autoScrollKey]);

  return (
    <div
      ref={viewportRef}
      aria-live="polite"
      className={cn(
        'flex-1 overflow-y-auto overscroll-contain rounded-xl border border-hairline bg-canvas px-4 py-4',
        className,
      )}
    >
      {isEmpty ? (
        <div className="flex h-full min-h-48 flex-col items-center justify-center gap-2 text-center">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand/10 text-brand"
          >
            <Sparkles className="h-5 w-5" strokeWidth={1.75} />
          </span>
          <p className="text-body font-semibold text-content">{emptyTitle}</p>
          <p className="max-w-sm text-label text-content-muted">{emptyDescription}</p>
        </div>
      ) : (
        <div className="space-y-4">{children}</div>
      )}
    </div>
  );
}

export interface AiReasoningBlockProps {
  readonly content: string;
  readonly streaming?: boolean;
  readonly defaultOpen?: boolean;
  readonly className?: string;
}

/** 可折叠呼吸感深度思考块：思考中自动展开，思考完成进入正文后自动折叠收起（支持随时手动展开） */
export function AiReasoningBlock({
  content,
  streaming = false,
  defaultOpen = true,
  className,
}: AiReasoningBlockProps) {
  const [open, setOpen] = useState(defaultOpen);
  const prevStreamingRef = useRef(streaming);
  const userToggledRef = useRef(false);

  useEffect(() => {
    if (streaming && !prevStreamingRef.current && !userToggledRef.current) {
      setOpen(true);
    }
    if (!streaming && prevStreamingRef.current && !userToggledRef.current) {
      setOpen(false);
    }
    prevStreamingRef.current = streaming;
  }, [streaming]);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-lg border border-hairline/80 bg-surface-subtle/50',
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((v) => !v);
        }}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-caption text-content-muted transition-colors duration-fast hover:bg-surface-hover/70 hover:text-content focus-visible:outline-2 focus-visible:outline-brand"
      >
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Brain className="h-3.5 w-3.5 text-brand" aria-hidden="true" />
          <span>{streaming ? '深度思考中…' : '深度思考过程'}</span>
          {streaming ? (
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-brand motion-safe:animate-pulse"
            />
          ) : (
            <span className="font-mono text-caption text-content-subtle tabular-nums">
              {content.length} 字
            </span>
          )}
        </span>
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        )}
      </button>
      {open ? (
        <div className="border-t border-hairline/80 px-3 py-2 text-label leading-relaxed text-content-muted whitespace-pre-wrap">
          {content}
        </div>
      ) : null}
    </div>
  );
}

export interface AiMessageBubbleProps {
  readonly role: 'user' | 'assistant';
  readonly content: string;
  readonly reasoning?: string;
  readonly streaming?: boolean;
  readonly meta?: string | null;
  readonly className?: string;
}

/** 灵枢 AI 对话消息气泡：区分用户与助手角色，内置思考块、流式 Markdown 与等宽元信息条 */
export function AiMessageBubble({
  role,
  content,
  reasoning,
  streaming = false,
  meta,
  className,
}: AiMessageBubbleProps) {
  if (role === 'user') {
    return (
      <div className={cn('flex justify-end', className)}>
        <div className="max-w-[85%] rounded-xl rounded-tr-sm bg-brand px-3.5 py-2.5 text-body text-white shadow-xs whitespace-pre-wrap break-words">
          {content}
        </div>
      </div>
    );
  }

  return (
    <div className={cn('flex items-start gap-2.5', className)}>
      <span
        aria-hidden="true"
        className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-outline bg-surface text-brand shadow-xs"
      >
        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.85} />
      </span>
      <div className="min-w-0 flex-1 space-y-2.5 rounded-xl rounded-tl-sm border border-hairline bg-surface px-4 py-3 shadow-xs">
        {reasoning ? (
          <AiReasoningBlock content={reasoning} streaming={streaming && !content} />
        ) : null}
        {content ? (
          <AiMarkdown content={content} streaming={streaming} />
        ) : streaming ? (
          <div className="flex items-center gap-2 text-label text-content-muted">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-brand motion-safe:animate-pulse"
            />
            <span>正在生成回复…</span>
          </div>
        ) : null}
        {meta ? (
          <div className="border-t border-hairline pt-2 font-mono text-caption text-content-subtle tabular-nums">
            {meta}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface AiDecisionCardProps {
  readonly conclusion: string;
  readonly confidenceBps: number;
  readonly calibrated: boolean;
  readonly reason: string;
  readonly className?: string;
}

/** 智能判定结果卡：展示结论、校准徽标、置信度进度条与判断依据 */
export function AiDecisionCard({
  conclusion,
  confidenceBps,
  calibrated,
  reason,
  className,
}: AiDecisionCardProps) {
  const pct = Math.max(0, Math.min(100, Number((confidenceBps / 100).toFixed(1))));

  return (
    <div
      className={cn(
        'space-y-3 rounded-xl border border-hairline bg-surface p-4 shadow-xs',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-body font-semibold text-content">{conclusion}</span>
        <Tag tone={calibrated ? 'green' : 'orange'}>
          {calibrated ? '高置信度校准' : '普通自评（未校准）'}
        </Tag>
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between text-caption text-content-muted">
          <span>置信度评分</span>
          <span className="font-mono font-medium text-content tabular-nums">{pct.toFixed(1)}%</span>
        </div>
        <Progress value={pct} tone={calibrated ? 'brand' : 'warning'} aria-label="判定置信度" />
      </div>
      <p className="text-label leading-relaxed text-content-muted">{reason}</p>
    </div>
  );
}

export interface AiPromptComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop?: () => void;
  readonly running?: boolean;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly quickPrompts?: readonly string[];
  readonly className?: string;
}

/** 底部悬浮 AI 输入工作台：支持快捷样例芯片、Enter 发送 / Shift+Enter 换行、生成中一键停止 */
export function AiPromptComposer({
  value,
  onChange,
  onSubmit,
  onStop,
  running = false,
  disabled = false,
  placeholder = '输入提示词，按 Enter 发送，Shift + Enter 换行…',
  quickPrompts,
  className,
}: AiPromptComposerProps) {
  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (!running && !disabled && value.trim()) {
        onSubmit();
      }
    }
  }

  return (
    <div className={cn('space-y-2', className)}>
      {quickPrompts && quickPrompts.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {quickPrompts.map((sample) => (
            <button
              key={sample}
              type="button"
              disabled={running}
              onClick={() => onChange(sample)}
              className="max-w-full truncate rounded-full border border-hairline bg-surface-subtle px-2.5 py-1 text-caption text-content-muted transition-colors duration-fast hover:border-brand/40 hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50"
            >
              {sample}
            </button>
          ))}
        </div>
      ) : null}

      <div className="rounded-xl border border-outline bg-surface p-2.5 shadow-xs transition-colors duration-fast focus-within:border-brand">
        <textarea
          name="aiPrompt"
          aria-label="测试输入提示词"
          rows={3}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full resize-none bg-transparent px-1 text-body text-content placeholder:text-content-subtle focus:outline-none disabled:opacity-60"
        />
        <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-hairline pt-2">
          <span className="text-caption text-content-subtle">
            Enter 发送 · Shift + Enter 换行
          </span>
          {running && onStop ? (
            <Button type="button" variant="danger" size="sm" onClick={onStop}>
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              <span>停止生成</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={disabled || !value.trim()}
              onClick={onSubmit}
            >
              <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>发送测试</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
