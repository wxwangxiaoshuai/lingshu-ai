import { describe, expect, it } from 'vitest';
import {
  CreateKbDocumentBodySchema,
  KB_QA_IMPORT_TEMPLATE_ITEMS,
  KbQaItemInputSchema,
  UpdateKbChunkBodySchema,
  buildKbQaImportCsvTemplate,
  buildKbQaImportJsonTemplate,
  parseKbQaImportCsv,
  validateKbQaImportRecords,
} from './index.js';

describe('kb shared schemas & QA import templates', () => {
  it('accepts +08:00 timezone offset for effectiveFrom and expiresAt', () => {
    const doc = CreateKbDocumentBodySchema.parse({
      title: '夏季活动指南',
      sourceType: 'PLAIN_TEXT',
      plainText: '活动细则内容',
      effectiveFrom: '2026-06-01T00:00:00+08:00',
      expiresAt: '2026-08-31T23:59:59+08:00',
    });
    expect(doc.effectiveFrom).toBe('2026-06-01T00:00:00+08:00');

    const chunk = UpdateKbChunkBodySchema.parse({
      effectiveFrom: '2026-06-01T00:00:00Z',
      expiresAt: '2026-08-31T23:59:59+08:00',
    });
    expect(chunk.expiresAt).toBe('2026-08-31T23:59:59+08:00');
  });

  it('validates KB_QA_IMPORT_TEMPLATE_ITEMS 100% against KbQaItemInputSchema', () => {
    expect(KB_QA_IMPORT_TEMPLATE_ITEMS.length).toBeGreaterThanOrEqual(2);
    for (const item of KB_QA_IMPORT_TEMPLATE_ITEMS) {
      const parsed = KbQaItemInputSchema.safeParse(item);
      expect(parsed.success).toBe(true);
    }
    const jsonParsed = JSON.parse(buildKbQaImportJsonTemplate()) as unknown[];
    const result = validateKbQaImportRecords(jsonParsed);
    expect(result.errors).toEqual([]);
    expect(result.items).toHaveLength(KB_QA_IMPORT_TEMPLATE_ITEMS.length);
  });

  it('round-trips CSV template through parseKbQaImportCsv cleanly', () => {
    const csv = buildKbQaImportCsvTemplate();
    expect(csv.startsWith('\uFEFFquestion,similar_questions,answer,effective_from,expires_at')).toBe(true);
    const parsed = parseKbQaImportCsv(csv);
    expect(parsed.errors).toEqual([]);
    expect(parsed.items).toHaveLength(KB_QA_IMPORT_TEMPLATE_ITEMS.length);
    expect(parsed.items[0]?.question).toBe(KB_QA_IMPORT_TEMPLATE_ITEMS[0]?.question);
    expect(parsed.items[0]?.similarQuestions).toEqual(KB_QA_IMPORT_TEMPLATE_ITEMS[0]?.similarQuestions);
    expect(parsed.items[1]?.expiresAt).toBe('2026-08-31T23:59:59+08:00');
  });

  it('reports row-level validation errors on invalid CSV rows', () => {
    const badCsv = 'question,similar_questions,answer\n"","问法A","答复内容"\n"问题B","",""';
    const parsed = parseKbQaImportCsv(badCsv);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0]).toContain('第 1 条');
    expect(parsed.errors[1]).toContain('第 2 条');
  });
});
