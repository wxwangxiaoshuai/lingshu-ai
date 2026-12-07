import { z } from 'zod';
import {
  IdFactory,
  PLATFORM_TENANT_ID,
  SYSTEM_ROUTING_PROFILE_KEYS,
  type TenantContext,
  type UserId,
} from '@lingshu/shared';
import type {
  ComplianceRewritePort,
  ComplianceSemanticReviewPort,
  RewriteCandidateScorerPort,
} from '@lingshu/compliance';
import type { ModelRuntimeClient } from '@lingshu/model-runtime';

const SYSTEM_COMPLIANCE_ACTOR_ID = 'usr_system_compliance' as UserId;

const RewriteOutputSchema = z.object({
  rewrittenText: z.string().min(1),
  confidenceBps: z.number().int().min(0).max(10_000).default(8500),
  wordPairs: z
    .array(
      z.object({
        originalWord: z.string().min(1),
        normalizedWord: z.string().min(1),
        replacement: z.string().min(1),
      }),
    )
    .default([]),
});

const SemanticReviewOutputSchema = z.object({
  decision: z.enum(['PASS', 'WARN', 'BLOCK']),
  confidenceBps: z.number().int().min(0).max(10_000).default(8000),
  reason: z.string().default('语义合规复核完成'),
});

/**
 * 980 × 979 真实适配器 1：合规文案改写 Port（强制 guardMode='bypass_for_compliance' 阻断递归）
 */
export function createModelRuntimeComplianceRewriteAdapter(
  runtime: ModelRuntimeClient,
): ComplianceRewritePort {
  return {
    async rewrite(input) {
      const hitSummary = input.hits
        .map((h) => `- 违规词「${h.word}」（${h.category}，建议：${h.suggestedReplacement ?? '更客观合规的表达'}）`)
        .join('\n');

      const res = await runtime.chat.invoke(input.ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_REWRITE },
        idempotencyKey: `comp_rewrite:${input.ctx.traceId}:${input.fieldPath}`,
        guardMode: 'bypass_for_compliance',
        temperature: 0.3,
        outputSchema: RewriteOutputSchema,
        messages: [
          {
            role: 'system',
            content:
              '你是中国广告法与平台社区规范合规改写专家。请保留原意和营销吸引力，仅替换违规绝对化或引流用语，并严格输出 JSON：{"rewrittenText":"改写后完整文本","confidenceBps":8500,"wordPairs":[{"originalWord":"原词","normalizedWord":"原词","replacement":"替换词"}]}。',
          },
          {
            role: 'user',
            content: `改写模式：${input.mode}\n原始文本：\n${input.text}\n\n命中的违规项：\n${hitSummary || '无显式命中，请做合规润色'}`,
          },
        ],
      });

      return {
        rewrittenText: res.object?.rewrittenText ?? res.text,
        confidenceBps: res.object?.confidenceBps ?? 8000,
        wordPairs: res.object?.wordPairs ?? [],
      };
    },
  };
}

/**
 * 980 × 979 真实适配器 2：合规深度语义复核 Port（强制 guardMode='bypass_for_compliance' 阻断递归）
 */
export function createModelRuntimeSemanticReviewAdapter(
  runtime: ModelRuntimeClient,
): ComplianceSemanticReviewPort {
  return {
    async review(input) {
      const hitList = input.dfaHits.map((h) => `${h.word}(${h.severity})`).join('、');
      const res = await runtime.chat.invoke(input.ctx, {
        target: { mode: 'profile', profileKey: SYSTEM_ROUTING_PROFILE_KEYS.COMPLIANCE_SEMANTIC_REVIEW },
        idempotencyKey: `comp_semrev:${input.ctx.traceId}`,
        guardMode: 'bypass_for_compliance',
        temperature: 0,
        outputSchema: SemanticReviewOutputSchema,
        messages: [
          {
            role: 'system',
            content:
              '你是广告法与商业合规语义审查员。请评估文案是否存在隐晦功效承诺、虚假宣传或站外引流风险，输出严格 JSON：{"decision":"PASS|WARN|BLOCK","confidenceBps":0到10000,"reason":"简短中文依据"}。',
          },
          {
            role: 'user',
            content: `待复核文本：\n${input.text}\n\n静态词库初筛命中：${hitList || '无'}`,
          },
        ],
      });

      return {
        decision: res.object?.decision ?? 'WARN',
        confidenceBps: res.object?.confidenceBps ?? 7500,
        reason: res.object?.reason ?? '语义复核完成',
      };
    },
  };
}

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
