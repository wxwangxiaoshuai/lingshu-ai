import { describe, expect, it } from 'vitest';
import { parseWordImportContent, splitCsvLine } from './csv-word-parser';
import { resolveWhitelistStatus } from './whitelist-status';

describe('csv-word-parser (BR-06 / DR-03)', () => {
  it('支持 UTF-8 BOM、自动跳过中英文表头、双引号逗号与中文枚举别名', () => {
    const csv = [
      '\uFEFF敏感词,级别,匹配模式,分类,建议替换词,法规依据,允许白名单,安全短语',
      '全网第一,强制拦截,包含匹配,绝对化用语,口碑领先,"广告法第九条,第三款",否,第一季度;第一印象',
      '限时最低价,WARN,整词边界,价格宣传,优惠活动价,价格法,TRUE,',
      '仅填一词默认走兜底',
    ].join('\n');

    const res = parseWordImportContent(csv);
    expect(res.errorCount).toBe(0);
    expect(res.exceedsLimit).toBe(false);
    expect(res.validEntries).toHaveLength(3);

    expect(res.validEntries[0]).toMatchObject({
      word: '全网第一',
      severity: 'BLOCK',
      matchMode: 'CONTAINS',
      legalBasis: '广告法第九条,第三款',
      allowTenantWhitelist: false,
      safePhrases: ['第一季度', '第一印象'],
    });
    expect(res.validEntries[1]).toMatchObject({
      word: '限时最低价',
      severity: 'WARN',
      matchMode: 'WORD_BOUNDARY',
      allowTenantWhitelist: true,
    });
    expect(res.validEntries[2]).toMatchObject({
      word: '仅填一词默认走兜底',
      severity: 'BLOCK',
      matchMode: 'CONTAINS',
    });
  });

  it('DR-03：拦截未闭合双引号、非法布尔值与未知枚举值，绝不静默吞错', () => {
    const bad = [
      '"未闭合引号,BLOCK',
      '测试词A,BLOCK,CONTAINS,分类,替换,依据,maybe,',
      '测试词B,INVALID_SEV,CONTAINS',
    ].join('\n');

    const res = parseWordImportContent(bad);
    expect(res.validEntries).toHaveLength(0);
    expect(res.errorCount).toBe(3);
    expect(res.rows[0]!.errors[0]).toContain('未闭合的双引号');
    expect(res.rows[1]!.errors[0]).toContain('无法识别的布尔值');
    expect(res.rows[2]!.errors.length).toBeGreaterThan(0);
  });

  it('splitCsvLine 正确处理 "" 转义双引号', () => {
    const { cols, unclosedQuote } = splitCsvLine('"包含""引号""的词",BLOCK');
    expect(unclosedQuote).toBe(false);
    expect(cols).toEqual(['包含"引号"的词', 'BLOCK']);
  });

  it('超过 1000 行时标记 exceedsLimit=true', () => {
    const lines = Array.from({ length: 1001 }, (_, i) => `词条_${i + 1}`).join('\n');
    const res = parseWordImportContent(lines);
    expect(res.rows).toHaveLength(1001);
    expect(res.exceedsLimit).toBe(true);
  });
});

describe('resolveWhitelistStatus (BR-07)', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');

  it('!isActive 优先判定为 revoked，即使同时已过期', () => {
    expect(resolveWhitelistStatus({ isActive: false, expiresAt: '2026-01-01T00:00:00Z' }, now)).toBe('revoked');
  });

  it('isActive=true 且 expiresAt <= now 判定为 expired，否则为 active', () => {
    expect(resolveWhitelistStatus({ isActive: true, expiresAt: '2026-12-08T12:00:00Z' }, now)).toBe('expired');
    expect(resolveWhitelistStatus({ isActive: true, expiresAt: '2026-12-09T00:00:00Z' }, now)).toBe('active');
    expect(resolveWhitelistStatus({ isActive: true, expiresAt: null }, now)).toBe('active');
  });
});
