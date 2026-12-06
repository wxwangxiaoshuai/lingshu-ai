/**
 * 抗变体归一化与原文精确区间映射（纯函数）
 * - 全角 ASCII 转半角 + 英文转小写
 * - 剔除零宽字符与常见插空干扰符（空格、标点、星号、横杠、下划线、点号等）
 * - 同步维护 normToOrigStart[] / normToOrigEnd[]，确保 original.slice(start, end) 精准覆盖变体片段
 */

export interface NormalizedTextMap {
  readonly original: string;
  readonly normalized: string;
  /** normToOrigStart[i] = normalized[i] 在 original 中的起始下标 */
  readonly normToOrigStart: readonly number[];
  /** normToOrigEnd[i] = normalized[i] 在 original 中的结束下标（开区间） */
  readonly normToOrigEnd: readonly number[];
}

/** 常见插空干扰符集合（查表 O(1)，避免逐字符正则开销） */
const IGNORED_SEPARATORS = new Set([
  ' ', '\t', '\n', '\r', '\f', '\v',
  '\u200B', '\u200C', '\u200D', '\uFEFF',
  '·', '•', '.', '*', '-', '_', '~', '`', '|', '/', '\\',
  ',', '，', '。', '、', '!', '！', '?', '？',
]);

/** 全角 ASCII（0xFF01~0xFF5E）转半角并转小写，全角空格（0x3000）转半角空格 */
function normalizeChar(code: number, ch: string): string {
  if (code === 0x3000) return ' ';
  if (code >= 0xff01 && code <= 0xff5e) {
    const halfCode = code - 0xfee0;
    if (halfCode >= 65 && halfCode <= 90) return String.fromCharCode(halfCode + 32);
    return String.fromCharCode(halfCode);
  }
  if (code >= 65 && code <= 90) return String.fromCharCode(code + 32);
  return ch;
}

/** 将原文归一化并构建精确索引映射表 */
export function normalizeWithIndexMap(original: string): NormalizedTextMap {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < original.length; i++) {
    const ch = original[i]!;
    const half = normalizeChar(original.charCodeAt(i), ch);
    if (IGNORED_SEPARATORS.has(half)) continue;
    chars.push(half);
    starts.push(i);
    ends.push(i + 1);
  }

  return {
    original,
    normalized: chars.join(''),
    normToOrigStart: starts,
    normToOrigEnd: ends,
  };
}

/** 词条快速归一化（用于入库去重与 DFA 建树） */
export function normalizeComplianceWord(word: string): string {
  return normalizeWithIndexMap(word).normalized;
}
