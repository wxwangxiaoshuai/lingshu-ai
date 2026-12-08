import type { KbSearchHitDto, StoreId } from '@lingshu/shared';
import { KB_CONSTANTS } from '@lingshu/shared';
import type { KbRawSearchCandidate } from '@lingshu/db';

export interface FusedCandidate extends KbRawSearchCandidate {
  vectorScore?: number;
  ftsScore?: number;
  rrfScore: number;
  storeBoosted: boolean;
  rerankScore?: number;
  finalScore: number;
}

/**
 * RRF 融合 + 门店专属库轻量加权（默认 k=60, storeBoost=1.15）
 */
export function fuseAndWeightCandidates(params: {
  readonly vectorRanked: readonly KbRawSearchCandidate[];
  readonly ftsRanked: readonly KbRawSearchCandidate[];
  readonly currentStoreId?: StoreId;
  readonly storeBoostFactor?: number;
  readonly rrfK?: number;
}): FusedCandidate[] {
  const k = params.rrfK ?? KB_CONSTANTS.DEFAULT_RRF_K;
  const boost = params.storeBoostFactor ?? KB_CONSTANTS.DEFAULT_STORE_BOOST;
  const map = new Map<string, FusedCandidate>();

  params.vectorRanked.forEach((item, idx) => {
    const rrf = 1 / (k + idx + 1);
    map.set(item.childChunkId, {
      ...item,
      vectorScore: item.rawScore,
      rrfScore: rrf,
      storeBoosted: false,
      finalScore: rrf,
    });
  });

  params.ftsRanked.forEach((item, idx) => {
    const rrf = 1 / (k + idx + 1);
    const existing = map.get(item.childChunkId);
    if (existing) {
      existing.ftsScore = item.rawScore;
      existing.rrfScore += rrf;
      existing.finalScore = existing.rrfScore;
    } else {
      map.set(item.childChunkId, {
        ...item,
        ftsScore: item.rawScore,
        rrfScore: rrf,
        storeBoosted: false,
        finalScore: rrf,
      });
    }
  });

  for (const cand of map.values()) {
    if (cand.scope === 'STORE_SCOPED' && params.currentStoreId && cand.storeId === params.currentStoreId) {
      cand.rrfScore *= boost;
      cand.finalScore = cand.rrfScore;
      cand.storeBoosted = true;
    }
  }

  return [...map.values()].sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * 按 parentChunkId 去重归并 + 按 maxContextChars 预算截断 + 计算高置信 Q&A 信号
 */
export function dedupeByParentAndApplyBudget(params: {
  readonly hits: readonly KbSearchHitDto[];
  readonly topK: number;
  readonly maxContextChars?: number;
}): { readonly hits: KbSearchHitDto[]; readonly highConfidenceQaMatch: boolean } {
  const seenParents = new Set<string>();
  const selected: KbSearchHitDto[] = [];
  let totalChars = 0;

  for (const hit of params.hits) {
    if (seenParents.has(hit.parentChunkId)) continue;
    seenParents.add(hit.parentChunkId);

    if (params.maxContextChars !== undefined) {
      const remaining = params.maxContextChars - totalChars;
      if (selected.length === 0) {
        // 至少返回 Top-1（必要时截断至预算内）
        const content = hit.content.length > remaining ? hit.content.slice(0, Math.max(0, remaining)) : hit.content;
        selected.push({ ...hit, content });
        totalChars += content.length;
      } else {
        if (hit.content.length > remaining) break;
        selected.push(hit);
        totalChars += hit.content.length;
      }
    } else {
      selected.push(hit);
    }

    if (selected.length >= params.topK) break;
  }

  const top1 = selected[0];
  const highConfidenceQaMatch = Boolean(
    top1 && top1.chunkType === 'QA' && top1.score >= KB_CONSTANTS.HIGH_CONFIDENCE_QA_SCORE,
  );

  return { hits: selected, highConfidenceQaMatch };
}
