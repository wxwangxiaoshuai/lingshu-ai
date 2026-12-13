import { z } from 'zod';
import {
  SYSTEM_ROUTING_PROFILE_KEYS,
  type ComplianceDecision,
  type ComplianceHit,
  type TenantContext,
} from '@lingshu/shared';
import type { ModelRuntimeClient } from '../types.js';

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
 * 980 × 979 共享合规文案改写适配器（强制 guardMode='bypass_for_compliance' 阻断递归）
 * 下沉至 @lingshu/model-runtime 供 apps/api 与 apps/agent-worker 共同复用（R2-P1-3）
 */
export function createModelRuntimeComplianceRewriteAdapter(runtime: ModelRuntimeClient) {
  return {
    async rewrite(input: {
      readonly ctx: TenantContext;
      readonly fieldPath: string;
      readonly text: string;
      readonly hits: readonly ComplianceHit[];
      readonly mode: 'auto' | 'full_polish';
    }): Promise<{
      readonly rewrittenText: string;
      readonly confidenceBps: number;
      readonly wordPairs: ReadonlyArray<{
        readonly originalWord: string;
        readonly normalizedWord: string;
        readonly replacement: string;
      }>;
    }> {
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
 * 980 × 979 共享合规深度语义复核适配器（强制 guardMode='bypass_for_compliance' 阻断递归）
 * 下沉至 @lingshu/model-runtime 供 apps/api 与 apps/agent-worker 共同复用（R2-P1-3）
 */
export function createModelRuntimeSemanticReviewAdapter(runtime: ModelRuntimeClient) {
  return {
    async review(input: {
      readonly ctx: TenantContext;
      readonly text: string;
      readonly dfaHits: readonly ComplianceHit[];
    }): Promise<{
      readonly decision: ComplianceDecision;
      readonly confidenceBps: number;
      readonly reason: string;
    }> {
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
