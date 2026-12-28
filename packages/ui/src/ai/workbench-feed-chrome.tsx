import { AlertCircle, ChevronRight, Copy, Film, Image as ImageIcon, Music, RotateCcw } from 'lucide-react';
import { Children, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { WorkbenchSilkMark } from './workbench-silk-mark.js';

const LONG_BUBBLE_CHARS = 160;

export interface WorkbenchUserBubbleAttachment {
  readonly id: string;
  readonly name: string;
  readonly isImage?: boolean;
  readonly modality?: 'image' | 'audio' | 'video' | 'document' | null;
  readonly sizeBytes?: number;
  readonly durationSeconds?: number;
  readonly expired?: boolean;
}

export interface WorkbenchUserBubbleAsset {
  readonly assetId: string;
  readonly title: string;
  readonly mediaType: 'IMAGE' | 'VIDEO' | 'AUDIO';
  readonly light?: 'UNCHECKED' | 'PASS' | 'WARNING' | 'BLOCKED';
  readonly thumbUrl?: string;
  readonly unavailableReason?: 'DELETED' | 'BLOCKED';
}

export interface WorkbenchUserBubbleProps {
  readonly content: string;
  readonly senderMark?: string;
  readonly attachments?: readonly WorkbenchUserBubbleAttachment[];
  readonly selectedAssets?: readonly WorkbenchUserBubbleAsset[];
  readonly onPreviewAttachment?: (id: string) => void;
  readonly onPreviewAsset?: (assetId: string) => void;
  readonly onRefill?: (content: string) => void;
}

function formatAttachmentMeta(att: WorkbenchUserBubbleAttachment): string | null {
  if (att.durationSeconds !== undefined && att.durationSeconds > 0) {
    const mins = Math.floor(att.durationSeconds / 60);
    const secs = Math.floor(att.durationSeconds % 60);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  if (att.sizeBytes !== undefined && att.sizeBytes > 0) {
    if (att.sizeBytes >= 1024 * 1024) return `${(att.sizeBytes / (1024 * 1024)).toFixed(1)}MB`;
    return `${Math.max(1, Math.round(att.sizeBytes / 1024))}KB`;
  }
  return null;
}

function getAttachmentBadge(att: WorkbenchUserBubbleAttachment): { readonly text: string; readonly cls: string } {
  if (att.expired) return { text: '已失效', cls: 'bg-surface-subtle text-content-muted' };
  const mod = att.modality ?? (att.isImage ? 'image' : 'document');
  if (mod === 'image') return { text: '图', cls: 'bg-success-subtle text-success' };
  if (mod === 'audio') return { text: '音', cls: 'bg-brand-subtle text-brand' };
  if (mod === 'video') return { text: '视', cls: 'bg-warning-subtle text-warning' };
  return { text: '文档', cls: 'bg-surface-subtle text-content-muted' };
}

/** 用户气泡：右对齐浅蓝渐变，外侧首字头像，悬停复制 / 填入重发 */
export function WorkbenchUserBubble({
  content,
  senderMark = '我',
  attachments,
  selectedAssets,
  onPreviewAttachment,
  onPreviewAsset,
  onRefill,
}: WorkbenchUserBubbleProps) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const long = content.length > LONG_BUBBLE_CHARS;

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  async function handleCopy() {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="group relative flex flex-col items-end gap-1.5">
      <div
        className="workbench-user-bubble relative w-fit"
        aria-label={`${senderMark}发送的消息`}
      >
        {content.trim().length > 0 ? (
          <p className={cn('whitespace-pre-wrap break-words', long && !expanded && 'line-clamp-4')}>{content}</p>
        ) : null}
        {selectedAssets && selectedAssets.length > 0 ? (
          <div className={cn('flex flex-wrap justify-end gap-1.5', (content.trim().length > 0 || (attachments?.length ?? 0) > 0) && 'mt-2')}>
            {selectedAssets.map((asset) => {
              const dead = Boolean(asset.unavailableReason);
              const isWarn = !dead && asset.light === 'WARNING';
              const displayTitle =
                asset.unavailableReason === 'BLOCKED'
                  ? '已下线素材'
                  : asset.unavailableReason === 'DELETED'
                    ? '已移除素材'
                    : asset.title;
              const FallbackIcon =
                asset.mediaType === 'VIDEO' ? Film : asset.mediaType === 'AUDIO' ? Music : ImageIcon;
              return (
                <button
                  key={asset.assetId}
                  type="button"
                  disabled={dead || !onPreviewAsset}
                  aria-label={dead ? displayTitle : `预览素材 ${displayTitle}`}
                  onClick={() => {
                    if (!dead) onPreviewAsset?.(asset.assetId);
                  }}
                  className={cn(
                    'workbench-asset-chip focus-visible:outline-2 focus-visible:outline-focus',
                    isWarn && 'workbench-asset-chip-warn',
                    dead && 'workbench-asset-chip-dead',
                  )}
                >
                  <span className="workbench-asset-chip-thumb">
                    {!dead && asset.thumbUrl && asset.mediaType !== 'AUDIO' ? (
                      <img
                        src={asset.thumbUrl}
                        alt={displayTitle}
                        width={24}
                        height={24}
                        loading="lazy"
                        className="size-full object-cover"
                      />
                    ) : (
                      <FallbackIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                  </span>
                  <span className="max-w-36 truncate font-medium">{displayTitle}</span>
                  {!dead ? (
                    <span className={cn('workbench-asset-chip-tag', isWarn && 'workbench-asset-chip-tag-warn')}>
                      {isWarn ? '需留意' : asset.mediaType === 'VIDEO' ? '视频' : asset.mediaType === 'AUDIO' ? '音频' : '素材库'}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
        {attachments && attachments.length > 0 ? (
          <div className={cn('flex flex-wrap justify-end gap-2', content.trim().length > 0 && 'mt-2')}>
            {attachments.map((att) => {
              const badge = getAttachmentBadge(att);
              const metaText = formatAttachmentMeta(att);
              return (
                <button
                  key={att.id}
                  type="button"
                  disabled={att.expired}
                  onClick={() => onPreviewAttachment?.(att.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-label text-content hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <span className={cn('rounded-sm px-1 py-0.5 text-label font-semibold', badge.cls)}>
                    {badge.text}
                  </span>
                  <span className="max-w-40 truncate">{att.name}</span>
                  {metaText ? <span className="num text-label text-content-subtle">{metaText}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}
        {long ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="mt-1 text-label text-brand focus-visible:outline-2 focus-visible:outline-focus"
          >
            {expanded ? (
              <>
                收起 <span aria-hidden="true">↑</span>
              </>
            ) : (
              <>
                展开全文 <span aria-hidden="true">↓</span>
              </>
            )}
          </button>
        ) : null}
      </div>
      <div className="flex items-center gap-1 opacity-0 transition-opacity duration-fast motion-reduce:transition-none group-hover:opacity-100 group-focus-within:opacity-100">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void handleCopy()}
        >
          <Copy className="h-3 w-3" aria-hidden="true" />
          <span aria-live="polite">{copied ? '已复制' : '复制'}</span>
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

export interface WorkbenchTracePillProps {
  readonly label: string;
  readonly expandable?: boolean;
  readonly expanded?: boolean;
  readonly onToggle?: () => void;
}

/** 轻量单行思考摘要胶囊（复刻 workbench-liquid.html .trace-pill，零思考字数） */
export function WorkbenchTracePill({
  label,
  expandable = false,
  expanded = false,
  onToggle,
}: WorkbenchTracePillProps) {
  if (!expandable || !onToggle) {
    return (
      <span className="inline-flex items-center gap-1 text-label font-normal text-content-muted">
        <span>{label}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="workbench-trace-pill focus-visible:outline-2 focus-visible:outline-focus"
      >
        <span>{label}</span>
        <ChevronRight
          className={cn(
            'h-3 w-3 text-content-subtle transition-transform duration-fast',
            expanded && 'rotate-90',
          )}
          aria-hidden="true"
        />
      </button>
    </span>
  );
}

export interface WorkbenchAssistantTurnProps {
  readonly agentCode?: string;
  readonly agentLabel?: string;
  readonly children: ReactNode;
  readonly usagePoints?: number;
  /** 本轮唯一权威费用文案（优先于 usagePoints，支持「本轮消耗 N 积分」「费用结算中…」「已停止，费用待核算」） */
  readonly creditSummaryText?: string | null;
  readonly copyText?: string;
  readonly failedMessage?: string | null;
  readonly onRetry?: () => void;
  readonly retryLabel?: string;
  readonly statusHint?: string | null;
  /** FR-20：流式生成中为机甲人头像附加柔和呼吸环 */
  readonly isStreaming?: boolean;
  /** FR-20：与头像、名称同行渲染的单行思考摘要胶囊 */
  readonly traceHeaderSlot?: ReactNode;
  /** FR-20：回答底部的轻量汇总来源胶囊（如 N 处来源） */
  readonly sourcesSummarySlot?: ReactNode;
}

/** AI 回复：26px 轻量机甲头像（执行中柔和呼吸环）+ 单行思考摘要 + 无外框阅读列 */
export function WorkbenchAssistantTurn({
  agentCode = 'orchestrator',
  agentLabel = 'AI 总管家',
  children,
  usagePoints,
  creditSummaryText,
  copyText,
  failedMessage,
  onRetry,
  retryLabel = '继续生成',
  statusHint,
  isStreaming = false,
  traceHeaderSlot,
  sourcesSummarySlot,
}: WorkbenchAssistantTurnProps) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resolvedCreditText =
    creditSummaryText !== undefined
      ? creditSummaryText
      : typeof usagePoints === 'number'
        ? `本轮消耗 ${usagePoints} 积分`
        : null;

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  async function handleCopyAnswer() {
    if (!copyText || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  const hasBody = Children.toArray(children).length > 0;

  return (
    <article className="space-y-2.5" data-agent={agentCode}>
      <div className="workbench-byline">
        <span
          className={cn(
            'inline-flex shrink-0 items-center justify-center',
            isStreaming && 'motion-safe:animate-pulse',
          )}
        >
          <WorkbenchSilkMark size="chat" />
        </span>
        {traceHeaderSlot ? <div className="min-w-0">{traceHeaderSlot}</div> : <span className="workbench-byline-name">{agentLabel}</span>}
      </div>
      {statusHint ? <p className="workbench-md-quote px-3.5 py-2.5 text-label">{statusHint}</p> : null}
      {hasBody ? <div className="space-y-3 text-prose leading-relaxed">{children}</div> : null}
      {sourcesSummarySlot ? <div className="pt-0.5">{sourcesSummarySlot}</div> : null}
      {failedMessage ? (
        <div
          className="workbench-resume flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-label"
          role="alert"
        >
          <div className="flex min-w-0 items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium leading-snug">{failedMessage}</p>
              {onRetry ? (
                <p className="text-caption leading-snug text-content-muted">
                  可点击右侧重试本轮，或直接输入新指令继续对话
                </p>
              ) : null}
            </div>
          </div>
          {onRetry ? (
            <Button type="button" variant="secondary" size="sm" onClick={onRetry} className="shrink-0">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              {retryLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
      {copyText || resolvedCreditText ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5 text-label text-content-subtle">
          <div>
            {copyText ? (
              <button
                type="button"
                onClick={() => void handleCopyAnswer()}
                className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-brand hover:bg-brand-subtle focus-visible:outline-2 focus-visible:outline-focus"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span aria-live="polite">{copied ? '已复制' : '复制回复'}</span>
              </button>
            ) : null}
          </div>
          {resolvedCreditText ? (
            <span className="font-mono tabular-nums">{resolvedCreditText}</span>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
