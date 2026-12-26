import { ArrowUp, Paperclip, Pause, Play, Plug, Sparkles, Square, UploadCloud, X } from 'lucide-react';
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
import { SkillCapsule, type SkillChoice } from './skill-capsule.js';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';

export interface AiChatComposerCapsule {
  readonly id: string;
  readonly label: string;
  readonly kind: 'skill' | 'file' | 'connector';
  /** 语义色调：danger 用于降级/策略变更后的不兼容附件标红防呆 */
  readonly tone?: 'default' | 'danger';
  /** 次级标注（如音频时长 00:24 或文件大小） */
  readonly subtitle?: string;
  /** 提示文案（如不兼容原因） */
  readonly hint?: string;
  /** 本地录音试听地址（存在时展示播放/暂停微控件） */
  readonly audioPreviewUrl?: string;
  readonly skillIcon?: string | null | undefined;
  readonly choices?: readonly SkillChoice[];
  readonly onRemove: () => void;
}

export interface AiChatComposerHandle {
  focus: () => void;
  focusEnd: () => void;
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
  /** 允许纯附件无文本直发（BR-12） */
  readonly allowEmptyTextSend?: boolean;
  /** 纯白一体顶部状态槽（融入输入胶囊内部上方，含发丝渐隐分隔线） */
  readonly topTray?: ReactNode;
  /** 发送键旁右侧动作（如深度思考、联网搜索浮层等） */
  readonly trailingActions?: ReactNode;
  /** 执行中/暂停/待审批时的蓝色文字互斥切换（排队发送｜插入补充），封装在 @lingshu/ui 遵守 U4 */
  readonly sendModeToggle?: {
    readonly mode: 'queue' | 'steer';
    readonly onChange: (mode: 'queue' | 'steer') => void;
    readonly pausedHint?: boolean;
    readonly disabled?: boolean;
  };
  /** 原位录音控制条（存在时替代输入区与底部工具栏并锁定 Enter） */
  readonly recorderBar?: ReactNode;
  readonly sendLabel?: string;
  readonly stopLabel?: string;
  readonly capsules?: readonly AiChatComposerCapsule[];
  readonly slashMenu?: ReactNode;
  readonly activeDescendantId?: string;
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
  skill: { icon: Sparkles, style: 'bg-brand-subtle/80 text-brand-action border-brand/25' },
  connector: { icon: Plug, style: 'bg-hue-turquoise-bg text-hue-turquoise-fg border-hue-turquoise/25' },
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
  allowEmptyTextSend = false,
  topTray,
  trailingActions,
  sendModeToggle,
  recorderBar,
  sendLabel = '发送',
  stopLabel = '停止生成',
  capsules,
  slashMenu,
  activeDescendantId,
  leadingTools,
  shortcutHint = '',
  dropHint = '松开即可添加附件到本轮对话',
  onKeyDown,
  onPasteFiles,
  onDropFiles,
  composerRef,
  className,
}: AiChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingCapsuleId, setPlayingCapsuleId] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      audioRef.current = null;
    };
  }, []);

  function toggleAudioPreview(capId: string, url: string) {
    if (playingCapsuleId === capId) {
      audioRef.current?.pause();
      setPlayingCapsuleId(null);
      return;
    }
    audioRef.current?.pause();
    const audio = new Audio(url);
    audio.onended = () => setPlayingCapsuleId(null);
    audio.onerror = () => setPlayingCapsuleId(null);
    audioRef.current = audio;
    setPlayingCapsuleId(capId);
    void audio.play().catch(() => setPlayingCapsuleId(null));
  }

  useImperativeHandle(composerRef, () => ({
    focus: () => textareaRef.current?.focus(),
    focusEnd: () => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    },
  }));

  // 根据内容平滑自适应输入框高度，保持初始轻盈紧凑、长文本不挤压工具栏
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(Math.max(el.scrollHeight, 40), 184);
    el.style.height = `${nextHeight}px`;
  }, [value]);

  const blocked = disabled || sending || sendDisabled;
  const hasDraft = value.trim().length > 0 || allowEmptyTextSend;

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // 中文等输入法组字阶段禁止触发回车发送或斜杠菜单确认
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!blocked && hasDraft) {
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
      className={cn('workbench-composer relative overflow-visible', dragging && 'ai-glow-focus', className)}
    >
      {topTray ? (
        <div className="workbench-hairline-fade px-3.5 py-2">{topTray}</div>
      ) : null}

      <div className="p-3.5">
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
        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
          {capsules.map((cap) => {
            if (cap.kind === 'skill' && cap.choices) {
              return <SkillCapsule key={cap.id} label={cap.label} icon={cap.skillIcon} choices={cap.choices} remove={cap.onRemove} />;
            }
            const meta = CAPSULE_META[cap.kind];
            const CapIcon = meta.icon;
            const isDanger = cap.tone === 'danger';
            const isPlaying = playingCapsuleId === cap.id;
            return (
              <span
                key={cap.id}
                title={cap.hint ?? cap.label}
                className={cn(
                  'inline-flex h-6 items-center gap-1 rounded-md border pl-2 pr-1 text-label font-medium leading-none',
                  isDanger ? 'border-danger/60 bg-danger-subtle text-danger' : meta.style,
                )}
              >
                {cap.audioPreviewUrl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={isPlaying ? `暂停试听 ${cap.label}` : `试听 ${cap.label}`}
                    onClick={() => toggleAudioPreview(cap.id, cap.audioPreviewUrl!)}
                    className="size-4 rounded-sm p-0 text-current opacity-80 enabled:hover:bg-current/10 enabled:hover:opacity-100"
                  >
                    {isPlaying ? (
                      <Pause className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Play className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                  </Button>
                ) : (
                  <CapIcon className="h-3 w-3 shrink-0 opacity-85" aria-hidden="true" />
                )}
                <span className="max-w-40 truncate">{cap.label}</span>
                {cap.subtitle ? (
                  <span className="num text-label opacity-75">{cap.subtitle}</span>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`移除 ${cap.label}`}
                  onClick={cap.onRemove}
                  className="size-4 rounded-sm p-0 text-current opacity-65 enabled:hover:bg-current/10 enabled:hover:opacity-100"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </Button>
              </span>
            );
          })}
        </div>
      ) : null}

      {recorderBar ? (
        recorderBar
      ) : (
        <>
          <textarea
            ref={textareaRef}
            rows={2}
            aria-label={ariaLabel}
            aria-activedescendant={activeDescendantId}
            disabled={disabled}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={placeholder}
            className="workbench-composer-input block w-full resize-none border-0 bg-transparent text-content focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          />

          <div className="flex items-center gap-2">
            <div className="workbench-composer-tools flex min-w-0 flex-wrap items-center">
              {leadingTools}
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-2">
              {trailingActions}

              {sendModeToggle ? (
                <div
                  role="group"
                  aria-label="发送方式选择"
                  className="mr-1 inline-flex items-center gap-1"
                >
                  <button
                    type="button"
                    disabled={sendModeToggle.disabled}
                    aria-pressed={sendModeToggle.mode === 'queue'}
                    onClick={() => sendModeToggle.onChange('queue')}
                    className={cn(
                      'inline-flex h-7 items-center rounded-md px-2.5 text-label transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50',
                      sendModeToggle.mode === 'queue'
                        ? 'bg-surface-selected font-semibold text-brand-action'
                        : 'font-medium text-brand hover:bg-surface-selected hover:text-brand-action',
                    )}
                  >
                    排队发送
                  </button>
                  <span aria-hidden="true" className="h-3 w-px bg-control-outline" />
                  <button
                    type="button"
                    disabled={sendModeToggle.disabled}
                    aria-pressed={sendModeToggle.mode === 'steer'}
                    onClick={() => sendModeToggle.onChange('steer')}
                    className={cn(
                      'inline-flex h-7 items-center rounded-md px-2.5 text-label transition-colors duration-fast focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50',
                      sendModeToggle.mode === 'steer'
                        ? 'bg-surface-selected font-semibold text-brand-action'
                        : 'font-medium text-brand hover:bg-surface-selected hover:text-brand-action',
                    )}
                  >
                    {sendModeToggle.pausedHint ? '插入补充（继续后生效）' : '插入补充'}
                  </button>
                </div>
              ) : null}

              {shortcutHint && !isStreaming && !sendModeToggle ? (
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
                  variant="primary"
                  size="icon"
                  aria-label={sending ? '发送中' : sendLabel}
                  disabled={blocked}
                  onClick={() => {
                    if (!hasDraft) {
                      textareaRef.current?.focus();
                      return;
                    }
                    void onSend();
                  }}
                  className="workbench-send"
                >
                  <ArrowUp className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </>
      )}
      </div>
    </div>
  );
}
