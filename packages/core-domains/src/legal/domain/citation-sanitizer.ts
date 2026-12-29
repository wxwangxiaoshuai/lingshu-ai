import type {
  LegalEvidenceLevel,
  LegalFindingSeverity,
  VerifiedLegalCitation,
} from '@lingshu/shared';

export interface RawModelFinding {
  readonly clauseId: string;
  readonly severity: LegalFindingSeverity;
  readonly title: string;
  readonly explanation: string;
  readonly citationKeys: readonly string[];
  readonly assertsStatutoryRule: boolean;
  readonly originalText: string;
  readonly suggestedText: string;
  readonly negotiationScript: string;
}

export interface SanitizedModelFinding extends Omit<RawModelFinding, 'citationKeys'> {
  readonly citationKeys: string[];
  readonly verifiedCitations: VerifiedLegalCitation[];
  readonly evidenceLevel: LegalEvidenceLevel;
}

/**
 * 905 正文/法源结构化分离与零幻觉防残句纯函数（零 I/O）：
 * 1. 防御性剥离正文里偶发偷塞的 [法:N]/[案:N]/[罚:N]/[企:N] 标记，彻底杜绝残句；
 * 2. 与核验注册表取交集，且法规类强制要求 effectiveStatus === 'EFFECTIVE'；
 * 3. 若声称法定强制规则但未命中有效法条，自动降级为 PRACTICE_SUGGESTION（实务谈判建议）。
 */
export function sanitizeFindingCitations(
  raw: RawModelFinding,
  verifiedRegistry: ReadonlyMap<string, VerifiedLegalCitation>,
): SanitizedModelFinding {
  const cleanExplanation = raw.explanation
    .replace(/[\[【](?:法|案|罚|企)[:：]\d+[\]】]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const seenKeys = new Set<string>();
  const verifiedCitations: VerifiedLegalCitation[] = [];
  for (const key of raw.citationKeys) {
    if (seenKeys.has(key)) continue;
    const hit = verifiedRegistry.get(key);
    if (!hit) continue;
    if (hit.kind === 'law' && hit.effectiveStatus !== 'EFFECTIVE') continue;
    seenKeys.add(key);
    verifiedCitations.push(hit);
  }

  const hasEffectiveLaw = verifiedCitations.some((c) => c.kind === 'law');
  const evidenceLevel: LegalEvidenceLevel =
    raw.assertsStatutoryRule && !hasEffectiveLaw
      ? 'PRACTICE_SUGGESTION'
      : 'STATUTORY_VERIFIED';

  return {
    ...raw,
    explanation: cleanExplanation,
    citationKeys: verifiedCitations.map((c) => c.key),
    verifiedCitations,
    evidenceLevel,
  };
}
