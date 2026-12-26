import type { ComplianceAnnotationItem } from '@lingshu/shared';
import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { Fragment } from 'react';
import { Popover } from '../overlays.js';
import { TextMark } from '../text-mark.js';
import { cn } from '../utils/cn.js';
import {
  AiMarkdown,
  stripAllInlineCitationMarkers,
  type InlineCitationIndex,
} from './ai-markdown.js';

export interface ComplianceHighlightedTextProps {
  readonly content: string;
  readonly annotations?: readonly ComplianceAnnotationItem[];
  readonly streaming?: boolean;
  readonly className?: string;
  readonly citationIndex?: InlineCitationIndex;
  readonly onInspectKbCitation?: (citationKey: string) => void;
}

interface HighlightSlice {
  readonly start: number;
  readonly end: number;
  readonly item: ComplianceAnnotationItem;
}

/** 规范化并去重叠 UTF-16 区间，防止模型或标注偏移越界导致切片异常 */
function normalizeSlices(textLen: number, annotations: readonly ComplianceAnnotationItem[]): HighlightSlice[] {
  const valid = annotations
    .filter((a) => Number.isFinite(a.start) && Number.isFinite(a.end) && a.end > a.start)
    .map((item) => ({
      start: Math.max(0, Math.min(textLen, Math.trunc(item.start))),
      end: Math.max(0, Math.min(textLen, Math.trunc(item.end))),
      item,
    }))
    .filter((s) => s.end > s.start)
    .sort((a, b) => a.start - b.start || (a.item.severity === 'BLOCK' ? -1 : 1));

  const merged: HighlightSlice[] = [];
  let cursor = 0;
  for (const slice of valid) {
    if (slice.start < cursor) continue;
    merged.push(slice);
    cursor = slice.end;
  }
  return merged;
}

/**
 * 合规尾帧高亮文本：
 * - 无标注时直走 AiMarkdown（支持句内引用泡泡）；
 * - 存在违规区间时严格先按原始 UTF-16 start/end 切片（严禁切片前改长度避免偏移错位），再对各段独立清洗孤立引用标记。
 */
export function ComplianceHighlightedText({
  content,
  annotations,
  streaming = false,
  className,
  citationIndex,
  onInspectKbCitation,
}: ComplianceHighlightedTextProps) {
  if (!annotations || annotations.length === 0) {
    return (
      <AiMarkdown
        content={content}
        streaming={streaming}
        className={className}
        citationIndex={citationIndex}
        onInspectKbCitation={onInspectKbCitation}
      />
    );
  }

  const slices = normalizeSlices(content.length, annotations);
  if (slices.length === 0) {
    return (
      <AiMarkdown
        content={content}
        streaming={streaming}
        className={className}
        citationIndex={citationIndex}
        onInspectKbCitation={onInspectKbCitation}
      />
    );
  }

  const blockCount = slices.filter((s) => s.item.severity === 'BLOCK').length;
  const warnCount = slices.length - blockCount;

  const nodes: React.ReactNode[] = [];
  let pos = 0;
  slices.forEach((slice, idx) => {
    if (slice.start > pos) {
      nodes.push(<Fragment key={`t_${idx}`}>{stripAllInlineCitationMarkers(content.slice(pos, slice.start))}</Fragment>);
    }
    const fragmentText = stripAllInlineCitationMarkers(content.slice(slice.start, slice.end));
    const tone = slice.item.severity === 'BLOCK' ? 'danger' : 'warning';
    nodes.push(
      <Popover
        key={`m_${idx}`}
        trigger={
          <button
            type="button"
            className="inline cursor-pointer rounded-xs p-0 text-left focus-visible:outline-2 focus-visible:outline-brand"
            aria-label={`查看合规提示：${fragmentText}`}
          >
            <TextMark tone={tone}>{fragmentText}</TextMark>
          </button>
        }
      >
        <div className="max-w-72 space-y-1.5 text-label">
          <div className="flex items-center gap-1.5 font-semibold text-content">
            {slice.item.severity === 'BLOCK' ? (
              <ShieldAlert className="h-3.5 w-3.5 text-danger" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-hidden="true" />
            )}
            <span>{slice.item.severity === 'BLOCK' ? '命中合规拦截项' : '建议优化措辞'}</span>
          </div>
          {slice.item.reason ? <p className="text-content-muted">{slice.item.reason}</p> : null}
          {slice.item.suggestedReplacement ? (
            <p className="rounded-sm bg-surface-subtle px-2 py-1 text-label text-content">
              建议替换为：<span className="font-medium text-brand">{slice.item.suggestedReplacement}</span>
            </p>
          ) : null}
        </div>
      </Popover>,
    );
    pos = slice.end;
  });

  if (pos < content.length) {
    nodes.push(<Fragment key="t_tail">{stripAllInlineCitationMarkers(content.slice(pos))}</Fragment>);
  }

  return (
    <div className={cn('space-y-2.5', className)}>
      <div className="whitespace-pre-wrap break-words text-prose leading-relaxed text-content">{nodes}</div>
      <div
        role="status"
        className="flex flex-wrap items-center gap-2 rounded-md border border-hairline bg-surface-subtle/70 px-3 py-1.5 text-label text-content-muted"
      >
        <span className="font-medium text-content">合规自检提示</span>
        {blockCount > 0 ? <span className="text-danger">{blockCount} 处违规拦截</span> : null}
        {warnCount > 0 ? <span className="text-warning">{warnCount} 处建议优化</span> : null}
        <span>· 点击高亮词查看法规依据与替换建议</span>
      </div>
    </div>
  );
}
