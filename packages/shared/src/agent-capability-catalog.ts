import { z } from 'zod';
import type { HitlLevel } from './hitl-handoff.js';

/**
 * 数字员工四元能力标准分类字典与策略契约（SSOT）
 * - 员工职责分类（Hero 全局统筹 + 5 个专项筛选类）
 * - 技能标准分类（7 类，含仅管理端可见并默认绑定总管家的 system_ops）
 * - 连接器能力分类（7 类单选主类）
 * - 知识库业务分类（6+1 下拉标准分类）
 * - 连接器权限上界策略（D2）、知识库默认策略（D3）与档案引导摘要
 */

/** 1. 员工职责分类（Hero 专属 ORCHESTRATION + 5 个专项筛选类） */
export const AGENT_ROLE_CATEGORIES = [
  'ORCHESTRATION',
  'CONTENT_GROWTH',
  'CUSTOMER_FOLLOWUP',
  'SALES_CONVERSION',
  'BUSINESS_ANALYTICS',
  'COMPLIANCE_RISK',
] as const;
export type AgentRoleCategory = (typeof AGENT_ROLE_CATEGORIES)[number];
export const AgentRoleCategorySchema = z.enum(AGENT_ROLE_CATEGORIES);

/** 商家端团队页专项筛选分类（不含总管家 Hero 专属 ORCHESTRATION） */
export const MERCHANT_FILTERABLE_AGENT_ROLE_CATEGORIES = [
  'CONTENT_GROWTH',
  'CUSTOMER_FOLLOWUP',
  'SALES_CONVERSION',
  'BUSINESS_ANALYTICS',
  'COMPLIANCE_RISK',
] as const;

export const AGENT_ROLE_CATEGORY_LABELS: Readonly<Record<AgentRoleCategory, string>> = {
  ORCHESTRATION: '全局统筹',
  CONTENT_GROWTH: '内容获客',
  CUSTOMER_FOLLOWUP: '客户跟进',
  SALES_CONVERSION: '销售转化',
  BUSINESS_ANALYTICS: '经营分析',
  COMPLIANCE_RISK: '合规风控',
};

/** 2. 技能标准分类（7 类；system_ops 仅管理端可见并默认绑定总管家） */
export const SKILL_CATEGORIES = [
  'content_growth',
  'customer_followup',
  'sales_conversion',
  'business_analytics',
  'compliance_risk',
  'system_ops',
  'general',
] as const;
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];
export const SkillCategorySchema = z.enum(SKILL_CATEGORIES);

/** 商家端可见与可创建的技能分类（入口层即排除 system_ops） */
export const MERCHANT_VISIBLE_SKILL_CATEGORIES = [
  'content_growth',
  'customer_followup',
  'sales_conversion',
  'business_analytics',
  'compliance_risk',
  'general',
] as const;
export type MerchantSkillCategory = (typeof MERCHANT_VISIBLE_SKILL_CATEGORIES)[number];
export const MerchantSkillCategorySchema = z.enum(MERCHANT_VISIBLE_SKILL_CATEGORIES);

export const SKILL_CATEGORY_LABELS: Readonly<Record<SkillCategory, string>> = {
  content_growth: '内容获客',
  customer_followup: '客户跟进',
  sales_conversion: '销售转化',
  business_analytics: '经营分析',
  compliance_risk: '合规风控',
  system_ops: '系统操作',
  general: '通用方法',
};

/** 3. 连接器能力分类（7 类单选主类） */
export const CONNECTOR_CAPABILITY_CATEGORIES = [
  'social_media',
  'local_life',
  'crm_im',
  'voice_comm',
  'ecommerce_live',
  'data_bi',
  'office_general',
] as const;
export type ConnectorCapabilityCategory = (typeof CONNECTOR_CAPABILITY_CATEGORIES)[number];
export const ConnectorCapabilityCategorySchema = z.enum(CONNECTOR_CAPABILITY_CATEGORIES);

export const CONNECTOR_CAPABILITY_CATEGORY_LABELS: Readonly<Record<ConnectorCapabilityCategory, string>> = {
  social_media: '社媒与内容平台',
  local_life: '本地生活与搜索',
  crm_im: '企微与私域客户',
  voice_comm: '语音外呼与通信',
  ecommerce_live: '电商与直播平台',
  data_bi: '经营数据与门店系统',
  office_general: '通用办公与效率',
};

/** 4. 知识库业务分类（6+1 下拉标准分类） */
export const KB_BIZ_SCOPE_CATEGORIES = [
  'brand_product',
  'marketing_campaign',
  'service_faq',
  'sales_script',
  'compliance_legal',
  'store_operations',
  'general',
] as const;
export type KbBizScopeCategory = (typeof KB_BIZ_SCOPE_CATEGORIES)[number];
export const KbBizScopeCategorySchema = z.enum(KB_BIZ_SCOPE_CATEGORIES);

export const KB_BIZ_SCOPE_CATEGORY_LABELS: Readonly<Record<KbBizScopeCategory, string>> = {
  brand_product: '品牌与产品服务',
  marketing_campaign: '活动与营销素材',
  service_faq: '接待规范与常见问答',
  sales_script: '销售与回访话术',
  compliance_legal: '合规与合同条款',
  store_operations: '门店经营与复盘指标',
  general: '通用资料',
};

/** 5. 员工连接器权限上界策略（D2） */
export const AGENT_CONNECTOR_POLICY_MODES = ['NONE', 'ALL', 'ALLOWLIST'] as const;
export type AgentConnectorPolicyMode = (typeof AGENT_CONNECTOR_POLICY_MODES)[number];
export const AgentConnectorPolicySchema = z.object({
  mode: z.enum(AGENT_CONNECTOR_POLICY_MODES).default('ALL'),
  allowedCategories: z.array(ConnectorCapabilityCategorySchema).default([]),
  allowedConnectorIds: z.array(z.string().trim().min(1).max(64)).default([]),
});
export type AgentConnectorPolicy = z.infer<typeof AgentConnectorPolicySchema>;

export const DEFAULT_AGENT_CONNECTOR_POLICY: AgentConnectorPolicy = {
  mode: 'ALL',
  allowedCategories: [],
  allowedConnectorIds: [],
};

export const AGENT_CONNECTOR_POLICY_MODE_LABELS: Readonly<Record<AgentConnectorPolicyMode, string>> = {
  NONE: '禁止连接外部系统',
  ALL: '允许全部已启用连接器',
  ALLOWLIST: '仅允许指定分类或连接器',
};

/** 6. 员工知识库默认检索策略（D3） */
export const AGENT_KB_POLICY_MODES = ['NONE', 'ALL', 'SCOPED'] as const;
export type AgentKbPolicyMode = (typeof AGENT_KB_POLICY_MODES)[number];
export const AgentKbPolicySchema = z.object({
  mode: z.enum(AGENT_KB_POLICY_MODES).default('ALL'),
  recommendedBizScopes: z.array(KbBizScopeCategorySchema).default([]),
  recommendedPlatformKbIds: z.array(z.string().trim().min(1).max(64)).default([]),
});
export type AgentKbPolicy = z.infer<typeof AgentKbPolicySchema>;

export const DEFAULT_AGENT_KB_POLICY: AgentKbPolicy = {
  mode: 'ALL',
  recommendedBizScopes: [],
  recommendedPlatformKbIds: [],
};

export const AGENT_KB_POLICY_MODE_LABELS: Readonly<Record<AgentKbPolicyMode, string>> = {
  NONE: '不检索知识库',
  ALL: '允许检索全部可见知识库',
  SCOPED: '按推荐分类或指定库检索',
};

/** 商家私有技能置顶上限常量（每员工最多 2 席） */
export const TENANT_AGENT_PINNED_SKILL_MAX = 2;

/** 档案 Tab 4 人工审批级别面向商家的人话说明 */
export const HITL_LEVEL_HUMAN_LABELS: Readonly<Record<HitlLevel, string>> = {
  L1_AUTO: '自动执行，无需打断',
  L2_INLINE_CONFIRM: '执行前需您点击确认',
  L3_STRONG_APPROVAL: '高风险操作，必须人工强审批',
};

/** 首次从不限改为指定技能时，也要清理之前不可见的精选项。 */
export function boundFeaturedCodes(
  featured: readonly string[] | null | undefined,
  bound: readonly string[] | null | undefined,
): string[] | null {
  const codes = [...new Set(featured)].filter(code => !bound?.length || bound.includes(code));
  return codes.length ? codes : null;
}

/** 技能可见性判定目标（运行期 DbSkillCatalogAdapter 与员工档案 agent-dossier 共用） */
export interface SkillVisibilityTarget {
  readonly skillCode: string;
  readonly scope: 'PLATFORM' | 'INDUSTRY' | 'TENANT';
  readonly category: SkillCategory;
  readonly targetAgentCodes?: readonly string[] | null;
}

/** 数字员工技能可见性判定上下文 */
export interface AgentSkillVisibilityContext {
  readonly isOrchestrator: boolean;
  readonly agentCode?: string;
  readonly boundSkillCodes?: readonly string[] | null;
  readonly tenantAssignedSkillCodes?: readonly string[];
}

/**
 * 运行期（DbSkillCatalogAdapter）与员工档案（agent-dossier.service）共享的技能可见性判定唯一真源（BR-06）：
 * 1. 总管家放行全部可见技能；非总管家严禁放行 system_ops；
 * 2. TENANT 私有技能严格依赖 tenantAssignedSkillCodes 归属，不因 boundSkillCodes 为空越权；
 * 3. INDUSTRY 技能若 targetAgentCodes 命中当前 agentCode（或显式在 boundSkillCodes 中）则自动并入该专项员工。
 */
export function isSkillVisibleToAgent(
  skill: SkillVisibilityTarget,
  ctx: AgentSkillVisibilityContext,
): boolean {
  if (ctx.isOrchestrator) return true;
  if (skill.category === 'system_ops') return false;

  if (skill.scope === 'TENANT') {
    return (ctx.tenantAssignedSkillCodes ?? []).includes(skill.skillCode);
  }
  if (ctx.boundSkillCodes === null || ctx.boundSkillCodes === undefined) {
    return true;
  }
  if (ctx.boundSkillCodes.includes(skill.skillCode)) {
    return true;
  }
  if (skill.scope === 'INDUSTRY' && ctx.agentCode) {
    return (skill.targetAgentCodes ?? []).includes(ctx.agentCode);
  }
  return false;
}
