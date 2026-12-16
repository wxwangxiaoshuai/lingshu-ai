import { describe, expect, it } from 'vitest';
import {
  AGENT_ROLE_CATEGORIES,
  AGENT_ROLE_CATEGORY_LABELS,
  AgentConnectorPolicySchema,
  AgentKbPolicySchema,
  AgentProfileGuideSchema,
  AgentRoleCategorySchema,
  CONNECTOR_CAPABILITY_CATEGORIES,
  CONNECTOR_CAPABILITY_CATEGORY_LABELS,
  ConnectorCapabilityCategorySchema,
  IdFactory,
  KB_BIZ_SCOPE_CATEGORIES,
  KB_BIZ_SCOPE_CATEGORY_LABELS,
  KbBizScopeCategorySchema,
  MERCHANT_FILTERABLE_AGENT_ROLE_CATEGORIES,
  MerchantSkillCategorySchema,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  SkillCategorySchema,
  TENANT_AGENT_PINNED_SKILL_MAX,
  TenantAgentBindingIdSchema,
} from './index.js';

describe('agent-capability-catalog', () => {
  it('四元标准分类字典与中文标签一一对应且不包含历史旧枚举', () => {
    expect(AGENT_ROLE_CATEGORIES).toHaveLength(6);
    expect(MERCHANT_FILTERABLE_AGENT_ROLE_CATEGORIES).not.toContain('ORCHESTRATION');
    for (const cat of AGENT_ROLE_CATEGORIES) {
      expect(AGENT_ROLE_CATEGORY_LABELS[cat]).toBeTruthy();
      expect(AgentRoleCategorySchema.parse(cat)).toBe(cat);
    }
    expect(AgentRoleCategorySchema.safeParse('GROWTH').success).toBe(false);

    expect(SKILL_CATEGORIES).toHaveLength(7);
    for (const cat of SKILL_CATEGORIES) {
      expect(SKILL_CATEGORY_LABELS[cat]).toBeTruthy();
      expect(SkillCategorySchema.parse(cat)).toBe(cat);
    }
    expect(MerchantSkillCategorySchema.safeParse('system_ops').success).toBe(false);
    expect(MerchantSkillCategorySchema.safeParse('general').success).toBe(true);

    expect(CONNECTOR_CAPABILITY_CATEGORIES).toHaveLength(7);
    for (const cat of CONNECTOR_CAPABILITY_CATEGORIES) {
      expect(CONNECTOR_CAPABILITY_CATEGORY_LABELS[cat]).toBeTruthy();
      expect(ConnectorCapabilityCategorySchema.parse(cat)).toBe(cat);
    }
    expect(ConnectorCapabilityCategorySchema.safeParse('GENERAL').success).toBe(false);

    expect(KB_BIZ_SCOPE_CATEGORIES).toHaveLength(7);
    for (const cat of KB_BIZ_SCOPE_CATEGORIES) {
      expect(KB_BIZ_SCOPE_CATEGORY_LABELS[cat]).toBeTruthy();
      expect(KbBizScopeCategorySchema.parse(cat)).toBe(cat);
    }
  });

  it('策略 Schema 默认值、置顶上限与 abind_ Branded ID 校验正确', () => {
    expect(AgentConnectorPolicySchema.parse({})).toEqual({
      mode: 'ALL',
      allowedCategories: [],
      allowedConnectorIds: [],
    });
    expect(AgentKbPolicySchema.parse({})).toEqual({
      mode: 'ALL',
      recommendedBizScopes: [],
      recommendedPlatformKbIds: [],
    });
    expect(AgentProfileGuideSchema.parse({ userProvides: '门店产品介绍' })).toEqual({
      userProvides: '门店产品介绍',
    });
    expect(TENANT_AGENT_PINNED_SKILL_MAX).toBe(2);

    const id = IdFactory.tenantAgentBinding();
    expect(id.startsWith('abind_')).toBe(true);
    expect(TenantAgentBindingIdSchema.parse(id)).toBe(id);
  });
});
