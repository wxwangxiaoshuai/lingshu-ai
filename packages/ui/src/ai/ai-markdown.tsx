import { InlineSource, SourceScope } from './inline-source.js';
import { Check, Copy } from 'lucide-react';
import { Fragment, useState, type ReactNode } from 'react';
import { cn } from '../utils/cn.js';

/** FR-20 / 905：句内引用泡泡条目（统一支持 kb / web 及 4 类法务溯源 law / case / penalty / company） */
export type InlineCitationKind = 'kb' | 'web' | 'law' | 'case' | 'penalty' | 'company';

export interface InlineCitationEntry {
  readonly kind: InlineCitationKind;
  readonly index: number;
  readonly key: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly meta?: string;
  readonly snippet?: string;
  readonly url?: string;
  /** 905 法规现行有效核验通过标 */
  readonly verifiedEffective?: boolean;
  /** 无权/已删除/已过期原因，存在时严禁展示 snippet 原文 */
  readonly unavailableReason?: string;
}

/** FR-20：单轮句内引用索引字典 */
export interface InlineCitationIndex {
  readonly kb: ReadonlyMap<number, InlineCitationEntry>;
  readonly web: ReadonlyMap<number, InlineCitationEntry>;
}

/** 内部高亮区间渲染回调（供 ComplianceHighlightedText 在保留完整 Markdown 排版的同时叠加违规高亮） */
export type MarkdownHighlightRenderer = (
  sliceIndex: number,
  highlightedText: string,
  key: string,
) => ReactNode;

const COMPLETE_CITE_RE = /\[(kb|web):(\d{1,2})\]/g;
const TRAILING_PARTIAL_CITE_RE = /\[(?:k(?:b(?::(?:\d{0,2})?)?)?|w(?:e(?:b(?::(?:\d{0,2})?)?)?)?)?$/;
const HIGHLIGHT_OPEN = '\uE000';
const HIGHLIGHT_SEP = '\uE001';
const HIGHLIGHT_CLOSE = '\uE002';
const HIGHLIGHT_PAIR_RE = /\uE000(\d+)\uE001([^\uE000\uE001\uE002]*)\uE002/g;
const HIGHLIGHT_STRAY_RE = /\uE000\d+\uE001|\uE000|\uE001|\uE002/g;
const HIGHLIGHT_SPLIT_DELIMITER_RE = /\r?\n|\*\*|~~|`+/g;

/** 剥离内部高亮哨兵字符（用于代码块复制与兜底清洗，防止 PUA 字符泄露到 DOM） */
export function stripMarkdownHighlightMarkers(text: string): string {
  if (!text.includes(HIGHLIGHT_OPEN) && !text.includes(HIGHLIGHT_CLOSE)) return text;
  return text.replace(HIGHLIGHT_STRAY_RE, '');
}

/**
 * 在原始 UTF-16 坐标上注入非侵入式高亮哨兵，再交由 Markdown 解析器渲染：
 * - 自动在换行与行内语法定界符（** / ~~ / `）处拆分区间，避免撕裂 Markdown 语法；
 * - 严格基于原始偏移注入，保证与后端 DFA/合规标注 UTF-16 偏移 100% 对齐。
 */
export function injectMarkdownHighlightMarkers(
  content: string,
  slices: readonly { readonly start: number; readonly end: number }[],
): string {
  if (slices.length === 0) return content;
  const parts: string[] = [];
  let cursor = 0;

  slices.forEach((slice, idx) => {
    if (slice.start > cursor) {
      parts.push(content.slice(cursor, slice.start));
    }
    const rawSegment = content.slice(slice.start, slice.end);
    HIGHLIGHT_SPLIT_DELIMITER_RE.lastIndex = 0;
    let segCursor = 0;
    let delim: RegExpExecArray | null;
    while ((delim = HIGHLIGHT_SPLIT_DELIMITER_RE.exec(rawSegment)) !== null) {
      if (delim.index > segCursor) {
        parts.push(
          `${HIGHLIGHT_OPEN}${idx}${HIGHLIGHT_SEP}${rawSegment.slice(segCursor, delim.index)}${HIGHLIGHT_CLOSE}`,
        );
      }
      parts.push(delim[0]);
      segCursor = delim.index + delim[0].length;
    }
    if (segCursor < rawSegment.length) {
      parts.push(`${HIGHLIGHT_OPEN}${idx}${HIGHLIGHT_SEP}${rawSegment.slice(segCursor)}${HIGHLIGHT_CLOSE}`);
    }
    cursor = slice.end;
  });

  if (cursor < content.length) {
    parts.push(content.slice(cursor));
  }
  return parts.join('');
}

/** 流式模式下隐藏行尾尚未闭合的 `[kb:` / `[web:` 尾巴，防止裸标记闪烁 */
export function stripStreamingTrailingCitation(text: string, streaming: boolean): string {
  if (!streaming) return text;
  return text.replace(TRAILING_PARTIAL_CITE_RE, '');
}

/** 剥离所有引用标记或仅保留有效编号（供纯文本复制、合规高亮段使用） */
export function sanitizeOrphanCitationMarkers(text: string, index?: InlineCitationIndex): string {
  return text.replace(COMPLETE_CITE_RE, (raw, kind: 'kb' | 'web', numStr: string) => {
    if (!index) return '';
    const map = kind === 'kb' ? index.kb : index.web;
    return map.has(Number(numStr)) ? raw : '';
  });
}

/** 纯文本剥离全部 [kb:N]/[web:N] 标记（供“复制回答”导出干净正文） */
export function stripAllInlineCitationMarkers(text: string): string {
  return text.replace(COMPLETE_CITE_RE, '');
}

/** 将叶子纯文本中的 [kb:N]/[web:N] 渲染为 18px 超轻引用泡泡；幻觉编号静默剥离 */
export function renderTextWithCitations(
  text: string,
  citationIndex: InlineCitationIndex | undefined,
  onSelectCitation?: (entry: InlineCitationEntry) => void,
  activeKey?: string | null,
  keyPrefix = 'c',
): ReactNode {
  if (!text.includes('[')) return text;
  COMPLETE_CITE_RE.lastIndex = 0;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seq = 0;
  let matchedAny = false;

  while ((match = COMPLETE_CITE_RE.exec(text)) !== null) {
    matchedAny = true;
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const kind = match[1] as 'kb' | 'web';
    const num = Number(match[2]);
    const entry = citationIndex ? (kind === 'kb' ? citationIndex.kb.get(num) : citationIndex.web.get(num)) : undefined;
    if (entry) {
      const isSelected = activeKey === `${entry.kind}:${entry.index}`;
      parts.push(
        <InlineSource key={`${keyPrefix}_${seq++}`} entry={entry} selected={isSelected} onSelect={onSelectCitation} />,
      );
    }
    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return text;
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

type MarkdownBlock =
  | { readonly type: 'code'; readonly lang: string; readonly content: string }
  | { readonly type: 'heading'; readonly level: number; readonly content: string }
  | { readonly type: 'hr' }
  | { readonly type: 'blockquote'; readonly lines: readonly string[] }
  | { readonly type: 'ul'; readonly items: readonly string[] }
  | { readonly type: 'ol'; readonly items: readonly string[] }
  | { readonly type: 'table'; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: 'paragraph'; readonly content: string };

const HR_REGEX = /^\s*(?:---+|\*\*\*+|___+)\s*$/;
const TABLE_SEP_REGEX = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx]!;
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('```')) return true;
  if (HR_REGEX.test(line)) return true;
  if (/^#{1,6}\s+/.test(trimmed)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*[-*+]\s+/.test(line)) return true;
  if (/^\s*\d+\.\s+/.test(line)) return true;
  if (trimmed.includes('|') && idx + 1 < lines.length && TABLE_SEP_REGEX.test(lines[idx + 1]!)) return true;
  return false;
}

/** 轻量安全 GFM Markdown 解析器：支持表格、引用块、分割线、围栏代码、标题、有序/无序列表与流式增量 */
function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // 1. 围栏代码块（兼容流式尚未闭合的 ```）
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang: lang || 'text', content: codeLines.join('\n') });
      continue;
    }

    // 2. 水平分割线（--- / *** / ___）
    if (HR_REGEX.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // 3. 标题（# ~ ######）
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1]!.length, content: headingMatch[2]!.trim() });
      i += 1;
      continue;
    }

    // 4. GFM 表格（表头行 + 分隔行 |---|---| + 数据行）
    if (trimmed.includes('|') && i + 1 < lines.length && TABLE_SEP_REGEX.test(lines[i + 1]!)) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().includes('|') && !HR_REGEX.test(lines[i]!)) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // 5. 引用块（> ...）
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // 6. 无序列表
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 7. 有序列表
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 8. 普通段落
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i]!);
      i += 1;
    }
    blocks.push({ type: 'paragraph', content: paraLines.join('\n') });
  }

  return blocks;
}

/** 叶子文本统一渲染：支持合规高亮哨兵与 [kb:N]/[web:N] 句内引用泡泡叠加 */
function renderLeafSegment(
  text: string,
  citationIndex: InlineCitationIndex | undefined,
  onSelectCitation: ((entry: InlineCitationEntry) => void) | undefined,
  activeKey: string | null | undefined,
  keyPrefix: string,
  renderHighlight?: MarkdownHighlightRenderer,
): ReactNode {
  if (!renderHighlight || !text.includes(HIGHLIGHT_OPEN)) {
    const clean = stripMarkdownHighlightMarkers(text);
    return renderTextWithCitations(clean, citationIndex, onSelectCitation, activeKey, keyPrefix);
  }

  HIGHLIGHT_PAIR_RE.lastIndex = 0;
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seq = 0;

  while ((match = HIGHLIGHT_PAIR_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const before = stripMarkdownHighlightMarkers(text.slice(lastIndex, match.index));
      if (before) {
        parts.push(
          <Fragment key={`${keyPrefix}_p${seq++}`}>
            {renderTextWithCitations(before, citationIndex, onSelectCitation, activeKey, `${keyPrefix}_c${seq}`)}
          </Fragment>,
        );
      }
    }
    const sliceIdx = Number(match[1]);
    const inner = stripAllInlineCitationMarkers(match[2] ?? '');
    if (inner) {
      parts.push(renderHighlight(sliceIdx, inner, `${keyPrefix}_h${seq++}`));
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    const after = stripMarkdownHighlightMarkers(text.slice(lastIndex));
    if (after) {
      parts.push(
        <Fragment key={`${keyPrefix}_t${seq++}`}>
          {renderTextWithCitations(after, citationIndex, onSelectCitation, activeKey, `${keyPrefix}_tc${seq}`)}
        </Fragment>,
      );
    }
  }

  return parts;
}

/** 行内渲染：支持 **加粗**、*斜体*、~~删除线~~、`行内代码`、安全 https? 链接、合规高亮与 [kb:N]/[web:N] 句内引用泡泡 */
function renderInline(
  text: string,
  allowLinks: boolean,
  citationIndex?: InlineCitationIndex,
  onSelectCitation?: (entry: InlineCitationEntry) => void,
  activeKey?: string | null,
  renderHighlight?: MarkdownHighlightRenderer,
): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\s][^*]*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(
        <Fragment key={keyIdx++}>
          {renderLeafSegment(
            text.slice(lastIndex, match.index),
            citationIndex,
            onSelectCitation,
            activeKey,
            `t${keyIdx}`,
            renderHighlight,
          )}
        </Fragment>,
      );
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={keyIdx++} className="text-workbench-strong font-semibold">
          {renderLeafSegment(
            token.slice(2, -2),
            citationIndex,
            onSelectCitation,
            activeKey,
            `b${keyIdx}`,
            renderHighlight,
          )}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(
        <del key={keyIdx++} className="text-content-muted line-through">
          {renderLeafSegment(
            token.slice(2, -2),
            citationIndex,
            onSelectCitation,
            activeKey,
            `d${keyIdx}`,
            renderHighlight,
          )}
        </del>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={keyIdx++}
          className="text-workbench-code rounded-sm px-1.5 py-0.5 font-mono text-label"
        >
          {stripMarkdownHighlightMarkers(token.slice(1, -1))}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (m && allowLinks) {
        parts.push(
          <a
            key={keyIdx++}
            href={stripMarkdownHighlightMarkers(m[2]!)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-workbench-link underline underline-offset-4 hover:text-brand-hover"
          >
            {renderLeafSegment(m[1]!, citationIndex, onSelectCitation, activeKey, `a${keyIdx}`, renderHighlight)}
            <span aria-hidden="true"> ↗</span>
          </a>,
        );
      } else {
        parts.push(
          <Fragment key={keyIdx++}>
            {renderLeafSegment(token, citationIndex, onSelectCitation, activeKey, `l${keyIdx}`, renderHighlight)}
          </Fragment>,
        );
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={keyIdx++} className="italic">
          {renderLeafSegment(
            token.slice(1, -1),
            citationIndex,
            onSelectCitation,
            activeKey,
            `e${keyIdx}`,
            renderHighlight,
          )}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(
      <Fragment key={keyIdx++}>
        {renderLeafSegment(
          text.slice(lastIndex),
          citationIndex,
          onSelectCitation,
          activeKey,
          `tail${keyIdx}`,
          renderHighlight,
        )}
      </Fragment>,
    );
  }
  return parts;
}

function CodeBlockCard({ lang, content }: { readonly lang: string; readonly content: string }) {
  const [copied, setCopied] = useState(false);
  const cleanContent = stripMarkdownHighlightMarkers(content);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(cleanContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略无剪贴板权限环境
    }
  }

  return (
    <div className="workbench-md-sheet">
      <div className="flex items-center justify-between bg-surface-subtle px-3 py-1.5 font-mono text-label text-content-muted">
        <span>{lang}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label="复制代码块"
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-label text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-brand"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre tabIndex={0} className="overflow-x-auto bg-surface-subtle/40 p-3 font-mono text-label leading-relaxed text-content">
        <code>{cleanContent}</code>
      </pre>
    </div>
  );
}

function isNumericColumn(rows: readonly (readonly string[])[], index: number): boolean {
  if (index === 0 || rows.length === 0) return false;
  return rows.every((row) => /^[¥\d]/.test((row[index] ?? '').replaceAll('*', '')));
}

export interface AiMarkdownProps {
  readonly content: string;
  readonly allowLinks?: boolean;
  readonly streaming?: boolean;
  readonly className?: string;
  /** FR-20：当前轮句内引用索引（知识库 + 联网） */
  readonly citationIndex?: InlineCitationIndex;
  /** FR-20：点击「查看完整切片」时打开居中 Modal */
  readonly onInspectKbCitation?: (citationKey: string) => void;
  /** 内部高亮区间渲染回调（配合 injectMarkdownHighlightMarkers 使用） */
  readonly renderHighlight?: MarkdownHighlightRenderer;
}

/** 灵枢 AI 流式 GFM Markdown 安全渲染器（表格、引用、分割线、围栏代码复制、有序/无序列表、行内样式与句内引用泡泡） */
export function AiMarkdown({
  content,
  allowLinks = true,
  streaming = false,
  className,
  citationIndex,
  onInspectKbCitation,
  renderHighlight,
}: AiMarkdownProps) {
  const safeContent = stripStreamingTrailingCitation(content, streaming);
  const blocks = parseMarkdownBlocks(safeContent);
  const renderInlineWithCitations = (text: string) =>
    renderInline(text, allowLinks, citationIndex, undefined, null, renderHighlight);

  return (
    <SourceScope inspect={onInspectKbCitation}>
    <div className={cn('workbench-md space-y-3 text-prose leading-relaxed text-content break-words', className)}>
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'code':
            return <CodeBlockCard key={idx} lang={block.lang} content={block.content} />;
          case 'hr':
            return <hr key={idx} className="border-t border-hairline" />;
          case 'heading':
            return (
              <p
                key={idx}
                className={cn(
                  'text-workbench-strong pt-1 font-semibold',
                  block.level <= 2 ? 'text-section' : 'text-body',
                )}
              >
                {renderInlineWithCitations(block.content)}
              </p>
            );
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="workbench-md-quote space-y-1 px-3.5 py-2.5 text-label"
              >
                {block.lines.map((l, j) => (
                  <p key={j} className="whitespace-pre-wrap">{renderInlineWithCitations(l)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="workbench-md-list list-disc space-y-1 pl-6">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInlineWithCitations(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="workbench-md-list list-decimal space-y-1 pl-6">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInlineWithCitations(item)}</li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={idx} className="workbench-md-sheet" tabIndex={0} role="region" aria-label="数据表格">
                <table className="w-full border-collapse text-left text-label tabular-nums">
                  <thead>
                    <tr>
                      {block.headers.map((h, j) => (
                        <th
                          key={j}
                          className={cn(
                            'workbench-md-cell border-b border-hairline bg-surface-subtle px-3.5 py-2 text-label font-semibold whitespace-nowrap text-content-muted',
                            j === 0 && 'sticky left-0',
                            isNumericColumn(block.rows, j) && 'text-right',
                          )}
                        >
                          {renderInlineWithCitations(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="group/row">
                        {block.headers.map((_, cIdx) => (
                          <td
                            key={cIdx}
                            className={cn(
                              'workbench-md-cell border-b border-hairline bg-surface px-3.5 py-2 align-top text-content group-last/row:border-b-0 group-hover/row:bg-surface-subtle',
                              cIdx === 0 && 'sticky left-0',
                              isNumericColumn(block.rows, cIdx) && 'text-right',
                            )}
                          >
                            {renderInlineWithCitations(row[cIdx] ?? '')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
            return (
              <p key={idx} className="whitespace-pre-wrap">
                {renderInlineWithCitations(block.content)}
              </p>
            );
        }
      })}
      {streaming ? <span aria-hidden="true" className="workbench-stream-caret" /> : null}
    </div>
    </SourceScope>
  );
}
