import mammoth from 'mammoth';
import type {
  LegalContractClause,
  LegalContractType,
  LegalCoreElements,
  LegalFileFormat,
  LegalOffPaperPitfall,
} from '@lingshu/shared';
import {
  getDefaultChecklistByContractType,
  inferContractTypeFromText,
  isLikelyNaturalPerson,
} from '../domain/entity-classifier.js';
import { detectOffPaperPitfalls } from '../domain/off-paper-pitfalls.js';

export interface ParsedContractDocument {
  readonly fullText: string;
  readonly clauses: LegalContractClause[];
  readonly contractType: LegalContractType;
  readonly parties: string[];
  readonly coreElements: LegalCoreElements;
  readonly preliminaryPitfalls: LegalOffPaperPitfall[];
  readonly defaultChecklist: string[];
}

/** 将纯文本切分为带 paragraphIndex 的结构化合同条款 */
export function splitTextToClauses(rawText: string): LegalContractClause[] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  return lines.map((line, idx) => {
    const headingMatch = line.match(/^(第[一二三四五六七八九十百\d]+[条章款]|[一二三四五六七八九十]+、|\d+\.)/);
    return {
      clauseId: `cl_${idx + 1}`,
      paragraphIndex: idx,
      heading: headingMatch ? headingMatch[1] : undefined,
      text: line,
    };
  });
}

/** 从合同正文提取甲乙双方主体名称与 6 项核心交易要素（0 LLM 极速抽取，供 3 秒快扫与 903 台账衔接） */
export function extractPartiesAndCoreElements(fullText: string): {
  readonly parties: string[];
  readonly coreElements: LegalCoreElements;
} {
  const parties: string[] = [];
  const partyRe = /(?:甲方|乙方|出租方|承租方|发包方|承包方|品牌方|加盟商|供方|需方)[^：:\n]{0,12}[：:]\s*([^\n（(，,。;；]{2,40})/g;
  let m: RegExpExecArray | null;
  while ((m = partyRe.exec(fullText)) !== null && parties.length < 4) {
    const name = m[1]?.trim();
    if (name && !parties.includes(name) && !/^_+$/.test(name)) {
      parties.push(name);
    }
  }

  const amountMatch = fullText.match(/(?:合同总额|总金额|月租金|加盟费|总价款|费用总额)[^0-9¥￥]{0,12}([¥￥]?\s*[\d,]+(?:\.\d+)?\s*(?:万元|元))/);
  const termMatch = fullText.match(/(?:租期|合作期限|履行期限|合同期限)[：:为]?\s*([^\n，,。;；]{2,40})/);
  const payMatch = fullText.match(/(?:付款方式|结算方式|支付方式)[：:]?\s*([^\n。;；]{4,80})/);
  const penaltyMatch = fullText.match(/(?:违约金)[^\n。;；]{2,80}/);
  const courtMatch = fullText.match(/(?:管辖法院|争议解决|仲裁委员会)[^\n。;；]{2,60}/);
  const expiryMatch = fullText.match(/(?:至|到期日|截止至)\s*(\d{4}[-年/.]\d{1,2}[-月/.]\d{1,2}日?)/);

  return {
    parties,
    coreElements: {
      amount: amountMatch?.[1]?.trim() ?? null,
      term: termMatch?.[1]?.trim() ?? null,
      paymentMethod: payMatch?.[1]?.trim() ?? null,
      penaltyClause: penaltyMatch?.[0]?.trim() ?? null,
      jurisdiction: courtMatch?.[0]?.trim() ?? null,
      expiryDate: expiryMatch?.[1]?.trim() ?? null,
    },
  };
}

/**
 * 解析合同原件 Buffer（.docx / .pdf / 文本）并输出 3 秒快扫所需全部元数据
 */
export async function parseContractBuffer(input: {
  readonly fileFormat: LegalFileFormat;
  readonly buffer: Buffer;
  readonly fallbackText?: string;
}): Promise<ParsedContractDocument> {
  let fullText = (input.fallbackText ?? '').trim();

  if (!fullText && input.fileFormat === 'DOCX') {
    const extracted = await mammoth.extractRawText({ buffer: input.buffer }).catch(() => ({ value: '' }));
    fullText = extracted.value.trim();
  }

  if (!fullText && input.fileFormat === 'PDF') {
    // 使用 pdfjs-dist legacy Node 构建逐页提取标准 PDF 文本层，finally 强制释放防止内存泄漏
    try {
      const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as unknown as {
        getDocument: (src: Record<string, unknown>) => {
          destroy?: () => Promise<void>;
          promise: Promise<{
            numPages: number;
            getPage: (n: number) => Promise<{
              getTextContent: () => Promise<{ items: Array<{ str?: string }> }>;
              cleanup: () => void;
            }>;
            destroy?: () => Promise<void>;
            cleanup?: () => Promise<void>;
          }>;
        };
      };
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(input.buffer),
        useSystemFonts: false,
        disableFontFace: true,
        isEvalSupported: false,
        verbosity: 0,
      });
      const doc = await loadingTask.promise;
      try {
        const pageTexts: string[] = [];
        for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
          const page = await doc.getPage(pageNo);
          try {
            const textContent = await page.getTextContent();
            const line = textContent.items
              .map((it) => (typeof it.str === 'string' ? it.str : ''))
              .filter(Boolean)
              .join(' ')
              .trim();
            if (line) pageTexts.push(line);
          } finally {
            page.cleanup();
          }
        }
        fullText = pageTexts.join('\n').trim();
      } finally {
        await doc.cleanup?.().catch(() => undefined);
        await doc.destroy?.().catch(() => undefined);
      }
    } catch {
      // 损坏 PDF 或无文本层扫描件时降级可读字符片段，待上层 Vision OCR 兜底
      const utf8Preview = input.buffer
        .toString('utf8')
        .replace(/[^\u4e00-\u9fa5a-zA-Z0-9，。；：、（）()\s¥￥%.\-_/]/g, ' ');
      fullText = utf8Preview.replace(/\s{2,}/g, '\n').trim();
    }
  }

  if (!fullText) {
    fullText = input.buffer.toString('utf8').trim();
  }

  const clauses = splitTextToClauses(fullText);
  const contractType = inferContractTypeFromText(fullText);
  const { parties, coreElements } = extractPartiesAndCoreElements(fullText);
  const counterpartyCandidate = parties[1] ?? parties[0] ?? null;
  const preliminaryPitfalls = detectOffPaperPitfalls({
    fullText,
    counterpartyName: counterpartyCandidate,
    isNaturalPerson: isLikelyNaturalPerson(counterpartyCandidate),
  });
  const defaultChecklist = getDefaultChecklistByContractType(contractType);

  return {
    fullText,
    clauses,
    contractType,
    parties,
    coreElements,
    preliminaryPitfalls,
    defaultChecklist,
  };
}
