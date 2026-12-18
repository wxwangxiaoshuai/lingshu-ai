import type {
  LeadAttributionMode,
  LeadAttributionRuleId,
  LeadAttributionRuleType,
  LeadIntentLevel,
  StoreId,
} from '@lingshu/shared';

export interface AttributionRuleCandidate {
  readonly id: LeadAttributionRuleId;
  readonly ruleType: LeadAttributionRuleType;
  readonly matchValue: string;
  readonly targetChannel: string;
  readonly storeId: StoreId | null;
  readonly sourceObjectType: string | null;
  readonly sourceObjectId: string | null;
  readonly sourceObjectName: string | null;
  readonly sourceEngine: string | null;
  readonly defaultIntentTag: string | null;
  readonly defaultIntentLevel: LeadIntentLevel | null;
  readonly defaultPromisedOffer: string | null;
  readonly defaultAgentCode: string | null;
}

export interface AttributionSignals {
  readonly pageParam?: string | null;
  readonly qrcodeValue?: string | null;
  readonly secretCode?: string | null;
  readonly explicitChannel?: string | null;
}

export interface ResolvedAttribution {
  readonly sourceChannel: string;
  readonly attributionMode: LeadAttributionMode;
  readonly matchedRule: AttributionRuleCandidate | null;
  readonly rawCodeOrParam: string | null;
}

const RULE_PRIORITY: ReadonlyArray<{
  readonly type: LeadAttributionRuleType;
  readonly mode: LeadAttributionMode;
  readonly pick: (s: AttributionSignals) => string | null | undefined;
}> = [
  { type: 'PAGE_PARAM', mode: 'STRONG', pick: (s) => s.pageParam },
  { type: 'QRCODE', mode: 'SOFT', pick: (s) => s.qrcodeValue },
  { type: 'SECRET_CODE', mode: 'SOFT', pick: (s) => s.secretCode },
];

/**
 * 强/软归因确定性裁决纯函数（BR-03）
 * 优先级：PAGE_PARAM（强归因）> QRCODE（独立活码）> SECRET_CODE（精准暗号）> 上游显式渠道 > DIRECT_MANUAL
 */
export function resolveLeadAttribution(
  signals: AttributionSignals,
  enabledRules: readonly AttributionRuleCandidate[],
): ResolvedAttribution {
  const index = new Map<string, AttributionRuleCandidate>();
  for (const r of enabledRules) {
    index.set(`${r.ruleType}::${r.matchValue.trim().toLowerCase()}`, r);
  }

  for (const step of RULE_PRIORITY) {
    const raw = step.pick(signals)?.trim();
    if (!raw) continue;
    const matched = index.get(`${step.type}::${raw.toLowerCase()}`);
    if (matched) {
      return {
        sourceChannel: matched.targetChannel,
        attributionMode: step.mode,
        matchedRule: matched,
        rawCodeOrParam: raw,
      };
    }
  }

  const explicit = signals.explicitChannel?.trim();
  return {
    sourceChannel: explicit || 'DIRECT_MANUAL',
    attributionMode: 'DIRECT',
    matchedRule: null,
    rawCodeOrParam:
      signals.pageParam?.trim() || signals.qrcodeValue?.trim() || signals.secretCode?.trim() || null,
  };
}
