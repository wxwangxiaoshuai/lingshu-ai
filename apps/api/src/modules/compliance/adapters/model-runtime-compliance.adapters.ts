import {
  IdFactory,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import type { RewriteCandidateScorerPort } from '@lingshu/compliance';
import {
  createModelRuntimeComplianceRewriteAdapter,
  createModelRuntimeSemanticReviewAdapter,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';

export { createModelRuntimeComplianceRewriteAdapter, createModelRuntimeSemanticReviewAdapter };

const SYSTEM_COMPLIANCE_ACTOR_ID = 'usr_system_compliance' as UserId;

/**
 * 980 × 979 真实适配器 3：合规词库进化候选裁决 Port
 * 使用 PLATFORM_TENANT_ID（COST_ONLY）调用 Jev choice + noul + score，并透传 calibrated 标记给 980 裁决护栏
 */
export function createModelRuntimeCandidateScorerAdapter(
  runtime: ModelRuntimeClient,
): RewriteCandidateScorerPort {
  return {
    async compare(input) {
      const platformCtx: TenantContext = {
        traceId: IdFactory.trace(),
        tenantId: PLATFORM_TENANT_ID,
        userId: SYSTEM_COMPLIANCE_ACTOR_ID,
        role: 'platform_admin',
      };
      const target = {
        mode: 'profile' as const,
        profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_CANDIDATE_SCORER,
      };
      const baseIdem = `comp_scorer:${platformCtx.traceId}:${input.word}`;

      const [choiceRes, noulRes, scoreRes] = await Promise.all([
        runtime.jev.choice<'incumbent' | 'candidate' | 'tie'>(platformCtx, {
          target,
          idempotencyKey: `${baseIdem}:choice`,
          guardMode: 'bypass_for_compliance',
          prompt: `违规词「${input.word}」有两个替换词：\n- 现役替换词：${input.incumbentReplacement}（采纳 ${input.incumbentStats.accepted} / 拒绝 ${input.incumbentStats.rejected}）\n- 新候选替换词：${input.candidateReplacement}（采纳 ${input.candidateStats.accepted} / 拒绝 ${input.candidateStats.rejected}）\n请判断哪一个更自然、合规且转化友好？`,
          options: [
            { key: 'incumbent', label: '现役替换词更优' },
            { key: 'candidate', label: '新候选替换词更优' },
            { key: 'tie', label: '两者难分伯仲' },
          ],
        }),
        runtime.jev.noul(platformCtx, {
          target,
          idempotencyKey: `${baseIdem}:noul`,
          guardMode: 'bypass_for_compliance',
          prompt: `替换词「${input.candidateReplacement}」（用于替代违规词「${input.word}」）是否不绑定特定店名/品牌名、具备跨门店通用性？`,
        }),
        runtime.jev.score(platformCtx, {
          target,
          idempotencyKey: `${baseIdem}:score`,
          guardMode: 'bypass_for_compliance',
          prompt: `请为新候选替换词「${input.candidateReplacement}」替代「${input.word}」的综合合规质量打分（相比现役词「${input.incumbentReplacement}」）。`,
        }),
      ]);

      const calibrated = choiceRes.calibrated && noulRes.calibrated && scoreRes.calibrated;
      const scoreDeltaBps =
        choiceRes.winnerKey === 'candidate'
          ? Math.max(0, scoreRes.scoreBps - 5_000)
          : choiceRes.winnerKey === 'incumbent'
            ? -Math.max(0, 5_000 - scoreRes.scoreBps)
            : 0;

      return {
        winner: choiceRes.winnerKey,
        confidenceBps: Math.min(choiceRes.confidenceBps, noulRes.confidenceBps),
        isGenericEnough: noulRes.passed,
        scoreDeltaBps,
        reason: choiceRes.reason,
        calibrated,
      };
    },
  };
}
