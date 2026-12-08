import type { FileId, KbChunkType, KbMetadata } from '@lingshu/shared';

export interface ParsedBlock {
  readonly kind: 'HEADING' | 'PARAGRAPH' | 'TABLE' | 'IMAGE' | 'QA';
  readonly headingLevel?: number;
  readonly text: string;
  readonly tableHeaderRow?: string;
  readonly tableDataRows?: readonly string[];
  readonly pageNo?: number;
  readonly assetRef?: {
    readonly storageFileId: FileId;
    readonly caption?: string;
    readonly vlmDescription: string;
  };
  readonly qa?: {
    readonly question: string;
    readonly similarQuestions: readonly string[];
    readonly answer: string;
    readonly attachmentFileIds: readonly FileId[];
    readonly metadata?: KbMetadata;
    readonly effectiveFrom?: Date | null;
    readonly expiresAt?: Date | null;
  };
}

export interface ChildChunkDraft {
  readonly content: string;
  readonly pageNo?: number;
}

export interface ParentChildDraft {
  readonly chunkType: KbChunkType;
  readonly sectionPath: readonly string[];
  readonly pageStart?: number;
  readonly pageEnd?: number;
  readonly content: string;
  readonly qaQuestion?: string;
  readonly qaSimilarQuestions?: readonly string[];
  readonly qaAnswer?: string;
  readonly metadata?: KbMetadata;
  readonly effectiveFrom?: Date | null;
  readonly expiresAt?: Date | null;
  readonly assets?: readonly {
    readonly storageFileId: FileId;
    readonly pageNo?: number;
    readonly caption?: string;
    readonly vlmDescription?: string;
  }[];
  readonly children: readonly ChildChunkDraft[];
}

export const CHUNKER_DEFAULTS = {
  ATOMIC_TABLE_MAX_CHARS: 2000,
  PARENT_TARGET_CHARS: 1500,
  PARENT_MAX_CHARS: 2200,
  CHILD_TARGET_CHARS: 350,
  CHILD_OVERLAP_CHARS: 50,
} as const;

function buildTableChildren(
  breadcrumb: string,
  header: string,
  rows: readonly string[],
  pageNo?: number,
): ChildChunkDraft[] {
  if (rows.length === 0) return [{ content: `${breadcrumb}${header}`.trim(), pageNo }];
  const children: ChildChunkDraft[] = [];
  let buf: string[] = [];
  let bufLen = breadcrumb.length + header.length;

  const flush = () => {
    if (buf.length === 0) return;
    children.push({ content: `${breadcrumb}${header}\n${buf.join('\n')}`.trim(), pageNo });
    buf = [];
    bufLen = breadcrumb.length + header.length;
  };

  for (const row of rows) {
    if (buf.length > 0 && bufLen + row.length + 1 > CHUNKER_DEFAULTS.CHILD_TARGET_CHARS) {
      flush();
    }
    buf.push(row);
    bufLen += row.length + 1;
  }
  flush();
  return children;
}

/** 表格防碎切片器：<=2000 字原子父块 + 多条带表头子块；>2000 字按行分片且每片头部强制注入完整表头行 */
export function sliceTableBlock(block: ParsedBlock, sectionPath: readonly string[]): ParentChildDraft[] {
  const header = block.tableHeaderRow?.trim() ?? '';
  const rows = (block.tableDataRows ?? []).filter((r) => r.trim().length > 0);
  const fullTable = [header, ...rows].filter(Boolean).join('\n');
  const breadcrumb = sectionPath.length > 0 ? `[${sectionPath.join(' > ')}]\n` : '';

  if (!fullTable) return [];

  if (fullTable.length <= CHUNKER_DEFAULTS.ATOMIC_TABLE_MAX_CHARS) {
    return [
      {
        chunkType: 'TABLE',
        sectionPath: [...sectionPath],
        pageStart: block.pageNo,
        pageEnd: block.pageNo,
        content: `${breadcrumb}${fullTable}`,
        children: buildTableChildren(breadcrumb, header, rows, block.pageNo),
      },
    ];
  }

  const drafts: ParentChildDraft[] = [];
  let bufRows: string[] = [];
  let bufLen = header.length;

  const flush = () => {
    if (bufRows.length === 0) return;
    const sliceText = `${breadcrumb}${header}\n${bufRows.join('\n')}`;
    drafts.push({
      chunkType: 'TABLE',
      sectionPath: [...sectionPath],
      pageStart: block.pageNo,
      pageEnd: block.pageNo,
      content: sliceText,
      children: buildTableChildren(breadcrumb, header, bufRows, block.pageNo),
    });
    bufRows = [];
    bufLen = header.length;
  };

  for (const row of rows) {
    if (bufRows.length > 0 && bufLen + row.length + 1 > CHUNKER_DEFAULTS.ATOMIC_TABLE_MAX_CHARS) {
      flush();
    }
    bufRows.push(row);
    bufLen += row.length + 1;
  }
  flush();
  return drafts;
}

/** 将父块正文切分为带重叠和章节面包屑的子块 */
export function splitTextIntoChildren(
  text: string,
  sectionPath: readonly string[],
  pageNo?: number,
): ChildChunkDraft[] {
  const clean = text.trim();
  if (!clean) return [];
  const breadcrumb = sectionPath.length > 0 ? `[${sectionPath.join(' > ')}]\n` : '';
  const target = CHUNKER_DEFAULTS.CHILD_TARGET_CHARS;
  const overlap = CHUNKER_DEFAULTS.CHILD_OVERLAP_CHARS;

  if (clean.length <= target) {
    return [{ content: `${breadcrumb}${clean}`, pageNo }];
  }

  const children: ChildChunkDraft[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + target);
    if (end < clean.length) {
      // 优先在句号/换行处断句，避免截断半句话
      const windowSlice = clean.slice(start + Math.floor(target * 0.6), end);
      const breakIdx = Math.max(
        windowSlice.lastIndexOf('\n'),
        windowSlice.lastIndexOf('。'),
        windowSlice.lastIndexOf('！'),
        windowSlice.lastIndexOf('？'),
        windowSlice.lastIndexOf('. '),
      );
      if (breakIdx >= 0) {
        end = start + Math.floor(target * 0.6) + breakIdx + 1;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) {
      children.push({ content: `${breadcrumb}${piece}`, pageNo });
    }
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return children;
}

/**
 * 4 层防碎片化主切片器：
 * - 维护标题树 sectionPath 面包屑
 * - 连续段落聚合为 1000~1800 字 Parent Chunk，切分 250~400 字 Child Chunk（带 overlap 与面包屑）
 * - TABLE 走原子/表头注入切片器
 * - IMAGE 作为 IMAGE_DESC 块绑定资产引用
 * - QA 作为原子单元，为标准问与每条相似问各生成 1 条 Child Chunk
 */
export function chunkParsedBlocks(blocks: readonly ParsedBlock[]): ParentChildDraft[] {
  const drafts: ParentChildDraft[] = [];
  const headingStack: Array<{ level: number; title: string }> = [];
  let textBuf: string[] = [];
  let textBufLen = 0;
  let textPageStart: number | undefined;
  let textPageEnd: number | undefined;

  const currentSectionPath = (): string[] => headingStack.map((h) => h.title);

  const flushTextBuffer = () => {
    if (textBuf.length === 0) return;
    const sectionPath = currentSectionPath();
    const breadcrumb = sectionPath.length > 0 ? `[${sectionPath.join(' > ')}]\n` : '';
    const rawContent = textBuf.join('\n\n').trim();
    if (rawContent) {
      drafts.push({
        chunkType: 'TEXT',
        sectionPath,
        pageStart: textPageStart,
        pageEnd: textPageEnd,
        content: `${breadcrumb}${rawContent}`,
        children: splitTextIntoChildren(rawContent, sectionPath, textPageStart),
      });
    }
    textBuf = [];
    textBufLen = 0;
    textPageStart = undefined;
    textPageEnd = undefined;
  };

  for (const block of blocks) {
    if (block.kind === 'HEADING') {
      flushTextBuffer();
      const level = Math.max(1, Math.min(6, block.headingLevel ?? 1));
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      const title = block.text.trim();
      if (title) headingStack.push({ level, title });
      continue;
    }

    if (block.kind === 'PARAGRAPH') {
      const p = block.text.trim();
      if (!p) continue;
      if (textBuf.length > 0 && textBufLen + p.length + 2 > CHUNKER_DEFAULTS.PARENT_TARGET_CHARS) {
        flushTextBuffer();
      }
      if (textPageStart === undefined) textPageStart = block.pageNo;
      if (block.pageNo !== undefined) textPageEnd = block.pageNo;
      textBuf.push(p);
      textBufLen += p.length + 2;
      if (textBufLen >= CHUNKER_DEFAULTS.PARENT_MAX_CHARS) {
        flushTextBuffer();
      }
      continue;
    }

    flushTextBuffer();
    const sectionPath = currentSectionPath();

    if (block.kind === 'TABLE') {
      drafts.push(...sliceTableBlock(block, sectionPath));
      continue;
    }

    if (block.kind === 'IMAGE' && block.assetRef) {
      const breadcrumb = sectionPath.length > 0 ? `[${sectionPath.join(' > ')}]\n` : '';
      const captionLine = block.assetRef.caption ? `图片标题：${block.assetRef.caption}\n` : '';
      const body = `${captionLine}${block.assetRef.vlmDescription}`.trim();
      drafts.push({
        chunkType: 'IMAGE_DESC',
        sectionPath,
        pageStart: block.pageNo,
        pageEnd: block.pageNo,
        content: `${breadcrumb}${body}`,
        assets: [
          {
            storageFileId: block.assetRef.storageFileId,
            pageNo: block.pageNo,
            caption: block.assetRef.caption,
            vlmDescription: block.assetRef.vlmDescription,
          },
        ],
        children: splitTextIntoChildren(body, sectionPath, block.pageNo),
      });
      continue;
    }

    if (block.kind === 'QA' && block.qa) {
      const { question, similarQuestions, answer, attachmentFileIds } = block.qa;
      const content = `问：${question}\n答：${answer}`;
      const childQueries = [question, ...similarQuestions].map((q) => q.trim()).filter(Boolean);
      drafts.push({
        chunkType: 'QA',
        sectionPath,
        content,
        qaQuestion: question,
        qaSimilarQuestions: similarQuestions,
        qaAnswer: answer,
        metadata: block.qa.metadata,
        effectiveFrom: block.qa.effectiveFrom,
        expiresAt: block.qa.expiresAt,
        assets: attachmentFileIds.map((fileId) => ({ storageFileId: fileId })),
        children: childQueries.map((q) => ({ content: `${q}\n${answer.slice(0, 120)}` })),
      });
    }
  }

  flushTextBuffer();
  return drafts;
}
