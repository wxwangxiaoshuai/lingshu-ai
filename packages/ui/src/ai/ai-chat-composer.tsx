import { ArrowUp, Paperclip, Plug, Sparkles, Square, UploadCloud, X } from 'lucide-react';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export interface AiChatComposerCapsule {
  readonly id: string;
  readonly label: string;
  readonly kind: 'skill' | 'file' | 'connector';
  readonly onRemove: () => void;
}

export interface AiChatComposerHandle {
  focus: () => void;
}

export interface AiChatComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: () => void | Promise<void>;
  readonly onStop?: () => void | Promise<void>;
  readonly placeholder?: string;
  readonly ariaLabel?: string;
  readonly isStreaming?: boolean;
  readonly sending?: boolean;
  readonly disabled?: boolean;
  readonly sendDisabled?: boolean;
  readonly sendLabel?: string;
  readonly stopLabel?: string;
  readonly capsules?: readonly AiChatComposerCapsule[];
  readonly slashMenu?: ReactNode;
  readonly leadingTools?: ReactNode;
  readonly shortcutHint?: string;
  readonly dropHint?: string;
  readonly onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly onPasteFiles?: (files: readonly File[]) => void;
  readonly onDropFiles?: (files: readonly File[]) => void;
  readonly composerRef?: Ref<AiChatComposerHandle>;
  readonly className?: string;
}

const CAPSULE_META = {
  skill: { icon: Sparkles, style: 'bg-brand-subtle text-brand-action border-brand/15' },
  connector: { icon: Plug, style: 'bg-hue-turquoise-bg text-hue-turquoise-fg border-hue-turquoise/20' },
  file: { icon: Paperclip, style: 'bg-surface-subtle text-content border-outline/70' },
} as const;

/**
 * 通用 AI 聊天输入组件（高复用、轻盈玻璃质感）：
 * 自适应高度输入区 + 顶部上下文胶囊 + 斜杠菜单浮层 + 拖拽上传玻璃遮罩 + 底部工具条与渐变圆形发送钮。
 */
export function AiChatComposer({
  value,
  onChange,
  onSend,
  onStop,
  placeholder = '输入你想推进的目标，按 Enter 发送…',
  ariaLabel = '输入对话内容',
  isStreaming = false,
  sending = false,
  disabled = false,
  sendDisabled = false,
  sendLabel = '发送',
  stopLabel = '停止生成',
  capsules,
  slashMenu,
  leadingTools,
  shortcutHint = 'Enter 发送 · Shift+Enter 换行',
  dropHint = '松开即可添加附件到本轮对话',
  onKeyDown,
  onPasteFiles,
  onDropFiles,
  composerRef,
  className,
}: AiChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [dragging, setDragging] = useState(false);

  useImperativeHandle(composerRef, () => ({
    focus: () => textareaRef.current?.focus(),
  }));

  // 根据内容平滑自适应输入框高度，保持初始轻盈紧凑、长文本不挤压工具栏
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 52), 184);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  const canSend = !disabled && !sending && !sendDisabled && value.trim().length > 0;

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 中文等输入法组字阶段禁止触发回车发送或斜杠菜单确认
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (canSend) {
        void onSend();
      }
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (!onPasteFiles) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      onPasteFiles(files);
    }
  }

  function handleDragOver(e: DragEvent<HTMLDivElement>) {
    if (!onDropFiles || disabled) return;
    e.preventDefault();
    setDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLDivElement>) {
    if (!onDropFiles) return;
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragging(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    if (!onDropFiles || disabled) return;
    e.preventDefault();
    setDragging(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      onDropFiles(files);
    }
  }

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        'ai-glass relative rounded-xl px-4 pb-2.5 pt-3.5 transition-[box-shadow,border-color,background-color] duration-slow',
        dragging ? 'ai-glow-focus bg-brand-subtle/40' : 'focus-within:ai-glow-focus',
        className,
      )}
    >
      {slashMenu ? (
        <div className="ai-glass absolute inset-x-0 bottom-full z-20 mb-2 rounded-xl p-1.5 shadow-overlay">
          {slashMenu}
        </div>
      ) : null}

      {dragging ? (
        <div className="pointer-events-none absolute inset-1.5 z-10 flex items-center justify-center gap-2 rounded-lg border border-dashed border-brand/50 bg-surface/90 text-label font-medium text-brand-action backdrop-blur-xs">
          <UploadCloud className="h-4 w-4" aria-hidden="true" />
          <span>{dropHint}</span>
        </div>
      ) : null}

      {capsules && capsules.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {capsules.map((cap) => {
            const meta = CAPSULE_META[cap.kind];
            const CapIcon = meta.icon;
            return (
              <span
                key={cap.id}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border py-0.5 pl-2 pr-1 text-label font-medium',
                  meta.style,
                )}
              >
                <CapIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="max-w-44 truncate" title={cap.label}>
                  {cap.label}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`移除 ${cap.label}`}
                  onClick={cap.onRemove}
                  className="size-4 rounded-full p-0"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </Button>
              </span>
            );
          })}
        </div>
      ) : null}

      <textarea
        ref={textareaRef}
        rows={2}
        aria-label={ariaLabel}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder={placeholder}
        className="block w-full resize-none border-0 bg-transparent px-0.5 py-0.5 text-body leading-relaxed text-content placeholder:text-content-subtle/80 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
      />

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-hairline/60 pt-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1 [&_button]:rounded-full [&_button]:px-2.5">
          {leadingTools}
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {shortcutHint && !isStreaming ? (
            <span className="hidden select-none text-label text-content-subtle/75 sm:inline">{shortcutHint}</span>
          ) : null}

          {isStreaming && onStop ? (
            <Button
              type="button"
              variant="danger"
              size="sm"
              aria-label={stopLabel}
              onClick={() => void onStop()}
              className="rounded-full"
            >
              <Square className="h-3 w-3 fill-current" aria-hidden="true" />
              {stopLabel}
            </Button>
          ) : (
            <Button
              type="button"
              variant="ai"
              size="icon"
              aria-label={sending ? '发送中' : sendLabel}
              disabled={!canSend}
              onClick={() => void onSend()}
              className="size-8 rounded-full transition-transform duration-fast enabled:hover:-translate-y-px active:translate-y-0"
            >
              <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
