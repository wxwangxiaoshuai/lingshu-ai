import { z } from 'zod';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  parseCsvBuffer,
  parseDocxBuffer,
  parseMarkdownToBlocks,
  parseXlsxBuffer,
  probePdfPages,
} from '@lingshu/kb';
import { FileIdSchema, redactInviteSecretsInText, type FileId, type TenantId } from '@lingshu/shared';
import type { ToolSpec } from '../core/types.js';

const MAX_RANGE_CHARS = 8_000;
const DEFAULT_RANGE_CHARS = 3_000;
const MAX_SEARCH_HITS = 20;

export interface ParsedDocumentContent {
  readonly text: string;
  readonly pageCount?: number;
  readonly headings: readonly string[];
}

export interface ReadAttachmentParseCachePort {
  findLatestByFile(
    tenantId: TenantId,
    fileId: FileId,
  ): Promise<{ readonly parsedText: string; readonly pageCount: number | null } | null>;
}

function isPlainTextMime(mimeType: string, fileName: string): boolean {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();
  return (
    lowerMime.startsWith('text/') ||
    lowerMime === 'application/json' ||
    lowerMime === 'application/xml' ||
    /\.(txt|md|markdown|json|csv|tsv|log|yaml|yml|xml)$/i.test(lowerName)
  );
}

export async function decodeAttachmentBuffer(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
): Promise<ParsedDocumentContent> {
  const lowerMime = mimeType.toLowerCase();
  const lowerName = fileName.toLowerCase();

  if (lowerMime === 'text/csv' || lowerName.endsWith('.csv')) {
    const blocks = parseCsvBuffer(buffer, fileName);
    return {
      text: blocks.map((b) => b.text).join('\n\n'),
      headings: blocks.filter((b) => b.kind === 'HEADING').map((b) => b.text).slice(0, 30),
    };
  }

  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    lowerName.endsWith('.xlsx')
  ) {
    const blocks = await parseXlsxBuffer(buffer);
    return {
      text: blocks.map((b) => b.text).join('\n\n'),
      headings: blocks.filter((b) => b.kind === 'HEADING').map((b) => b.text).slice(0, 30),
    };
  }

  if (
    lowerMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lowerName.endsWith('.docx')
  ) {
    const { blocks } = await parseDocxBuffer(buffer);
    return {
      text: blocks.map((b) => b.text).join('\n\n'),
      headings: blocks.filter((b) => b.kind === 'HEADING').map((b) => b.text).slice(0, 30),
    };
  }

  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    const probes = await probePdfPages(buffer);
    const pages = probes.map((p) => `[第 ${p.pageNo} 页]\n${p.extractedText}`);
    return {
      text: pages.join('\n\n'),
      pageCount: probes.length,
      headings: probes.slice(0, 30).map((p) => `第 ${p.pageNo} 页（${p.nonWsChars} 字）`),
    };
  }

  if (isPlainTextMime(mimeType, fileName)) {
    const text = buffer.toString('utf8');
    const blocks = parseMarkdownToBlocks(text);
    return {
      text,
      headings: blocks.filter((b) => b.kind === 'HEADING').map((b) => b.text).slice(0, 30),
    };
  }

  return {
    text: buffer.toString('utf8'),
    headings: [],
  };
}

/**
 * H-09：无状态内置文档与 Spill 溢出读取工具 read_attachment：
 * - 强制通过 FileQueryPort 校验租户归属与 CONFIRMED 状态；
 * - 支持 meta（元信息/目录概览）、range（offset + limit 无损分段翻页）、search（关键词全文匹配与上下文）；
 * - 纯文本/MD/CSV/JSON 直接解码，PDF/DOCX/XLSX 复用 @lingshu/kb 既有解析能力。
 */
export function createReadAttachmentTool(
  fileQueryPort: FileQueryPort,
  parseCachePort?: ReadAttachmentParseCachePort,
): ToolSpec {
  return {
    name: 'read_attachment',
    description:
      '按需无损读取本轮对话附件（fileId）或工具溢出文件（spillFileId），支持 meta（总字数/行数/页数/目录）、range（按 offset/limit 分段翻页）和 search（关键词全文检索）。',
    parameters: z.object({
      fileId: FileIdSchema,
      mode: z.enum(['meta', 'range', 'search']).default('meta'),
      offset: z.number().int().min(0).optional().default(0),
      limit: z.number().int().min(100).max(MAX_RANGE_CHARS).optional().default(DEFAULT_RANGE_CHARS),
      keyword: z.string().trim().min(1).max(200).optional(),
    }),
    requiredPermission: 'workspace.chat',
    isReadOnly: true,
    timeoutMs: 20_000,
    retryable: true,
    async execute(ctx, args) {
      const fileId = args.fileId as FileId;
      // 强制校验租户归属、CONFIRMED 状态与允许的场景白名单（禁止借道读取 KYB/合规/知识库等敏感文件）
      const allowedScenes = [
        { bizDomain: 'agent', bizScene: 'chat_attachment' },
        { bizDomain: 'agent', bizScene: 'tool_spill' },
      ] as const;
      const info = await fileQueryPort.getConfirmedFile(ctx.tenantId, fileId, {actor:ctx,allowedScenes});
      const cached = parseCachePort
        ? await parseCachePort.findLatestByFile(ctx.tenantId, fileId).catch(() => null)
        : null;
      const parsed: ParsedDocumentContent = cached
        ? {
            text: cached.parsedText,
            ...(cached.pageCount !== null ? { pageCount: cached.pageCount } : {}),
            headings: [],
          }
        : await (async () => {
            const { buffer } = await fileQueryPort.getObjectBuffer(ctx.tenantId, fileId, ctx, allowedScenes);
            return decodeAttachmentBuffer(buffer, info.mimeType, info.originalFileName);
          })();
      // NFR-02：读取附件或 spill 溢出文件返回给模型前统一剥离邀请链接路径与敏感字段
      const safeText = redactInviteSecretsInText(parsed.text);
      const totalChars = safeText.length;
      const totalLines = totalChars === 0 ? 0 : safeText.split('\n').length;

      if (args.mode === 'meta') {
        return {
          ok: true,
          mode: 'meta',
          fileId: info.fileId,
          fileName: info.originalFileName,
          mimeType: info.mimeType,
          sizeBytes: info.sizeBytes,
          totalChars,
          totalLines,
          ...(parsed.pageCount !== undefined ? { pageCount: parsed.pageCount } : {}),
          headings: parsed.headings,
          preview: safeText.slice(0, 600),
        };
      }

      if (args.mode === 'range') {
        const start = Math.min(args.offset, totalChars);
        const end = Math.min(start + args.limit, totalChars);
        return {
          ok: true,
          mode: 'range',
          fileId: info.fileId,
          fileName: info.originalFileName,
          offset: start,
          end,
          totalChars,
          hasMore: end < totalChars,
          nextOffset: end < totalChars ? end : null,
          content: safeText.slice(start, end),
        };
      }

      // mode === 'search'
      const kw = args.keyword?.trim();
      if (!kw) {
        return {
          ok: false,
          errorCode: 'TOOL_VALIDATION_FAILED',
          message: 'search 模式必须提供非空 keyword 参数',
        };
      }
      const lowerText = safeText.toLowerCase();
      const lowerKw = kw.toLowerCase();
      const matches: Array<{ readonly offset: number; readonly snippet: string }> = [];
      let searchFrom = 0;
      while (matches.length < MAX_SEARCH_HITS) {
        const idx = lowerText.indexOf(lowerKw, searchFrom);
        if (idx < 0) break;
        const snippetStart = Math.max(0, idx - 120);
        const snippetEnd = Math.min(totalChars, idx + kw.length + 180);
        matches.push({
          offset: idx,
          snippet: safeText.slice(snippetStart, snippetEnd),
        });
        searchFrom = idx + Math.max(1, lowerKw.length);
      }

      return {
        ok: true,
        mode: 'search',
        fileId: info.fileId,
        fileName: info.originalFileName,
        keyword: kw,
        matchCount: matches.length,
        matches,
      };
    },
  };
}
