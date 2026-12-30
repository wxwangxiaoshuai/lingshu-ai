import JSZip from 'jszip';
import type { LegalContractFinding, LegalFileFormat } from '@lingshu/shared';

export interface AcceptedFindingPatch {
  readonly findingId: string;
  readonly title: string;
  readonly originalText: string;
  readonly finalText: string;
  readonly explanation: string;
  readonly severity: LegalContractFinding['severity'];
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildParagraphXml(text: string, opts?: { readonly bold?: boolean }): string {
  const rPr = opts?.bold ? '<w:rPr><w:b/></w:rPr>' : '';
  return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

/** 构造最小合法 OOXML .docx Buffer（供 PDF/图片源或报告导出使用，零磁盘残留） */
async function buildMinimalDocxBuffer(paragraphsXml: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${paragraphsXml}<w:sectPr/></w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

function buildAppendixXml(
  unmatched: readonly AcceptedFindingPatch[],
  preSignChecklist: readonly string[],
  disclaimer: string,
): string {
  const parts: string[] = [];
  if (unmatched.length > 0) {
    parts.push(buildParagraphXml('【补充修订汇总表（原排版复杂未能原位定位项）】', { bold: true }));
    for (const item of unmatched) {
      parts.push(buildParagraphXml(`• ${item.title}`, { bold: true }));
      if (item.originalText) parts.push(buildParagraphXml(`  原文摘录：${item.originalText}`));
      parts.push(buildParagraphXml(`  建议改为：${item.finalText}`));
      parts.push(buildParagraphXml(`  修订理由：${item.explanation}`));
    }
  }
  parts.push(buildParagraphXml('【签字盖章前 3 步防坑自查清单】', { bold: true }));
  preSignChecklist.forEach((step, idx) => {
    parts.push(buildParagraphXml(`${idx + 1}. ${step}`));
  });
  parts.push(buildParagraphXml(`【免责声明】${disclaimer}`));
  return parts.join('');
}

/**
 * 905 OOXML 内存高保真双版导出引擎（零容器磁盘残留）：
 * - 原件为 .docx 时解包 word/document.xml：
 *   - DOCX_REDLINE：原位注入标准 <w:del w:author="畅营家 AI 法务官"> 与 <w:ins> 修订标记；
 *   - DOCX_CLEAN：原位替换为干净定稿文本；
 *   - 跨 Run 复杂结构或锚点未命中项安全降级至文末「补充修订汇总表」，保证 100% 合法可打开且零丢失。
 * - 原件为 PDF/图片或导出报告/律师交底包时，内存构建标准结构化 .docx。
 */
export async function exportContractDocxBuffer(params: {
  readonly title: string;
  readonly sourceFormat: LegalFileFormat;
  readonly sourceBuffer?: Buffer;
  readonly mode: 'DOCX_REDLINE' | 'DOCX_CLEAN' | 'REPORT_DOCX' | 'LAWYER_PACK';
  readonly acceptedFindings: readonly AcceptedFindingPatch[];
  readonly preSignChecklist: readonly string[];
  readonly disclaimer: string;
}): Promise<{ readonly buffer: Buffer; readonly degradedAnchorsCount: number }> {
  const nowIso = new Date().toISOString();

  // 非原件双版（如报告/律师交底包/PDF/图片源）直接构建干净结构化 .docx
  if (
    params.sourceFormat !== 'DOCX' ||
    !params.sourceBuffer ||
    params.mode === 'REPORT_DOCX' ||
    params.mode === 'LAWYER_PACK'
  ) {
    const header =
      params.mode === 'LAWYER_PACK'
        ? `${params.title} —— 律师交底资料包`
        : params.mode === 'REPORT_DOCX'
          ? `${params.title} —— 合同合规审查报告`
          : `${params.title}（${params.mode === 'DOCX_REDLINE' ? '修订对照版' : '净稿版'}）`;

    const bodyParts = [buildParagraphXml(header, { bold: true })];
    for (const item of params.acceptedFindings) {
      bodyParts.push(buildParagraphXml(`【${item.title}】`, { bold: true }));
      if (params.mode !== 'DOCX_CLEAN' && item.originalText) {
        bodyParts.push(buildParagraphXml(`原条款：${item.originalText}`));
      }
      bodyParts.push(buildParagraphXml(`修订后：${item.finalText}`));
      if (params.mode !== 'DOCX_CLEAN') {
        bodyParts.push(buildParagraphXml(`风险与依据：${item.explanation}`));
      }
    }
    bodyParts.push(buildAppendixXml([], params.preSignChecklist, params.disclaimer));
    return {
      buffer: await buildMinimalDocxBuffer(bodyParts.join('')),
      degradedAnchorsCount: 0,
    };
  }

  // 原件为 .docx：内存解包并原位注入 OOXML 修订/净稿
  const zip = await JSZip.loadAsync(params.sourceBuffer);
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) {
    const fallback = await exportContractDocxBuffer({ ...params, sourceBuffer: undefined });
    return { buffer: fallback.buffer, degradedAnchorsCount: params.acceptedFindings.length };
  }

  let patchedXml = docXml;
  const unmatched: AcceptedFindingPatch[] = [];
  let revId = 1001;

  for (const patch of params.acceptedFindings) {
    const anchor = escapeXml(patch.originalText.trim());
    if (!anchor || !patchedXml.includes(anchor)) {
      unmatched.push(patch);
      continue;
    }
    const replacementText = escapeXml(patch.finalText);
    if (params.mode === 'DOCX_CLEAN') {
      patchedXml = patchedXml.replace(anchor, () => replacementText);
    } else {
      // 在文本节点内部安全闭合当前 <w:t> / <w:r> 并插入标准 OOXML 修订节点（使用函数替换器防止 $1/$& 特殊符破坏 XML）
      const delId = revId++;
      const insId = revId++;
      const trackedXml =
        `</w:t></w:r>` +
        `<w:del w:id="${delId}" w:author="畅营家 AI 法务官" w:date="${nowIso}"><w:r><w:delText xml:space="preserve">${anchor}</w:delText></w:r></w:del>` +
        `<w:ins w:id="${insId}" w:author="畅营家 AI 法务官" w:date="${nowIso}"><w:r><w:t xml:space="preserve">${replacementText}</w:t></w:r></w:ins>` +
        `<w:r><w:t xml:space="preserve">`;
      patchedXml = patchedXml.replace(anchor, () => trackedXml);
    }
  }

  const appendixXml = buildAppendixXml(unmatched, params.preSignChecklist, params.disclaimer);
  if (patchedXml.includes('<w:sectPr')) {
    patchedXml = patchedXml.replace('<w:sectPr', () => `${appendixXml}<w:sectPr`);
  } else if (patchedXml.includes('</w:body>')) {
    patchedXml = patchedXml.replace('</w:body>', () => `${appendixXml}</w:body>`);
  }

  zip.file('word/document.xml', patchedXml);
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return { buffer, degradedAnchorsCount: unmatched.length };
}

/**
 * 903 模板起草结构化 .docx 导出引擎（0 积分，内存构建含标题、编号条款、签字盖章栏与固定免责）
 */
export async function buildStructuredDocxBuffer(params: {
  readonly title: string;
  readonly clauses: readonly { readonly heading: string; readonly body: string }[];
  readonly customSummary?: string | null;
  readonly disclaimer: string;
}): Promise<Buffer> {
  const parts: string[] = [buildParagraphXml(params.title, { bold: true })];
  if (params.customSummary?.trim()) {
    parts.push(buildParagraphXml(`【AI 定制与企业底线落地摘要】${params.customSummary.trim()}`));
  }
  for (const clause of params.clauses) {
    if (clause.heading.trim()) {
      parts.push(buildParagraphXml(clause.heading.trim(), { bold: true }));
    }
    for (const line of clause.body.split('\n')) {
      if (line.trim()) parts.push(buildParagraphXml(line.trim()));
    }
  }
  parts.push(buildParagraphXml('【签字盖章栏】', { bold: true }));
  parts.push(buildParagraphXml('甲方（签字/盖章）：____________________    签署日期：____年____月____日'));
  parts.push(buildParagraphXml('乙方（签字/盖章）：____________________    签署日期：____年____月____日'));
  parts.push(buildParagraphXml(`【免责声明】${params.disclaimer}`));
  return buildMinimalDocxBuffer(parts.join(''));
}
