import { applyStaticReplacementsReverse } from '../domain/dfa-engine.js';
import { isCandidateGenericEnough } from '../domain/evolution.js';
import type {
  ComplianceRewritePort,
  ComplianceSemanticReviewPort,
  RewriteCandidateScorerPort,
} from '../ports/index.js';

/**
 * 980 内置默认适配器（零外部付费 SDK 依赖；W2-3 可按 Port 无缝替换）
 */

/** 默认确定性规则改写适配器：优先用建议替换词，缺失时以中性占位替换 */
export function createDefaultRuleRewriteAdapter(): ComplianceRewritePort {
  return {
    async rewrite(input) {
      const { text, applied } = applyStaticReplacementsReverse(
        input.text,
        input.hits,
        (hit) => hit.suggestedReplacement ?? '合规表达',
      );
      return {
        rewrittenText: text,
        confidenceBps: 8000,
        wordPairs: applied.map((item) => ({
          originalWord: item.hit.word,
          normalizedWord: item.hit.normalizedWord,
          replacement: item.replacement,
        })),
      };
    },
  };
}

/** 默认 Noop 语义复核适配器（直接放行 DFA 结果） */
export function createNoopSemanticReviewAdapter(): ComplianceSemanticReviewPort {
  return {
    async review() {
      return { decision: 'PASS', confidenceBps: 10_000 };
    },
  };
}

/** 默认规则+Wilson 采纳率打分适配器（同时作为决策模型超时/异常时的降级实现） */
export function createDefaultWilsonCandidateScorer(): RewriteCandidateScorerPort {
  return {
    async compare(input) {
      const delta = input.candidateStats.wilsonScoreBps - input.incumbentStats.wilsonScoreBps;
      const generic = isCandidateGenericEnough(input.candidateReplacement);
      if (delta > 0 && generic) {
        return {
          winner: 'candidate',
          confidenceBps: Math.min(9500, 6000 + Math.round(delta / 2)),
          isGenericEnough: true,
          scoreDeltaBps: delta,
          reason: `基于 Wilson 采纳率领先 ${delta} bps 且通过通用性规则校验`,
        };
      }
      if (delta < 0) {
        return {
          winner: 'incumbent',
          confidenceBps: 8000,
          isGenericEnough: generic,
          scoreDeltaBps: delta,
          reason: '现役替换词 Wilson 采纳率更高',
        };
      }
      return {
        winner: 'tie',
        confidenceBps: 5000,
        isGenericEnough: generic,
        scoreDeltaBps: delta,
        reason: generic ? '采纳率持平，保持现役词防抖' : '候选词包含门店专有语境，保持现役词',
      };
    },
  };
}
