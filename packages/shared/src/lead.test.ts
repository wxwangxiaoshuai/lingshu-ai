import { describe, expect, it } from 'vitest';
import {
  A2UI_DIRECT_API_KEYS,
  BUILTIN_LEAD_SOURCE_CHANNELS,
  buildMerchantDeepLink,
  getLeadSourceChannelLabel,
  IdFactory,
  isAllowedMerchantPath,
  LeadHandoffCardPropsSchema,
  LeadIdSchema,
  LeadSourceChannelCodeSchema,
  MAINTENANCE_JOB_NAMES,
  registerLeadSourceChannelLabel,
  SYSTEM_CAPABILITY_PACK_CODES,
} from './index.js';

describe('lead shared contracts (T1)', () => {
  it('generates and validates branded lead IDs', () => {
    const id = IdFactory.lead();
    expect(id.startsWith('ld_')).toBe(true);
    expect(LeadIdSchema.parse(id)).toBe(id);
  });

  it('supports open source channel codes and runtime label registration', () => {
    expect(LeadSourceChannelCodeSchema.parse('GEO_PAGE')).toBe('GEO_PAGE');
    expect(LeadSourceChannelCodeSchema.parse('FUTURE_PARTNER_V2')).toBe('FUTURE_PARTNER_V2');
    expect(() => LeadSourceChannelCodeSchema.parse('invalid-lower')).toThrow();

    expect(getLeadSourceChannelLabel('GEO_PAGE')).toBe(BUILTIN_LEAD_SOURCE_CHANNELS.GEO_PAGE);
    registerLeadSourceChannelLabel('CUSTOM_PARTNER', '生态伙伴导入');
    expect(getLeadSourceChannelLabel('CUSTOM_PARTNER')).toBe('生态伙伴导入');
  });

  it('whitelists /crm deep link, lead.retry_handoff, sys_lead and sla sweep job', () => {
    expect(isAllowedMerchantPath('/crm')).toBe(true);
    expect(isAllowedMerchantPath('/crm?leadId=ld_123')).toBe(true);
    expect(buildMerchantDeepLink('crm_leads', { leadId: 'ld_123', status: 'NEW', ignored: 'x' })).toBe(
      '/crm?leadId=ld_123&status=NEW',
    );
    expect(A2UI_DIRECT_API_KEYS).toContain('lead.retry_handoff');
    expect(SYSTEM_CAPABILITY_PACK_CODES).toContain('sys_lead');
    expect(MAINTENANCE_JOB_NAMES.LEAD_SLA_FOLLOWUP_SWEEP).toBe('lead.sla-followup-sweep');
  });

  it('validates both legacy and upgraded lead_handoff card props', () => {
    const legacy = LeadHandoffCardPropsSchema.parse({
      handoffId: 'hnd_123456',
      fromAgentCode: 'orchestrator',
      toAgentCode: 'private_sales',
      summary: '老版本极简回放摘要',
    });
    expect(legacy.status).toBe('DISPATCHED');

    const degraded = LeadHandoffCardPropsSchema.parse({
      cardRefId: 'lead_handoff:ld_abc:sfc_1',
      handoffId: null,
      leadId: 'ld_abc',
      customerName: '王女士',
      sourceChannelName: 'AI 品牌名片页',
      intentTag: '隐形矫正咨询',
      fromAgentCode: 'orchestrator',
      fromAgentName: 'AI 总管家',
      toAgentCode: 'private_sales',
      toAgentName: '私域销售助手',
      status: 'DEGRADED',
      summary: '线索已安全入池，等待重派',
      degradedCode: 'INSUFFICIENT_CREDITS',
      degradedReasonZh: '线索已安全入池，因当前积分不足暂未唤醒私域销售助手。',
      canRetry: true,
    });
    expect(degraded.handoffId).toBeNull();
    expect(degraded.canRetry).toBe(true);
  });
});
