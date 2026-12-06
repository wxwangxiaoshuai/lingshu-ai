import type {
  ComplianceDictLayer,
  ComplianceHit,
  ComplianceMatchMode,
  ComplianceSeverity,
  ComplianceWordId,
} from '@lingshu/shared';
import { normalizeWithIndexMap } from './normalizer.js';

/**
 * 多词库抗变体 DFA 引擎与防误杀/非重叠归并纯函数模块
 */

export interface DfaRuleEntry {
  readonly wordId: ComplianceWordId;
  readonly word: string;
  readonly normalizedWord: string;
  readonly matchMode: ComplianceMatchMode;
  readonly safePhrases: readonly string[];
  readonly severity: ComplianceSeverity;
  readonly allowTenantWhitelist: boolean;
  readonly layer: ComplianceDictLayer;
  readonly category: string;
  readonly legalBasis: string;
  readonly suggestedReplacement: string | null;
}

interface TrieNode {
  readonly children: Map<string, TrieNode>;
  readonly rules: DfaRuleEntry[];
}

export interface CompiledDfa {
  readonly root: TrieNode;
  readonly ruleCount: number;
}

const ASCII_ALNUM_RE = /^[a-z0-9]$/i;

function createTrieNode(): TrieNode {
  return { children: new Map(), rules: [] };
}

/** 编译多词库规则为 Trie/DFA 状态机 */
export function compileDfa(rules: readonly DfaRuleEntry[]): CompiledDfa {
  const root = createTrieNode();
  let ruleCount = 0;
  for (const rule of rules) {
    if (!rule.normalizedWord) continue;
    let node = root;
    for (let i = 0; i < rule.normalizedWord.length; i++) {
      const ch = rule.normalizedWord[i]!;
      let next = node.children.get(ch);
      if (!next) {
        next = createTrieNode();
        node.children.set(ch, next);
      }
      node = next;
    }
    node.rules.push(rule);
    ruleCount++;
  }
  return { root, ruleCount };
}

/** 检查原文区间 [origStart, origEnd) 是否满足英文/数字词边界条件 */
function isAsciiWordBoundaryValid(original: string, origStart: number, origEnd: number): boolean {
  const prev = origStart > 0 ? original[origStart - 1]! : '';
  const next = origEnd < original.length ? original[origEnd]! : '';
  return !ASCII_ALNUM_RE.test(prev) && !ASCII_ALNUM_RE.test(next);
}

/** 检查命中区间 [origStart, origEnd) 是否完全落入任一 safePhrase 安全区间内 */
function isCoveredBySafePhrases(
  lowerOriginal: string,
  origStart: number,
  origEnd: number,
  safePhrases: readonly string[],
): boolean {
  if (safePhrases.length === 0) return false;
  for (const phrase of safePhrases) {
    const target = phrase.toLowerCase();
    if (!target) continue;
    let from = 0;
    while (from < lowerOriginal.length) {
      const idx = lowerOriginal.indexOf(target, from);
      if (idx < 0) break;
      const phraseEnd = idx + target.length;
      if (idx <= origStart && origEnd <= phraseEnd) return true;
      from = idx + 1;
    }
  }
  return false;
}

export interface DfaScanOptions {
  /** 租户有效期内持证白名单（normalizedWord 集合，仅对 allowTenantWhitelist=true 生效） */
  readonly activeWhitelist?: ReadonlySet<string>;
  /** 已晋升的静态进化替换词（优先级高于词条默认 suggestedReplacement） */
  readonly evolvedReplacements?: ReadonlyMap<string, string>;
}

/** 扫描文本，返回按原文位置排序并合并同区间（BLOCK > WARN）后的命中列表 */
export function scanWithDfa(
  dfa: CompiledDfa,
  text: string,
  opts: DfaScanOptions = {},
): ComplianceHit[] {
  if (!text || dfa.ruleCount === 0) return [];
  const normMap = normalizeWithIndexMap(text);
  const { normalized, normToOrigStart, normToOrigEnd } = normMap;
  const bySpan = new Map<string, ComplianceHit>();
  let lowerOriginalCache: string | null = null;

  for (let i = 0; i < normalized.length; i++) {
    let node: TrieNode | undefined = dfa.root;
    for (let j = i; j < normalized.length; j++) {
      node = node.children.get(normalized[j]!);
      if (!node) break;
      if (node.rules.length === 0) continue;

      const origStart = normToOrigStart[i]!;
      const origEnd = normToOrigEnd[j]!;
      const matchedText = text.slice(origStart, origEnd);
      const spanKey = `${origStart}:${origEnd}`;

      for (const rule of node.rules) {
        if (rule.allowTenantWhitelist && opts.activeWhitelist?.has(rule.normalizedWord)) {
          continue;
        }
        if (rule.matchMode === 'WORD_BOUNDARY' && !isAsciiWordBoundaryValid(text, origStart, origEnd)) {
          continue;
        }
        if (rule.safePhrases.length > 0) {
          lowerOriginalCache ??= text.toLowerCase();
          if (isCoveredBySafePhrases(lowerOriginalCache, origStart, origEnd, rule.safePhrases)) {
            continue;
          }
        }

        const evolved = opts.evolvedReplacements?.get(rule.normalizedWord);
        const candidate: ComplianceHit = {
          wordId: rule.wordId,
          word: rule.word,
          normalizedWord: rule.normalizedWord,
          matchedText,
          start: origStart,
          end: origEnd,
          severity: rule.severity,
          layer: rule.layer,
          category: rule.category,
          legalBasis: rule.legalBasis,
          suggestedReplacement: evolved ?? rule.suggestedReplacement,
        };

        const existing = bySpan.get(spanKey);
        if (!existing || (existing.severity !== 'BLOCK' && candidate.severity === 'BLOCK')) {
          bySpan.set(spanKey, candidate);
        }
      }
    }
  }

  return [...bySpan.values()].sort((a, b) => a.start - b.start || b.end - a.end);
}

/**
 * 重叠命中区间非重叠归并（DR-04）：
 * 优先保留 BLOCK > WARN，同级取更长跨度、再按起点靠前，
 * 保证输出区间严格满足 prev.end <= next.start，杜绝嵌套/重叠词倒序替换撕裂原文。
 */
export function mergeNonOverlappingHits(hits: readonly ComplianceHit[]): ComplianceHit[] {
  const ranked = [...hits].sort((a, b) => {
    const sevDiff = (b.severity === 'BLOCK' ? 1 : 0) - (a.severity === 'BLOCK' ? 1 : 0);
    if (sevDiff !== 0) return sevDiff;
    const lenDiff = (b.end - b.start) - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const selected: ComplianceHit[] = [];
  for (const hit of ranked) {
    const overlaps = selected.some((s) => !(hit.end <= s.start || hit.start >= s.end));
    if (!overlaps) selected.push(hit);
  }
  return selected.sort((a, b) => a.start - b.start);
}

/** 按非重叠命中区间倒序原地静态替换，防止下标偏移 */
export function applyStaticReplacementsReverse(
  original: string,
  hits: readonly ComplianceHit[],
  resolveReplacement: (hit: ComplianceHit) => string | null,
): {
  readonly text: string;
  readonly applied: Array<{ hit: ComplianceHit; replacement: string }>;
} {
  const nonOverlapping = mergeNonOverlappingHits(hits);
  const applied: Array<{ hit: ComplianceHit; replacement: string }> = [];
  let result = original;

  for (let i = nonOverlapping.length - 1; i >= 0; i--) {
    const hit = nonOverlapping[i]!;
    const replacement = resolveReplacement(hit);
    if (!replacement) continue;
    result = result.slice(0, hit.start) + replacement + result.slice(hit.end);
    applied.push({ hit, replacement });
  }

  applied.reverse();
  return { text: result, applied };
}
