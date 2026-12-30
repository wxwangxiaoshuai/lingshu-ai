import { describe, expect, it } from 'vitest';
import {
  CONNECTOR_TEMPLATE_CODES,
  OFFICIAL_CONNECTOR_TEMPLATES,
  findOfficialConnectorTemplate,
  isIndustryMatchedForTemplate,
  isTemplateAllowedByPlan,
  pickRecommendedTemplatesForAgent,
  sortTemplatesForIndustry,
} from './connector-templates.js';

describe('connector-templates', () => {
  it('精确沉淀 10 套官方轻量连接器模板且唯一 slugPrefix 合法', () => {
    expect(OFFICIAL_CONNECTOR_TEMPLATES).toHaveLength(10);
    expect(CONNECTOR_TEMPLATE_CODES).toHaveLength(10);
    const prefixes = new Set(OFFICIAL_CONNECTOR_TEMPLATES.map((t) => t.slugPrefix));
    expect(prefixes.size).toBe(10);
    for (const tpl of OFFICIAL_CONNECTOR_TEMPLATES) {
      expect(tpl.slugPrefix).toMatch(/^[a-z0-9_]{2,12}$/);
      expect(findOfficialConnectorTemplate(tpl.templateCode)).toBe(tpl);
    }
    expect(findOfficialConnectorTemplate('non_existent')).toBeNull();
  });

  it('按商家行业智能置顶排序且不含通配 ALL', () => {
    const retailSorted = sortTemplatesForIndustry('retail');
    expect(retailSorted[0]?.templateCode).toBe('express_logistics_query');
    expect(retailSorted[1]?.templateCode).toBe('bridge_store_sales');
    expect(isIndustryMatchedForTemplate(retailSorted[0]!, 'retail')).toBe(true);
    expect(isIndustryMatchedForTemplate(findOfficialConnectorTemplate('webhook_group_card')!, 'retail')).toBe(false);

    const homeSorted = sortTemplatesForIndustry('home_service');
    expect(homeSorted[0]?.templateCode).toBe('form_workflow_table');
    expect(homeSorted[1]?.templateCode).toBe('bridge_lead_ticket');
  });

  it('L3 模板仅允许 PRO 与 ENTERPRISE 套餐', () => {
    const l3 = findOfficialConnectorTemplate('bridge_store_sales')!;
    const l1 = findOfficialConnectorTemplate('webhook_group_card')!;
    expect(isTemplateAllowedByPlan(l3, 'TRIAL')).toBe(false);
    expect(isTemplateAllowedByPlan(l3, 'LITE')).toBe(false);
    expect(isTemplateAllowedByPlan(l3, 'PRO')).toBe(true);
    expect(isTemplateAllowedByPlan(l3, 'ENTERPRISE')).toBe(true);
    expect(isTemplateAllowedByPlan(l1, 'TRIAL')).toBe(true);
  });

  it('为数字员工推荐最多 3 条未安装模板且行业命中优先', () => {
    const recs = pickRecommendedTemplatesForAgent({
      agentCode: 'wecom_basic',
      industry: 'retail',
      planCode: 'LITE',
      installedTemplateCodes: new Set(['webhook_group_internal']),
    });
    expect(recs.length).toBeLessThanOrEqual(3);
    expect(recs[0]?.templateCode).toBe('express_logistics_query');
    expect(recs.some((r) => r.templateCode === 'webhook_group_internal')).toBe(false);
  });
});
