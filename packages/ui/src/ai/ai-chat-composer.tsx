import { ArrowUp, Film, Image as ImageIcon, Music, Paperclip, Pause, Play, Plug, Sparkles, Square, UploadCloud, X } from 'lucide-react';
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
  readonly kind: 'skill' | 'file' | 'connector' | 'asset';
  /** 语义色调：warning 用于需留意合规提示，danger 用于降级/失效素材标红防呆 */
  readonly tone?: 'default' | 'warning' | 'danger';
  /** 次级标注（如音频时长 00:24、文件大小或「素材库」角标） */
  readonly subtitle?: string;
  /** 提示文案（如不兼容或失效原因） */
  readonly hint?: string;
  /** 企业素材缩略图地址（kind='asset' 且图片/视频时展示） */
  readonly thumbUrl?: string;
  /** 企业素材媒体类型（kind='asset' 图标回退） */
  readonly mediaType?: 'IMAGE' | 'VIDEO' | 'AUDIO';
  /** 点击胶囊主体打开预览（kind='asset'） */
  readonly onPreview?: () => void;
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
  /** 首页的积分提示或草稿撤回操作，保留在同一个输入区内。 */
  readonly bottomTray?: ReactNode;
  /** 发送键旁右侧动作（如深度思考、联网搜索浮层等） */
  readonly trailingActions?: ReactNode;
  /** 当前任务控制（暂停/停止、待确认/取消本轮），插在语音与发送之间 */
  readonly taskControls?: ReactNode;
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
  bottomTray,
  trailingActions,
  taskControls,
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

      <div className="workbench-composer-body p-3.5">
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
            if (cap.kind === 'asset') {
              const isDanger = cap.tone === 'danger';
              const isWarn = cap.tone === 'warning';
              const FallbackIcon =
                cap.mediaType === 'VIDEO' ? Film : cap.mediaType === 'AUDIO' ? Music : ImageIcon;
              return (
                <span
                  key={cap.id}
                  title={cap.hint ?? cap.label}
                  className={cn(
                    'workbench-asset-chip',
                    isWarn && 'workbench-asset-chip-warn',
                    isDanger && 'workbench-asset-chip-danger',
                  )}
                >
                  <button
                    type="button"
                    onClick={cap.onPreview}
                    disabled={!cap.onPreview}
                    aria-label={cap.onPreview ? `预览素材 ${cap.label}` : cap.label}
                    className="flex min-w-0 items-center gap-1.5 text-left focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-default"
                  >
                    <span className="workbench-asset-chip-thumb">
                      {cap.thumbUrl && cap.mediaType !== 'AUDIO' ? (
                        <img
                          src={cap.thumbUrl}
                          alt={cap.label}
                          width={24}
                          height={24}
                          className="size-full object-cover"
                        />
                      ) : (
                        <FallbackIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>
                    <span className="max-w-32 truncate font-medium">{cap.label}</span>
                  </button>
                  <span
                    className={cn(
                      'workbench-asset-chip-tag',
                      isWarn && 'workbench-asset-chip-tag-warn',
                    )}
                  >
                    {cap.subtitle ?? (isWarn ? '需留意' : '素材库')}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`移除素材 ${cap.label}`}
                    onClick={cap.onRemove}
                    className="size-4 rounded-sm p-0 text-current opacity-65 enabled:hover:bg-current/10 enabled:hover:opacity-100"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </Button>
                </span>
              );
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
            name="message"
            autoComplete="off"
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

          <div className="workbench-composer-row flex items-center gap-2">
            <div className="workbench-composer-tools flex min-w-0 flex-wrap items-center">
              {leadingTools}
            </div>

            <div className="workbench-composer-actions ml-auto flex shrink-0 items-center gap-2">
              {taskControls ? <div className="workbench-task-controls">{taskControls}</div> : null}
              {trailingActions}

              {shortcutHint && !isStreaming ? (
                <span className="workbench-shortcut hidden select-none text-label text-content-subtle/75 sm:inline">{shortcutHint}</span>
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
                  disabled={blocked || !hasDraft}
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
      {bottomTray}
    </div>
  );
}
