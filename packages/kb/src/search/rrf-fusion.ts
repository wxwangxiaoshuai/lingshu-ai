import type { KbSearchHitDto, StoreId } from '@lingshu/shared';
import { KB_CONSTANTS } from '@lingshu/shared';
import type { KbRawSearchCandidate } from '@lingshu/db';

export interface FusedCandidate extends KbRawSearchCandidate {
  vectorScore?: number;
  ftsScore?: number;
  rrfScore: number;
  storeBoosted: boolean;
  rerankScore?: number;
  sortScore?: number;
  finalScore: number;
}

/**
 * 三层知识源 + 二级细分赛道全正向阶梯加权系数（BR-05 / D4）：
 * - 门店专属(1.30) > 企业自有(1.18) > 官方精准 subIndustry(1.06) > 官方通用/all(1.02) > 官方其他赛道(1.00)；
 * - 全部系数 >= 1.0，确保冷启动纯官方库有效命中绝不被压破 scoreThreshold。
 */
export function computeSourceTierMultiplier(
  candidate: Pick<KbRawSearchCandidate, 'scope' | 'storeId' | 'documentMetadata'>,
  ctx: { readonly currentStoreId?: StoreId; readonly tenantSubIndustry?: string | null },
): { readonly multiplier: number; readonly storeBoosted: boolean } {
  if (candidate.scope === 'STORE_SCOPED' && ctx.currentStoreId && candidate.storeId === ctx.currentStoreId) {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_STORE, storeBoosted: true };
  }
  if (candidate.scope === 'TENANT_GLOBAL') {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_TENANT_GLOBAL, storeBoosted: false };
  }
  const docSub =
    typeof candidate.documentMetadata?.subIndustry === 'string'
      ? candidate.documentMetadata.subIndustry
      : undefined;
  if (ctx.tenantSubIndustry && docSub === ctx.tenantSubIndustry) {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_SUB_MATCH, storeBoosted: false };
  }
  if (!docSub || docSub === 'all') {
    return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_GENERAL, storeBoosted: false };
  }
  return { multiplier: KB_CONSTANTS.TIER_BOOST_OFFICIAL_OTHER_SUB, storeBoosted: false };
}

/**
 * RRF 融合 + 三层知识源与细分赛道正向加权（默认 k=60）
 */
export function fuseAndWeightCandidates(params: {
  readonly vectorRanked: readonly KbRawSearchCandidate[];
  readonly ftsRanked: readonly KbRawSearchCandidate[];
  readonly currentStoreId?: StoreId;
  readonly tenantSubIndustry?: string | null;
  readonly storeBoostFactor?: number;
  readonly rrfK?: number;
}): FusedCandidate[] {
  const k = params.rrfK ?? KB_CONSTANTS.DEFAULT_RRF_K;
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
    const { multiplier, storeBoosted } = computeSourceTierMultiplier(cand, {
      currentStoreId: params.currentStoreId,
      tenantSubIndustry: params.tenantSubIndustry,
    });
    const effectiveMultiplier =
      storeBoosted && params.storeBoostFactor !== undefined ? params.storeBoostFactor : multiplier;
    cand.rrfScore *= effectiveMultiplier;
    cand.finalScore = cand.rrfScore;
    cand.storeBoosted = storeBoosted;
  }

  return [...map.values()].sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * Rerank 精排双阶段排序纯函数（BR-05 / D4）：
 * - 使用未 clamp 的 sortScore = relevanceScore * multiplier 过滤与降序排列，避免高分 clamp 打平；
 * - 展示 finalScore 仍保持 [0, 1] 区间，兼容既有 DTO 与高置信 QA 判定。
 */
export function rankRerankedCandidates(params: {
  readonly candidates: readonly FusedCandidate[];
  readonly rerankScoreMap: ReadonlyMap<number, number>;
  readonly currentStoreId?: StoreId;
  readonly tenantSubIndustry?: string | null;
  readonly scoreThreshold: number;
}): FusedCandidate[] {
  return params.candidates
    .map((c, idx) => {
      const rScore = params.rerankScoreMap.get(idx) ?? 0;
      const { multiplier, storeBoosted } = computeSourceTierMultiplier(c, {
        currentStoreId: params.currentStoreId,
        tenantSubIndustry: params.tenantSubIndustry,
      });
      const sortScore = rScore * multiplier;
      return {
        ...c,
        storeBoosted,
        rerankScore: rScore,
        sortScore,
        finalScore: Math.min(1, sortScore),
      };
    })
    .filter((c) => (c.sortScore ?? 0) >= params.scoreThreshold)
    .sort((a, b) => (b.sortScore ?? 0) - (a.sortScore ?? 0));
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
