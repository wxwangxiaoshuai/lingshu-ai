import {
  getLeadSourceChannelLabel,
  LEAD_INTENT_LEVEL_LABELS,
  LEAD_STATUS_LABELS,
  LeadIcebreakerAdvisorySchema,
  type LeadIcebreakerAdvisory,
  type LeadId,
  type LeadIntentLevel,
  type LeadStatus,
} from '@lingshu/shared';

export interface BuildLeadHandoffPacketInput {
  readonly leadId: LeadId;
  readonly customerName: string;
  readonly phoneMasked: string | null;
  readonly contactNote: string | null;
  readonly storeName: string;
  readonly status: LeadStatus;
  readonly intentLevel: LeadIntentLevel;
  readonly firstTouchChannel: string;
  readonly lastTouchChannel: string;
  readonly firstTouchObjectName: string | null;
  readonly lastTouchIntentTag: string | null;
  readonly promisedOffer: string | null;
  readonly touchpointCount: number;
  readonly recentActivitySummary?: string | null;
  readonly hasOutboundConnector: boolean;
}

export interface LeadHandoffPacketDraft {
  readonly goal: string;
  readonly factsSummary: string;
  readonly expectedDeliverable: string;
  readonly constraints: readonly string[];
  readonly refs: Record<string, unknown>;
}

/**
 * 组装脱敏《线索交接单》（严禁传入手机号明文，仅带脱敏号与可读业务摘要）
 * 严格区分 Phase 1（无外发连接器：强制输出结构化《首响破冰建议》，严禁幻觉声称已发微信）
 * 与 Phase 2（已接入外发连接器：按 HITL 策略执行）
 */
export function buildLeadHandoffPacket(input: BuildLeadHandoffPacketInput): LeadHandoffPacketDraft {
  const firstChannelLabel = getLeadSourceChannelLabel(input.firstTouchChannel);
  const lastChannelLabel = getLeadSourceChannelLabel(input.lastTouchChannel);
  const statusLabel = LEAD_STATUS_LABELS[input.status];
  const intentLabel = LEAD_INTENT_LEVEL_LABELS[input.intentLevel];

  const factLines = [
    `客户称呼：${input.customerName}`,
    input.phoneMasked ? `脱敏联系方式：${input.phoneMasked}` : null,
    input.contactNote ? `补充联系说明：${input.contactNote}` : null,
    `归属门店：${input.storeName}`,
    `当前状态与意向：${statusLabel} · ${intentLabel}`,
    `首触来源：${firstChannelLabel}${input.firstTouchObjectName ? `（${input.firstTouchObjectName}）` : ''}`,
    input.lastTouchChannel !== input.firstTouchChannel ? `最近触达来源：${lastChannelLabel}` : null,
    `累计触达次数：${input.touchpointCount} 次`,
    input.lastTouchIntentTag ? `核心意图标签：${input.lastTouchIntentTag}` : null,
    input.promisedOffer ? `页面/活动承诺福利（严禁遗忘）：${input.promisedOffer}` : null,
    input.recentActivitySummary ? `历史跟进摘要：${input.recentActivitySummary}` : null,
  ].filter(Boolean);

  const constraints = input.hasOutboundConnector
    ? [
        '严禁捏造未承诺的折扣或医疗/违规夸大承诺',
        '对外发送消息前遵守租户既定 HITL 审批策略',
      ]
    : [
        '当前租户尚未接入企微/外发消息连接器，严禁声称已向客户发送微信、短信或电话',
        '必须输出结构化 JSON《首响破冰建议》（包含 mode="ICEBREAKER_ADVISORY"、openingScript、sellingPoints[2..3条]、suggestedFollowUpMinutes）',
        '破冰话术需自然承接客户来源与承诺福利，便于门店一线人员直接一键复制发送',
      ];

  return {
    goal: `承接新线索「${input.customerName}」（${intentLabel}，来自${firstChannelLabel}）并完成黄金首响破冰准备`,
    factsSummary: factLines.join('\n').slice(0, 1480),
    expectedDeliverable: input.hasOutboundConnector
      ? '完成客户首次有效触达并沉淀跟进摘要'
      : '输出可直接复制的《首响破冰建议》（JSON：openingScript + sellingPoints + suggestedFollowUpMinutes）',
    constraints,
    refs: {
      leadIds: [input.leadId],
      extraRefIds: {
        leadId: input.leadId,
        executionPhase: input.hasOutboundConnector ? 'OUTBOUND_CONNECTED' : 'ICEBREAKER_ADVISORY',
      },
    },
  };
}

/**
 * 从目标数字员工最终输出中解析结构化《首响破冰建议》；
 * 若模型输出了自然语言 Markdown 文本，安全降级封装为 ICEBREAKER_ADVISORY，严禁抛错中断结算。
 */
export function parseIcebreakerAdvisory(finalText: string): LeadIcebreakerAdvisory {
  const trimmed = finalText.trim();
  const jsonMatch =
    /```json\s*([\s\S]*?)```/i.exec(trimmed) ??
    /(\{[\s\S]*"openingScript"[\s\S]*\})/.exec(trimmed);

  if (jsonMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      const normalized = {
        mode: 'ICEBREAKER_ADVISORY' as const,
        openingScript: typeof parsed.openingScript === 'string' ? parsed.openingScript : trimmed.slice(0, 1000),
        sellingPoints: Array.isArray(parsed.sellingPoints)
          ? parsed.sellingPoints.filter((s: unknown): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 5)
          : [],
        suggestedFollowUpMinutes:
          typeof parsed.suggestedFollowUpMinutes === 'number' && Number.isFinite(parsed.suggestedFollowUpMinutes)
            ? Math.min(10_080, Math.max(5, Math.round(parsed.suggestedFollowUpMinutes)))
            : undefined,
        cautionNote: typeof parsed.cautionNote === 'string' ? parsed.cautionNote.slice(0, 300) : undefined,
      };
      const checked = LeadIcebreakerAdvisorySchema.safeParse(normalized);
      if (checked.success) return checked.data;
    } catch {
      // 降级为纯文本包装
    }
  }

  return {
    mode: 'ICEBREAKER_ADVISORY',
    openingScript: (trimmed || '您好，看到您刚才咨询了我们的服务，方便沟通一下您的具体需求吗？').slice(0, 1200),
    sellingPoints: ['承接客户原始咨询诉求，避免重复盘问', '确认门店位置与预约时间，顺势引导到店体验'],
    suggestedFollowUpMinutes: 30,
  };
}
