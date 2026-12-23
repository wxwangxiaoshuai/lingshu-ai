import type { ViralDraftSections } from '@lingshu/shared';

export interface ComparableDraft {
  readonly draftId: string;
  readonly platform: string;
  readonly sections: ViralDraftSections;
  /** 待剥离的平台名、账号称谓、话题标签、引流暗号 */
  readonly stripTokens: readonly string[];
}

/** 单段字符 bigram Jaccard 相似度上限：超过 0.85 视为无实质变化，杜绝首尾加 1 个语气词绕过 */
const SECTION_SIMILARITY_MAX = 0.85;

export function normalizeForCompare(raw: string, stripTokens: readonly string[]): string {
  // 先统一小写再剥离 stripTokens，避免大小写暗号漏剥
  let out = raw.toLowerCase();
  for (const tk of stripTokens) {
    const clean = tk.trim().toLowerCase();
    if (clean) out = out.split(clean).join('');
  }
  return out.replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function bigramJaccard(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const setA = new Set<string>();
  const setB = new Set<string>();
  for (let i = 0; i < a.length - 1; i += 1) setA.add(a.slice(i, i + 2));
  for (let i = 0; i < b.length - 1; i += 1) setB.add(b.slice(i, i + 2));
  let inter = 0;
  for (const g of setA) {
    if (setB.has(g)) inter += 1;
  }
  return inter / (setA.size + setB.size - inter);
}

/**
 * BR-16 / AC-33：跨平台内容差异化门禁
 * - 剥离平台名/标签/暗号后正文完全相同直接拦截；
 * - 开场（opening）、主体（body）、行动引导（cta）三段至少两项实质变化（bigram Jaccard ≤ 0.85）。
 */
export function checkCrossPlatformDifferentiation(
  drafts: readonly ComparableDraft[],
):
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly conflicts: readonly {
        readonly a: string;
        readonly b: string;
        readonly changedSections: number;
        readonly reason: string;
      }[];
    } {
  const conflicts: Array<{ a: string; b: string; changedSections: number; reason: string }> = [];
  for (let i = 0; i < drafts.length; i += 1) {
    for (let j = i + 1; j < drafts.length; j += 1) {
      const a = drafts[i]!;
      const b = drafts[j]!;
      const fullA = normalizeForCompare(a.sections.opening + a.sections.body + a.sections.cta, a.stripTokens);
      const fullB = normalizeForCompare(b.sections.opening + b.sections.body + b.sections.cta, b.stripTokens);
      if (fullA === fullB) {
        conflicts.push({
          a: a.draftId,
          b: b.draftId,
          changedSections: 0,
          reason: '剥离平台名、话题标签与引流暗号后正文完全相同',
        });
        continue;
      }
      const pairs: Array<[string, string]> = [
        [normalizeForCompare(a.sections.opening, a.stripTokens), normalizeForCompare(b.sections.opening, b.stripTokens)],
        [normalizeForCompare(a.sections.body, a.stripTokens), normalizeForCompare(b.sections.body, b.stripTokens)],
        [normalizeForCompare(a.sections.cta, a.stripTokens), normalizeForCompare(b.sections.cta, b.stripTokens)],
      ];
      const changed = pairs.filter(([x, y]) => bigramJaccard(x, y) <= SECTION_SIMILARITY_MAX).length;
      if (changed < 2) {
        conflicts.push({
          a: a.draftId,
          b: b.draftId,
          changedSections: changed,
          reason: '开场钩子、主体论据、行动引导三段中实质变化不足两项',
        });
      }
    }
  }
  return conflicts.length === 0 ? { ok: true } : { ok: false, conflicts };
}
