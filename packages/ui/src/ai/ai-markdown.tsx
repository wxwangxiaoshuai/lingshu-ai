import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '../utils/cn.js';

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

/** 行内渲染：支持 **加粗**、*斜体*、~~删除线~~、`行内代码` 与安全 https? 链接 */
function renderInline(text: string, allowLinks: boolean): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*[^*\s][^*]*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={keyIdx++} className="text-workbench-strong font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      parts.push(
        <del key={keyIdx++} className="text-content-muted line-through">
          {token.slice(2, -2)}
        </del>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={keyIdx++}
          className="text-workbench-code rounded-sm px-1.5 py-0.5 font-mono text-caption"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('[')) {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (m && allowLinks) {
        parts.push(
          <a
            key={keyIdx++}
            href={m[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-workbench-link underline underline-offset-4 hover:text-brand-hover"
          >
            {m[1]}
            <span aria-hidden="true"> ↗</span>
          </a>,
        );
      } else {
        parts.push(token);
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      parts.push(
        <em key={keyIdx++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function CodeBlockCard({ lang, content }: { readonly lang: string; readonly content: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略无剪贴板权限环境
    }
  }

  return (
    <div className="workbench-md-sheet">
      <div className="flex items-center justify-between bg-surface-subtle px-3 py-1.5 font-mono text-caption text-content-muted">
        <span>{lang}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          aria-label="复制代码块"
          className="inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-caption text-content-muted transition-colors duration-fast hover:bg-surface-hover hover:text-content focus-visible:outline-2 focus-visible:outline-brand"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre tabIndex={0} className="overflow-x-auto bg-surface-subtle/40 p-3 font-mono text-label leading-relaxed text-content">
        <code>{content}</code>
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
}

/** 灵枢 AI 流式 GFM Markdown 安全渲染器（表格、引用、分割线、围栏代码复制、有序/无序列表与行内样式） */
export function AiMarkdown({ content, allowLinks = true, streaming = false, className }: AiMarkdownProps) {
  const blocks = parseMarkdownBlocks(content);

  return (
    <div className={cn('workbench-md space-y-3 text-body leading-relaxed text-content break-words', className)}>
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
                {renderInline(block.content, allowLinks)}
              </p>
            );
          case 'blockquote':
            return (
              <blockquote
                key={idx}
                className="workbench-md-quote space-y-1 px-3.5 py-2.5 text-label"
              >
                {block.lines.map((l, j) => (
                  <p key={j} className="whitespace-pre-wrap">{renderInline(l, allowLinks)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="workbench-md-list list-disc space-y-1 pl-6">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInline(item, allowLinks)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="workbench-md-list list-decimal space-y-1 pl-6">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInline(item, allowLinks)}</li>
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
                          {renderInline(h, allowLinks)}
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
                            {renderInline(row[cIdx] ?? '', allowLinks)}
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
                {renderInline(block.content, allowLinks)}
              </p>
            );
        }
      })}
      {streaming ? <span aria-hidden="true" className="workbench-stream-caret" /> : null}
    </div>
  );
}
