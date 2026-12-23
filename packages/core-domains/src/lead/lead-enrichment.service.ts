import {
  IdFactory,
  type LeadIntentLevel,
  type LeadStatus,
  type TenantContext,
} from '@lingshu/shared';
import { leadRepository, withTenantTransaction, type LingShuDb } from '@lingshu/db';
import type {
  EnrichLeadFromAgentInput,
  EnrichLeadFromAgentResult,
  LeadEnrichmentPort,
} from './ports.js';

const TERMINAL_LEAD_STATUSES = new Set<LeadStatus>(['WON', 'LOST', 'INVALID']);
/** 首期策略（P2-3）：意向单调只升不降（A>B>C），避免 AI 误将人工或默认 B 级意向降级 */
const INTENT_RANK: Readonly<Record<LeadIntentLevel, number>> = { A: 3, B: 2, C: 1 };

/**
 * 944 线索无感意向回写服务（零引入 drizzle-orm，严格复用 @lingshu/db leadRepository）
 */
export function createLeadEnrichmentService(db: LingShuDb): LeadEnrichmentPort {
  return {
    async enrichLeadFromAgent(
      ctx: TenantContext,
      input: EnrichLeadFromAgentInput,
    ): Promise<EnrichLeadFromAgentResult> {
      return withTenantTransaction(db, ctx.tenantId, async (tx) => {
        const lead = await leadRepository.findByIdForUpdate(tx, ctx.tenantId, input.leadId);
        if (!lead) return { updated: false, skippedReason: 'NOT_FOUND' };
        if (TERMINAL_LEAD_STATUSES.has(lead.status)) {
          return {
            updated: false,
            skippedReason: 'TERMINAL_STATUS',
            effectiveIntentLevel: lead.intentLevel,
          };
        }

        let nextIntentLevel = lead.intentLevel;
        if (input.intentLevel && INTENT_RANK[input.intentLevel] > INTENT_RANK[lead.intentLevel]) {
          nextIntentLevel = input.intentLevel;
        }

        const nextIntentTag = input.intentTag?.trim() || lead.lastTouchIntentTag;
        const nextFollowUpAt = input.nextFollowUpAt ?? lead.nextFollowUpAt;
        const changed =
          nextIntentLevel !== lead.intentLevel ||
          nextIntentTag !== lead.lastTouchIntentTag ||
          nextFollowUpAt?.getTime() !== lead.nextFollowUpAt?.getTime();

        if (!changed) {
          return {
            updated: false,
            skippedReason: 'NO_EFFECTIVE_CHANGE',
            effectiveIntentLevel: lead.intentLevel,
          };
        }

        await leadRepository.updateById(tx, ctx.tenantId, input.leadId, {
          intentLevel: nextIntentLevel,
          lastTouchIntentTag: nextIntentTag,
          nextFollowUpAt,
        });

        await leadRepository.createActivity(tx, ctx.tenantId, {
          id: IdFactory.leadActivity(),
          leadId: input.leadId,
          activityType: 'NOTE',
          actorType: 'AGENT',
          actorId: 'agent:wecom_host',
          actorName: '私域 AI 接待助手',
          summary: input.summaryNote ?? `AI 私域接待更新线索意向为 ${nextIntentLevel}`,
          payloadJson: {
            source: 'wecom_kf',
            intentLevel: nextIntentLevel,
            intentTag: nextIntentTag,
          },
        });

        return { updated: true, effectiveIntentLevel: nextIntentLevel };
      });
    },
  };
}
