import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import type { ParsedBlock } from './chunker.js';
import type { RawExtractedImage } from './image-bridge.js';

/** 40 行纯 TS RFC-4180 CSV 解析器（零额外依赖） */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const text = csvText.replace(/^\uFEFF/, '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function rowsToTableBlock(rows: readonly string[][], title?: string): ParsedBlock[] {
  if (rows.length === 0) return [];
  const blocks: ParsedBlock[] = [];
  if (title) blocks.push({ kind: 'HEADING', headingLevel: 2, text: title });

  const headerCells = rows[0]!;
  const colCount = headerCells.length;
  const headerLine = `| ${headerCells.join(' | ')} |\n| ${headerCells.map(() => '---').join(' | ')} |`;
  const dataLines = rows.slice(1).map((r) => {
    const padded = Array.from({ length: colCount }, (_, i) => (r[i] ?? '').replace(/\|/g, '\\|'));
    return `| ${padded.join(' | ')} |`;
  });
  blocks.push({
    kind: 'TABLE',
    text: [headerLine, ...dataLines].join('\n'),
    tableHeaderRow: headerLine,
    tableDataRows: dataLines,
  });
  return blocks;
}

/** 解析 Markdown / 纯文本为结构化块（自动识别 ATX 标题与 Markdown 表格） */
export function parseMarkdownToBlocks(markdown: string, pageNo?: number): ParsedBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: ParsedBlock[] = [];
  let paraBuf: string[] = [];

  const flushPara = () => {
    const text = paraBuf.join('\n').trim();
    if (text) blocks.push({ kind: 'PARAGRAPH', text, pageNo });
    paraBuf = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      flushPara();
      blocks.push({
        kind: 'HEADING',
        headingLevel: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
        pageNo,
      });
      i++;
      continue;
    }

    // 识别标准 Markdown 表格（表头行 + 分隔行 |---|）
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1]!.trim())
    ) {
      flushPara();
      const headerRow = `${trimmed}\n${lines[i + 1]!.trim()}`;
      const dataRows: string[] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes('|') && lines[i]!.trim().length > 0) {
        dataRows.push(lines[i]!.trim());
        i++;
      }
      blocks.push({
        kind: 'TABLE',
        text: [headerRow, ...dataRows].join('\n'),
        tableHeaderRow: headerRow,
        tableDataRows: dataRows,
        pageNo,
      });
      continue;
    }

    paraBuf.push(line);
    i++;
  }
  flushPara();
  return blocks;
}

/** 解析 CSV Buffer 为防碎片化表格块（0 OCR 成本） */
export function parseCsvBuffer(buffer: Buffer, sheetName?: string): ParsedBlock[] {
  const rows = parseCsvRows(buffer.toString('utf8'));
  return rowsToTableBlock(rows, sheetName);
}

/** 解析 XLSX Buffer（多工作表，0 OCR 成本） */
export async function parseXlsxBuffer(buffer: Buffer): Promise<ParsedBlock[]> {
  const workbook = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await workbook.xlsx.load(buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
  const blocks: ParsedBlock[] = [];

  workbook.eachSheet((sheet) => {
    const rows: string[][] = [];
    sheet.eachRow((row) => {
      const cells: string[] = [];
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      for (const v of vals) {
        if (v === null || v === undefined) {
          cells.push('');
        } else if (typeof v === 'object' && 'text' in v) {
          cells.push(String((v as { text?: unknown }).text ?? '').trim());
        } else if (typeof v === 'object' && 'result' in v) {
          cells.push(String((v as { result?: unknown }).result ?? '').trim());
        } else {
          cells.push(String(v).trim());
        }
      }
      if (cells.some((c) => c.length > 0)) rows.push(cells);
    });
    blocks.push(...rowsToTableBlock(rows, sheet.name));
  });

  return blocks;
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .trim();
}

/** 解析 DOCX Buffer（mammoth 提取标题/段落/表格 + convertImage 解包内嵌图，0 OCR 成本） */
export async function parseDocxBuffer(buffer: Buffer): Promise<{
  readonly blocks: ParsedBlock[];
  readonly extractedImages: RawExtractedImage[];
}> {
  const extractedImages: RawExtractedImage[] = [];
  let imgIdx = 0;

  const result = await mammoth.convertToHtml(
    { buffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const buf = await image.readAsBuffer();
        imgIdx++;
        extractedImages.push({
          imageId: `docx_img_${imgIdx}`,
          buffer: buf,
          mimeType: image.contentType || 'image/png',
        });
        return { src: `kb-docx-img://${imgIdx}` };
      }),
    },
  );

  const html = result.value;
  const blocks: ParsedBlock[] = [];
  const tokenRe = /<(h[1-6]|p|table|li)[^>]*>([\s\S]*?)<\/\1>/gi;

  for (const match of html.matchAll(tokenRe)) {
    const tag = match[1]!.toLowerCase();
    const inner = match[2]!;
    if (tag.startsWith('h')) {
      const text = stripHtmlTags(inner);
      if (text) blocks.push({ kind: 'HEADING', headingLevel: Number(tag[1]), text });
    } else if (tag === 'table') {
      const trRows: string[][] = [];
      for (const tr of inner.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const cells = [...tr[1]!.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => stripHtmlTags(c[1]!));
        if (cells.some((c) => c.length > 0)) trRows.push(cells);
      }
      blocks.push(...rowsToTableBlock(trRows));
    } else {
      const text = stripHtmlTags(inner);
      if (text) blocks.push({ kind: 'PARAGRAPH', text });
    }
  }

  return { blocks, extractedImages };
}
