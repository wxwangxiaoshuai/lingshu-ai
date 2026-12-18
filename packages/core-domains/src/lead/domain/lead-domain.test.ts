import { describe, expect, it } from 'vitest';
import type { LeadAttributionRuleId, LeadId, StoreId, TenantId } from '@lingshu/shared';
import { resolveLeadAttribution, type AttributionRuleCandidate } from './lead-attribution.domain.js';
import { buildLeadHandoffPacket, parseIcebreakerAdvisory } from './lead-handoff-packet.domain.js';
import {
  decryptLeadPhone,
  encryptLeadPhone,
  hashLeadPhone,
  maskLeadPhone,
  normalizeLeadPhone,
  resolveLeadPiiKey,
} from './lead-identity.domain.js';
import {
  decideMergeBehavior,
  resolveScopedStoreIds,
  resolveTargetAgentCode,
  validateProgressMutation,
} from './lead-lifecycle.domain.js';

describe('lead domain pure logic (T3)', () => {
  it('enforces deterministic attribution priority: PAGE_PARAM > QRCODE > SECRET_CODE > explicit > DIRECT_MANUAL', () => {
    const rules: AttributionRuleCandidate[] = [
      {
        id: 'lar_page' as LeadAttributionRuleId,
        ruleType: 'PAGE_PARAM',
        matchValue: 'geo_spring_01',
        targetChannel: 'GEO_PAGE',
        storeId: null,
        sourceObjectType: 'GEO_PAGE',
        sourceObjectId: 'gp_1',
        sourceObjectName: '豆包春季种植牙页',
        sourceEngine: 'DOUBAO',
        defaultIntentTag: '种植牙咨询',
        defaultIntentLevel: 'A',
        defaultPromisedOffer: '免费全景拍片',
        defaultAgentCode: 'private_sales',
      },
      {
        id: 'lar_qr' as LeadAttributionRuleId,
        ruleType: 'QRCODE',
        matchValue: 'qr_001',
        targetChannel: 'WECOM_PRIVATE',
        storeId: null,
        sourceObjectType: null,
        sourceObjectId: null,
        sourceObjectName: null,
        sourceEngine: null,
        defaultIntentTag: null,
        defaultIntentLevel: null,
        defaultPromisedOffer: null,
        defaultAgentCode: null,
      },
      {
        id: 'lar_secret' as LeadAttributionRuleId,
        ruleType: 'SECRET_CODE',
        matchValue: '春季美牙',
        targetChannel: 'GEO_CONTENT',
        storeId: null,
        sourceObjectType: null,
        sourceObjectId: null,
        sourceObjectName: null,
        sourceEngine: null,
        defaultIntentTag: null,
        defaultIntentLevel: null,
        defaultPromisedOffer: null,
        defaultAgentCode: null,
      },
    ];

    const strong = resolveLeadAttribution(
      { pageParam: 'GEO_SPRING_01', qrcodeValue: 'qr_001', secretCode: '春季美牙' },
      rules,
    );
    expect(strong.attributionMode).toBe('STRONG');
    expect(strong.sourceChannel).toBe('GEO_PAGE');
    expect(strong.matchedRule?.id).toBe('lar_page');

    const qr = resolveLeadAttribution({ qrcodeValue: 'qr_001', secretCode: '春季美牙' }, rules);
    expect(qr.attributionMode).toBe('SOFT');
    expect(qr.sourceChannel).toBe('WECOM_PRIVATE');

    const secret = resolveLeadAttribution({ secretCode: '春季美牙' }, rules);
    expect(secret.attributionMode).toBe('SOFT');
    expect(secret.sourceChannel).toBe('GEO_CONTENT');

    const direct = resolveLeadAttribution({ explicitChannel: 'EXTERNAL_WEBHOOK' }, rules);
    expect(direct.attributionMode).toBe('DIRECT');
    expect(direct.sourceChannel).toBe('EXTERNAL_WEBHOOK');

    const fallback = resolveLeadAttribution({}, rules);
    expect(fallback.sourceChannel).toBe('DIRECT_MANUAL');
  });

  it('decides merge behavior by current status without duplicate handoffs on active leads', () => {
    expect(decideMergeBehavior('NEW', true)).toEqual({
      nextStatus: 'NEW',
      shouldTriggerHandoff: false,
      recordWonRepeatInquiry: false,
      clearCloseFields: false,
    });
    expect(decideMergeBehavior('LOST', true)).toEqual({
      nextStatus: 'NEW',
      shouldTriggerHandoff: true,
      recordWonRepeatInquiry: false,
      clearCloseFields: true,
    });
    expect(decideMergeBehavior('INVALID', false)).toEqual({
      nextStatus: 'NEW',
      shouldTriggerHandoff: false,
      recordWonRepeatInquiry: false,
      clearCloseFields: true,
    });
    expect(decideMergeBehavior('WON', true)).toEqual({
      nextStatus: 'WON',
      shouldTriggerHandoff: false,
      recordWonRepeatInquiry: true,
      clearCloseFields: false,
    });
  });

  it('strictly separates WON deal amounts, LOST reasons and INVALID reasons', () => {
    expect(() =>
      validateProgressMutation({ currentStatus: 'QUALIFIED', targetStatus: 'WON', dealAmountDeltaCents: 298000 }),
    ).not.toThrow();
    expect(() =>
      validateProgressMutation({ currentStatus: 'QUALIFIED', targetStatus: 'CONTACTING', dealAmountDeltaCents: 100 }),
    ).toThrow();
    expect(() =>
      validateProgressMutation({ currentStatus: 'NEW', targetStatus: 'LOST', invalidReason: 'COMPETITOR_OR_AD' }),
    ).toThrow();
    expect(() =>
      validateProgressMutation({ currentStatus: 'NEW', targetStatus: 'INVALID', lostReason: 'PRICE_BUDGET' }),
    ).toThrow();
  });

  it('enforces P0-3 handoff routing priority: explicit > rule > store > tenant', () => {
    expect(
      resolveTargetAgentCode({
        explicitTargetAgentCode: 'custom_vip_agent',
        ruleDefaultAgentCode: 'rule_agent',
        storeDefaultAgentCode: 'store_agent',
        tenantDefaultAgentCode: 'tenant_agent',
      }),
    ).toBe('custom_vip_agent');

    expect(
      resolveTargetAgentCode({
        explicitTargetAgentCode: null,
        ruleDefaultAgentCode: 'rule_agent',
        storeDefaultAgentCode: 'store_agent',
        tenantDefaultAgentCode: 'tenant_agent',
      }),
    ).toBe('rule_agent');

    expect(
      resolveTargetAgentCode({
        storeDefaultAgentCode: 'store_agent',
        tenantDefaultAgentCode: 'tenant_agent',
      }),
    ).toBe('store_agent');

    expect(resolveTargetAgentCode({ tenantDefaultAgentCode: 'tenant_agent' })).toBe('tenant_agent');
    expect(resolveTargetAgentCode({})).toBeNull();
  });

  it('normalizes, masks, encrypts, decrypts and tenant-salts phone numbers', () => {
    const key = resolveLeadPiiKey({ NODE_ENV: 'test', LEAD_PII_ENCRYPTION_KEY: 'unit-test-secret' });
    const phone = normalizeLeadPhone('+86 138-0013-8000');
    expect(phone).toBe('13800138000');
    expect(maskLeadPhone(phone!)).toBe('138****8000');

    const cipher = encryptLeadPhone(phone!, key);
    expect(cipher.startsWith('v1:')).toBe(true);
    expect(decryptLeadPhone(cipher, key)).toBe('13800138000');

    const h1 = hashLeadPhone('tn_a' as TenantId, phone!, key);
    const h2 = hashLeadPhone('tn_b' as TenantId, phone!, key);
    expect(h1).not.toBe(h2);
  });

  it('builds masked handoff packet without raw phone and parses structured/fallback icebreaker advisory', () => {
    const packet = buildLeadHandoffPacket({
      leadId: 'ld_demo01' as LeadId,
      customerName: '王女士',
      phoneMasked: '138****5678',
      contactNote: null,
      storeName: '朝阳旗舰店',
      status: 'NEW',
      intentLevel: 'A',
      firstTouchChannel: 'GEO_PAGE',
      lastTouchChannel: 'GEO_PAGE',
      firstTouchObjectName: '春季隐形矫正页',
      lastTouchIntentTag: '隐形矫正',
      promisedOffer: '免费口扫评估',
      touchpointCount: 1,
      hasOutboundConnector: false,
    });
    expect(packet.factsSummary).toContain('138****5678');
    expect(packet.factsSummary).toContain('免费口扫评估');
    expect(packet.constraints.some((c) => c.includes('严禁声称已向客户发送微信'))).toBe(true);

    const parsedJson = parseIcebreakerAdvisory(
      '```json\n{"mode":"ICEBREAKER_ADVISORY","openingScript":"王女士您好，已为您预留免费口扫名额","sellingPoints":["透明牙套","周末可约"],"suggestedFollowUpMinutes":20}\n```',
    );
    expect(parsedJson.openingScript).toContain('免费口扫名额');
    expect(parsedJson.sellingPoints).toHaveLength(2);
    expect(parsedJson.suggestedFollowUpMinutes).toBe(20);

    const parsedFallback = parseIcebreakerAdvisory('王女士您好，欢迎预约到店体验。');
    expect(parsedFallback.mode).toBe('ICEBREAKER_ADVISORY');
    expect(parsedFallback.openingScript).toContain('王女士您好');
  });

  it('restricts store scope for non-owner roles', () => {
    expect(resolveScopedStoreIds({ role: 'tenant_owner' })).toBeUndefined();
    expect(resolveScopedStoreIds({ role: 'tenant_owner' }, 'st_1' as StoreId)).toEqual(['st_1']);
    expect(resolveScopedStoreIds({ role: 'store_manager', storeId: 'st_1' as StoreId })).toEqual(['st_1']);
    expect(() =>
      resolveScopedStoreIds({ role: 'store_manager', storeId: 'st_1' as StoreId }, 'st_2' as StoreId),
    ).toThrow();
  });
});
