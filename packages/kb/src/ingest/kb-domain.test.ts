import { describe, expect, it } from 'vitest';
import type { FileId, KbChildChunkId, KbDocumentId, KbId, KbParentChunkId, StoreId } from '@lingshu/shared';
import { createJiebaTokenizer } from '../tokenizer/jieba.tokenizer.js';
import { classifyPdfPage, coalescePageRanges } from './pdf-router.js';
import { detectRepeatedLogoHashes, isDecorativeNoiseImage } from './image-bridge.js';
import { chunkParsedBlocks, sliceTableBlock } from './chunker.js';
import { parseCsvBuffer, parseMarkdownToBlocks } from './document-parser.js';
import { dedupeByParentAndApplyBudget, fuseAndWeightCandidates } from '../search/rrf-fusion.js';

describe('@lingshu/kb T4 纯领域引擎单测', () => {
  it('jieba 分词器：索引端保留词频与英文型号，查询端去重截断且空查询安全跳过', () => {
    const tokenizer = createJiebaTokenizer();
    const indexed = tokenizer.tokenizeForIndex('美容仪 X200Pro 价格表：X200Pro 享受终身质保服务');
    expect(indexed).toContain('x200pro');
    // 保留重复词频（不做 Set 去重）
    expect(indexed.split(' ').filter((w) => w === 'x200pro').length).toBeGreaterThanOrEqual(2);

    const qTokens = tokenizer.tokenizeForQuery('请问 X200Pro 怎么售后？&|!()');
    expect(qTokens).toContain('x200pro');
    expect(tokenizer.toOrTsQuery('！！！...的了在')).toBe('');
    expect(tokenizer.tokenizeForQuery('词 '.repeat(50) + 'a1 b2 c3 d4 e5 f6 g7 h8 i9 j0 k1 l2 m3 n4 o5 p6 q7 r8 s9 t0 u1 v2 w3 x4 y5 z6').length).toBeLessThanOrEqual(24);
  });

  it('PDF 按页保守分流：纯文本单栏走 LOCAL_TEXT，含图/表格/乱码/低字数回退 OCR_LAYOUT', () => {
    expect(
      classifyPdfPage({
        pageNo: 1,
        extractedText: '本手册介绍了门店日常接待与售后保障的完整标准流程，确保每位顾客都能获得一致的高品质服务体验。',
        nonWsChars: 60,
        garbledCharRatio: 0,
        hasImageOp: false,
        hasMultiColumnOrTable: false,
      }),
    ).toBe('LOCAL_TEXT');

    expect(
      classifyPdfPage({
        pageNo: 2,
        extractedText: '本页包含高清商品海报图，必须回退 OCR 解析提取子图。'.repeat(3),
        nonWsChars: 80,
        garbledCharRatio: 0,
        hasImageOp: true,
        hasMultiColumnOrTable: false,
      }),
    ).toBe('OCR_LAYOUT');

    expect(
      classifyPdfPage({
        pageNo: 3,
        extractedText: '价目表多栏数据'.repeat(10),
        nonWsChars: 70,
        garbledCharRatio: 0,
        hasImageOp: false,
        hasMultiColumnOrTable: true,
      }),
    ).toBe('OCR_LAYOUT');

    expect(coalescePageRanges([2, 3, 4, 5, 6, 9, 10], 3)).toEqual([
      { start: 2, end: 4 },
      { start: 5, end: 6 },
      { start: 9, end: 10 },
    ]);
  });

  it('内嵌图去噪与同文档重复 Logo 检测', () => {
    expect(isDecorativeNoiseImage({ byteLength: 2048, width: 200, height: 200 })).toBe(true);
    expect(isDecorativeNoiseImage({ byteLength: 20_000, width: 32, height: 32 })).toBe(true);
    expect(isDecorativeNoiseImage({ byteLength: 20_000, width: 1600, height: 20 })).toBe(true);
    expect(isDecorativeNoiseImage({ byteLength: 20_000, width: 640, height: 480 })).toBe(false);

    const logos = detectRepeatedLogoHashes([
      { sha256: 'logo_hash', pageNo: 1 },
      { sha256: 'logo_hash', pageNo: 2 },
      { sha256: 'logo_hash', pageNo: 3 },
      { sha256: 'product_hash', pageNo: 2 },
      { sha256: 'product_hash', pageNo: 5 },
    ]);
    expect(logos.has('logo_hash')).toBe(true);
    expect(logos.has('product_hash')).toBe(false);
  });

  it('表格防碎：<=2000 字原子父块生成多条带表头子块，>2000 字分片每片头部注入完整表头', () => {
    const header = '| 型号 | 价格 | 保修期 |\n| --- | --- | --- |';
    const smallRows = Array.from({ length: 20 }, (_, i) => `| X${100 + i}Pro | ¥${1999 + i * 100} | ${24}个月 |`);
    const smallDrafts = sliceTableBlock(
      { kind: 'TABLE', text: '', tableHeaderRow: header, tableDataRows: smallRows },
      ['产品目录', '价目表'],
    );
    expect(smallDrafts).toHaveLength(1);
    expect(smallDrafts[0]!.children.length).toBeGreaterThan(1);
    // 确保后半表行也出现在子块中并携带表头
    expect(smallDrafts[0]!.children.some((c) => c.content.includes('X119Pro') && c.content.includes('| 型号 | 价格 | 保修期 |'))).toBe(true);

    const hugeRows = Array.from({ length: 120 }, (_, i) => `| 旗舰型号-${i} | 零售价 ¥${2999 + i} | 全国联保三年含上门服务 |`);
    const hugeDrafts = sliceTableBlock(
      { kind: 'TABLE', text: '', tableHeaderRow: header, tableDataRows: hugeRows },
      ['价目表'],
    );
    expect(hugeDrafts.length).toBeGreaterThan(1);
    for (const d of hugeDrafts) {
      expect(d.content).toContain('| 型号 | 价格 | 保修期 |');
    }
  });

  it('Markdown/CSV 解析与 Parent-Child 面包屑 + Q&A 原子单元', () => {
    const mdBlocks = parseMarkdownToBlocks('# 售后政策\n## 退换货\n7 天无理由退货。\n\n| 项目 | 时效 |\n| --- | --- |\n| 退款 | 24小时 |');
    const drafts = chunkParsedBlocks([
      ...mdBlocks,
      {
        kind: 'QA',
        text: '',
        qa: {
          question: '支持开发票吗？',
          similarQuestions: ['能开专票吗', '发票怎么申请'],
          answer: '支持电子普票与增值税专票，订单完成后 3 天内自动开具。',
          attachmentFileIds: ['file_invoice' as FileId],
        },
      },
    ]);
    expect(drafts.some((d) => d.chunkType === 'TEXT' && d.sectionPath.join('>') === '售后政策>退换货')).toBe(true);
    expect(drafts.some((d) => d.chunkType === 'TABLE')).toBe(true);
    const qaDraft = drafts.find((d) => d.chunkType === 'QA');
    expect(qaDraft?.children).toHaveLength(3);
    expect(qaDraft?.assets).toHaveLength(1);

    const csvBlocks = parseCsvBuffer(Buffer.from('名称,价格\n"水光针,基础版",699\n热玛吉,3999'), '项目表');
    expect(csvBlocks.some((b) => b.kind === 'TABLE' && b.tableDataRows?.length === 2)).toBe(true);
  });

  it('RRF 融合、门店专属库加权与 maxContextChars 预算截断', () => {
    const storeA = 'st_a' as StoreId;
    const base = {
      kbId: 'kb_1' as KbId,
      documentId: 'kbd_1' as KbDocumentId,
      documentTitle: '测试文档',
      chunkType: 'TEXT' as const,
      sectionPath: [],
      pageNo: 1,
      childContent: '内容',
      rawScore: 0.9,
    };
    const fused = fuseAndWeightCandidates({
      vectorRanked: [
        { ...base, childChunkId: 'kbc_global' as KbChildChunkId, parentChunkId: 'kbp_1' as KbParentChunkId, scope: 'TENANT_GLOBAL', storeId: null },
        { ...base, childChunkId: 'kbc_store' as KbChildChunkId, parentChunkId: 'kbp_2' as KbParentChunkId, scope: 'STORE_SCOPED', storeId: storeA },
      ],
      ftsRanked: [],
      currentStoreId: storeA,
    });
    expect(fused[0]?.childChunkId).toBe('kbc_store');
    expect(fused[0]?.storeBoosted).toBe(true);

    const budgeted = dedupeByParentAndApplyBudget({
      hits: [
        {
          parentChunkId: 'kbp_qa' as KbParentChunkId,
          matchedChildChunkId: 'kbc_1' as KbChildChunkId,
          kbId: 'kb_1' as KbId,
          scope: 'TENANT_GLOBAL',
          documentId: 'kbd_1' as KbDocumentId,
          documentTitle: 'Q&A',
          chunkType: 'QA',
          sectionPath: [],
          content: 'A'.repeat(300),
          score: 0.92,
          attachments: [],
        },
        {
          parentChunkId: 'kbp_2' as KbParentChunkId,
          matchedChildChunkId: 'kbc_2' as KbChildChunkId,
          kbId: 'kb_1' as KbId,
          scope: 'TENANT_GLOBAL',
          documentId: 'kbd_1' as KbDocumentId,
          documentTitle: 'Doc2',
          chunkType: 'TEXT',
          sectionPath: [],
          content: 'B'.repeat(300),
          score: 0.7,
          attachments: [],
        },
      ],
      topK: 5,
      maxContextChars: 400,
    });
    expect(budgeted.hits).toHaveLength(1);
    expect(budgeted.highConfidenceQaMatch).toBe(true);
  });
});
