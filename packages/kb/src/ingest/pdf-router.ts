import { PDFDocument } from 'pdf-lib';

export interface PdfPageProbe {
  readonly pageNo: number;
  readonly extractedText: string;
  readonly nonWsChars: number;
  readonly garbledCharRatio: number;
  readonly hasImageOp: boolean;
  readonly hasMultiColumnOrTable: boolean;
}

export type PdfPageRoute = 'LOCAL_TEXT' | 'OCR_LAYOUT';

const MIN_LOCAL_TEXT_CHARS = 50;
const MAX_GARBLED_RATIO = 0.02;

/** 零漂移保守判定：仅同时满足文本充足、无乱码、无图像算子、无多栏/表格特征才走本地直提 */
export function classifyPdfPage(probe: PdfPageProbe, forceOcr = false): PdfPageRoute {
  if (forceOcr) return 'OCR_LAYOUT';
  if (probe.nonWsChars < MIN_LOCAL_TEXT_CHARS) return 'OCR_LAYOUT';
  if (probe.garbledCharRatio >= MAX_GARBLED_RATIO) return 'OCR_LAYOUT';
  if (probe.hasImageOp || probe.hasMultiColumnOrTable) return 'OCR_LAYOUT';
  return 'LOCAL_TEXT';
}

/** 将需要 OCR 的页码合并为连续区间，再按 maxPagesPerCall 切批调用 978 ocr.parse */
export function coalescePageRanges(
  ocrPages: readonly number[],
  maxPagesPerCall: number,
): Array<{ readonly start: number; readonly end: number }> {
  if (ocrPages.length === 0) return [];
  const cap = Math.max(1, maxPagesPerCall);
  const sorted = [...new Set(ocrPages)].sort((a, b) => a - b);
  const ranges: Array<{ start: number; end: number }> = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur === prev + 1 && cur - start + 1 <= cap) {
      prev = cur;
    } else {
      ranges.push({ start, end: prev });
      start = cur;
      prev = cur;
    }
  }
  ranges.push({ start, end: prev });
  return ranges;
}

/** 使用 pdf-lib 探测 PDF 真实页数 */
export async function getPdfPageCount(buffer: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  return doc.getPageCount();
}

/** 使用 pdf-lib 按 1-based 页码区间抽离子 PDF Buffer（供 ocr_paddle 等无原生分页参数的引擎调用） */
export async function extractPdfPageRangeBuffer(
  buffer: Uint8Array,
  startPage: number,
  endPage: number,
): Promise<Uint8Array> {
  const srcDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const s = Math.max(1, startPage);
  const e = Math.min(total, endPage);
  const indices: number[] = [];
  for (let p = s; p <= e; p++) indices.push(p - 1);
  const subDoc = await PDFDocument.create();
  const copied = await subDoc.copyPages(srcDoc, indices);
  for (const page of copied) subDoc.addPage(page);
  return subDoc.save();
}

/** 检测文本坐标是否存在多栏排版或密集表格行列对齐特征 */
function detectMultiColumnOrTable(items: ReadonlyArray<{ str: string; x: number; y: number }>): boolean {
  const nonEmpty = items.filter((i) => i.str.trim().length > 0);
  if (nonEmpty.length < 12) return false;

  // 按 Y 坐标粗粒度分行（容差 4pt），统计同行出现 >=3 个明显 X 间隔列的行数
  const rows = new Map<number, number[]>();
  for (const item of nonEmpty) {
    const yBucket = Math.round(item.y / 4);
    const xs = rows.get(yBucket) ?? [];
    xs.push(item.x);
    rows.set(yBucket, xs);
  }
  let multiColRows = 0;
  for (const xs of rows.values()) {
    if (xs.length < 3) continue;
    xs.sort((a, b) => a - b);
    let distinctCols = 1;
    for (let i = 1; i < xs.length; i++) {
      if (xs[i]! - xs[i - 1]! > 36) distinctCols++;
    }
    if (distinctCols >= 3) multiColRows++;
  }
  return multiColRows >= 3;
}

/**
 * 使用 pdfjs-dist legacy Node 构建逐页轻量探测文本层、图像算子与坐标分布：
 * 显式关闭 worker，每页立即 page.cleanup()，finally 强制 doc.destroy() 防止内存泄漏
 */
export async function probePdfPages(buffer: Uint8Array): Promise<PdfPageProbe[]> {
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
    OPS: { paintImageXObject: number; paintInlineImageXObject: number };
    getDocument: (src: Record<string, unknown>) => {
      destroy?: () => Promise<void>;
      promise: Promise<{
        numPages: number;
        getPage: (n: number) => Promise<{
          getTextContent: () => Promise<{ items: Array<{ str?: string; transform?: number[] }> }>;
          getOperatorList: () => Promise<{ fnArray: number[] }>;
          cleanup: () => void;
        }>;
        destroy?: () => Promise<void>;
        cleanup?: () => Promise<void>;
      }>;
    };
  };

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const doc = await loadingTask.promise;
  const probes: PdfPageProbe[] = [];

  try {
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      try {
        const [textContent, opList] = await Promise.all([page.getTextContent(), page.getOperatorList()]);
        const textItems: Array<{ str: string; x: number; y: number }> = [];
        const parts: string[] = [];
        for (const raw of textContent.items) {
          const str = typeof raw.str === 'string' ? raw.str : '';
          if (!str) continue;
          parts.push(str);
          const x = Array.isArray(raw.transform) ? (raw.transform[4] ?? 0) : 0;
          const y = Array.isArray(raw.transform) ? (raw.transform[5] ?? 0) : 0;
          textItems.push({ str, x, y });
        }
        const extractedText = parts.join(' ').replace(/\s+/g, ' ').trim();
        const nonWs = extractedText.replace(/\s+/g, '');
        const garbledCount = (nonWs.match(/\uFFFD/g) ?? []).length;
        const hasImageOp = opList.fnArray.some(
          (fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject,
        );
        probes.push({
          pageNo,
          extractedText,
          nonWsChars: nonWs.length,
          garbledCharRatio: nonWs.length > 0 ? garbledCount / nonWs.length : 1,
          hasImageOp,
          hasMultiColumnOrTable: detectMultiColumnOrTable(textItems),
        });
      } finally {
        page.cleanup();
      }
    }
  } finally {
    if (typeof doc.destroy === 'function') {
      await doc.destroy();
    } else if (typeof loadingTask.destroy === 'function') {
      await loadingTask.destroy();
    } else if (typeof doc.cleanup === 'function') {
      await doc.cleanup();
    }
  }

  return probes;
}
