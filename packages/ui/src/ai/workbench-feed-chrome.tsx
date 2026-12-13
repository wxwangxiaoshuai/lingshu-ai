import { Copy, RotateCcw } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button } from '../button.js';
import { cn } from '../utils/cn.js';
import { AgentMechaAvatar } from './agent-mecha-avatar.js';

const LONG_BUBBLE_CHARS = 160;

export interface WorkbenchUserBubbleProps {
  readonly content: string;
  readonly senderMark?: string;
  readonly skillTags?: readonly string[];
  readonly attachments?: readonly { readonly id: string; readonly name: string; readonly isImage?: boolean }[];
  readonly onPreviewAttachment?: (id: string) => void;
  readonly onRefill?: (content: string) => void;
}

/** 用户气泡：右对齐浅蓝渐变，外侧首字头像，悬停复制 / 填入重发 */
export function WorkbenchUserBubble({
  content,
  senderMark = '我',
  skillTags,
  attachments,
  onPreviewAttachment,
  onRefill,
}: WorkbenchUserBubbleProps) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const long = content.length > LONG_BUBBLE_CHARS;

  return (
    <div className="group relative flex flex-col items-end gap-1.5 pr-11">
      <div className="workbench-user-bubble relative w-fit max-w-[min(100%,63ch)] px-4 py-2.5 text-body leading-relaxed">
        <span className="workbench-sender" role="img" aria-label="我的头像">
          {senderMark.slice(0, 1)}
        </span>
        {skillTags && skillTags.length > 0 ? (
          <div className="mb-1.5 flex flex-wrap gap-1">
            {skillTags.map((tag) => (
              <span key={tag} className="rounded-sm bg-surface px-1.5 py-0.5 text-caption font-medium text-brand">
                {tag}
              </span>
            ))}
          </div>
        ) : null}
        <p className={cn('whitespace-pre-wrap break-words', long && !expanded && 'line-clamp-4')}>{content}</p>
        {attachments && attachments.length > 0 ? (
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            {attachments.map((att) => (
              <button
                key={att.id}
                type="button"
                onClick={() => onPreviewAttachment?.(att.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-outline bg-surface px-2.5 py-1.5 text-label text-content hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus"
              >
                <span className="rounded-sm bg-success-subtle px-1 py-0.5 text-caption font-semibold text-success">
                  {att.isImage ? '图' : '文件'}
                </span>
                <span className="max-w-40 truncate">{att.name}</span>
              </button>
            ))}
          </div>
        ) : null}
        {long ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((open) => !open)}
            className="mt-1 text-label text-brand focus-visible:outline-2 focus-visible:outline-focus"
          >
            {expanded ? '收起 ↑' : '展开全文 ↓'}
          </button>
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
  readonly agentCode?: string;
  readonly agentLabel?: string;
  readonly children: ReactNode;
  readonly usagePoints?: number;
  readonly copyText?: string;
  readonly failedMessage?: string | null;
  readonly onRetry?: () => void;
  readonly statusHint?: string | null;
}

/** AI 回复：33px 机甲头像 + 无外框阅读列，失败时原位续写条 */
export function WorkbenchAssistantTurn({
  agentCode = 'orchestrator',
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
    <article className="space-y-2">
      <div className="flex items-center gap-1.5 text-body font-semibold text-content">
        <AgentMechaAvatar roleCode={agentCode} size="chat" />
        <span>{agentLabel}</span>
      </div>
      {statusHint ? <p className="workbench-md-quote px-3.5 py-2.5 text-label">{statusHint}</p> : null}
      <div className="space-y-3 text-body leading-relaxed">{children}</div>
      {failedMessage ? (
        <div className="workbench-resume flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-label" role="status">
          <span>{failedMessage}</span>
          {onRetry ? (
            <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
              继续生成
            </Button>
          ) : null}
        </div>
      ) : null}
      {copyText || typeof usagePoints === 'number' ? (
        <div className="flex items-center gap-3 text-label text-content-subtle">
          {copyText ? (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(copyText).catch(() => {});
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
              className="inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-brand hover:bg-brand-subtle focus-visible:outline-2 focus-visible:outline-focus"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{copied ? '已复制' : '复制回答'}</span>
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
