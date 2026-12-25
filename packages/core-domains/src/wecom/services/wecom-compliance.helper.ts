import type { ComplianceAnnotationItem, ComplianceHit, TenantContext } from '@lingshu/shared';

export type WecomComplianceHitItem = Pick<
  ComplianceHit,
  'start' | 'end' | 'matchedText' | 'severity' | 'legalBasis' | 'suggestedReplacement'
>;

export function toComplianceAnnotations(
  hits: readonly WecomComplianceHitItem[],
): ComplianceAnnotationItem[] {
  return hits.map((h) => ({
    start: h.start,
    end: h.end,
    matchedText: h.matchedText,
    severity: h.severity,
    reason: h.legalBasis || undefined,
    suggestedReplacement: h.suggestedReplacement ?? undefined,
  }));
}

export interface WecomComplianceGuardPort {
  checkFields(
    ctx: TenantContext,
    input: {
      readonly text: string;
      readonly channel: 'WECHAT_PRIVATE';
      readonly scene: 'private_assist';
      readonly aiDisclosureIncluded: boolean;
    },
  ): Promise<{
    readonly decision: 'PASS' | 'WARN' | 'BLOCK';
    readonly warnCount: number;
    readonly blockCount: number;
    readonly fields: ReadonlyArray<{
      readonly decision: 'PASS' | 'WARN' | 'BLOCK';
      readonly hits?: readonly WecomComplianceHitItem[];
    }>;
    readonly aiDisclosureCheck?: { readonly decision: 'PASS' | 'WARN' | 'BLOCK' } | null;
  }>;

  rewriteFields(
    ctx: TenantContext,
    input: {
      readonly text: string;
      readonly mode: 'auto';
      readonly channel: 'WECHAT_PRIVATE';
    },
  ): Promise<{
    readonly decision: 'PASS' | 'WARN' | 'BLOCK';
    readonly rewrittenText?: string | null;
  }>;
}

/**
 * 企微客服外发 980 合规检查与改写分流（P0-3 / INV-05）：
 * - 不传 scheduledAt 天然支持 7×24 夜间回复；
 * - 首轮附 AI 披露或后续已披露轮次均传 aiDisclosureIncluded: true；
 * - 仅纯披露 WARN（warnCount===1 && blockCount===0 && 无内容字段 WARN && aiDisclosureCheck===WARN）直接放行；
 * - 内容/语义 WARN 走 auto 改写后严格判定 rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)。
 */
export async function checkAndRewriteWecomReply(
  guard: WecomComplianceGuardPort,
  ctx: TenantContext,
  input: {
    readonly draftText: string;
    readonly isFirstTurn: boolean;
    readonly aiDisclosureAlreadySent: boolean;
  },
): Promise<{ readonly action: 'SEND'; readonly finalText: string } | { readonly action: 'HANDOFF'; readonly reason: string }> {
  const candidate = input.isFirstTurn
    ? `${input.draftText}\n\n（本回复由门店 AI 助手实时解答，如需专属顾问服务可随时告知）`
    : input.draftText;

  const checkRes = await guard.checkFields(ctx, {
    text: candidate,
    channel: 'WECHAT_PRIVATE',
    scene: 'private_assist',
    aiDisclosureIncluded: input.isFirstTurn || input.aiDisclosureAlreadySent,
  });

  if (checkRes.decision === 'PASS') return { action: 'SEND', finalText: candidate };
  if (checkRes.decision === 'BLOCK') {
    return { action: 'HANDOFF', reason: 'AI 回复命中合规高危拦截，已转人工' };
  }

  const hasContentRuleWarn = checkRes.fields.some((f) => f.decision === 'WARN' || f.decision === 'BLOCK');
  const isPureDisclosureWarn =
    checkRes.decision === 'WARN' &&
    !hasContentRuleWarn &&
    checkRes.aiDisclosureCheck?.decision === 'WARN' &&
    checkRes.warnCount === 1 &&
    checkRes.blockCount === 0;
  if (isPureDisclosureWarn) {
    return { action: 'SEND', finalText: candidate };
  }

  const rewritten = await guard.rewriteFields(ctx, {
    text: candidate,
    mode: 'auto',
    channel: 'WECHAT_PRIVATE',
  });
  if (rewritten.decision === 'PASS' && Boolean(rewritten.rewrittenText)) {
    return { action: 'SEND', finalText: rewritten.rewrittenText! };
  }
  return { action: 'HANDOFF', reason: 'AI 回复合规改写后仍未通过严格复检，已转人工' };
}
