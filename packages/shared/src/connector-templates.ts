import { z } from 'zod';
import type { ConnectorCapabilityCategory } from './agent-capability-catalog.js';
import type { ConnectorDto, ConnectorTransportType } from './capability.js';
import rawTemplatesData from './connector-templates.data.json' with { type: 'json' };
import { PLAN_CODE_RANKS, type PlanCode, type TenantIndustry } from './enums.js';

/**
 * 官方轻量协同连接器只读模板目录（SSOT）
 * - 源码标识符与注释保持中立技术/业务语义，面向商家的展示数据外置在 connector-templates.data.json。
 * - 模板本身为只读蓝图，支持同一租户/个人多次实例化创建独立命名连接器。
 */

export const CONNECTOR_TEMPLATE_CODES = [
  'webhook_group_card',
  'webhook_group_markdown',
  'webhook_group_internal',
  'cloud_table_multi_base',
  'cloud_table_smart_sheet',
  'form_workflow_table',
  'express_logistics_query',
  'bridge_store_sales',
  'bridge_member_booking',
  'bridge_lead_ticket',
] as const;
export const ConnectorTemplateCodeSchema = z.enum(CONNECTOR_TEMPLATE_CODES);
export type ConnectorTemplateCode = z.infer<typeof ConnectorTemplateCodeSchema>;

export const CONNECTOR_TEMPLATE_TIERS = ['L1', 'L2', 'L3'] as const;
export type ConnectorTemplateTier = (typeof CONNECTOR_TEMPLATE_TIERS)[number];

export type ConnectorTemplateTestMode =
  | 'SAFE_WEBHOOK_PING'
  | 'READONLY_DISCOVERY'
  | 'READONLY_QUERY'
  | 'DRY_RUN_PREFLIGHT';

export interface ConnectorTemplateFieldSchema {
  readonly key: string;
  readonly label: string;
  readonly placeholder: string;
  readonly kind: 'url' | 'text' | 'secret';
  readonly required: boolean;
  readonly defaultValue?: string;
  readonly helperText?: string;
}

export interface OfficialConnectorTemplateSpec {
  readonly templateCode: ConnectorTemplateCode;
  /** ≤ 12 字符短前缀，用于生成多实例唯一 slug */
  readonly slugPrefix: string;
  readonly tier: ConnectorTemplateTier;
  readonly tierLabel: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly category: ConnectorCapabilityCategory;
  readonly transportType: Extract<ConnectorTransportType, 'HTTP_BRIDGE' | 'MCP_STREAMABLE_HTTP'>;
  readonly minPlanCode: PlanCode;
  readonly targetIndustries: readonly (TenantIndustry | 'ALL')[];
  readonly recommendedAgentCodes: readonly string[];
  readonly testMode: ConnectorTemplateTestMode;
  readonly testModeDescription: string;
  readonly fields: readonly ConnectorTemplateFieldSchema[];
}

export interface ConnectorTemplateCatalogItemDto extends OfficialConnectorTemplateSpec {
  readonly isIndustryRecommended: boolean;
  readonly requiresUpgrade: boolean;
  readonly installedCount: number;
}

export interface ConnectorTemplateCatalogResponseDto {
  readonly tenantIndustry: TenantIndustry | null;
  readonly tenantIndustryLabel: string | null;
  readonly planCode: PlanCode;
  readonly items: readonly ConnectorTemplateCatalogItemDto[];
}

export interface ConnectorTemplateTestResultDto {
  readonly ok: boolean;
  readonly mode: ConnectorTemplateTestMode;
  readonly durationMs: number;
  readonly message: string;
  readonly discoveredToolCount?: number;
}

export interface ConnectorTemplateInstantiateResultDto {
  readonly connector: ConnectorDto;
  readonly autoEquipped: boolean;
  readonly boundAgentCode?: string;
  readonly equipNotice?: string;
}

export const OFFICIAL_CONNECTOR_TEMPLATES: readonly OfficialConnectorTemplateSpec[] =
  rawTemplatesData as readonly OfficialConnectorTemplateSpec[];

const TEMPLATE_BY_CODE = new Map<string, OfficialConnectorTemplateSpec>(
  OFFICIAL_CONNECTOR_TEMPLATES.map((t) => [t.templateCode, t]),
);

const TIER_ORDER: Readonly<Record<ConnectorTemplateTier, number>> = {
  L1: 0,
  L2: 1,
  L3: 2,
};

/** 按模板编码查找官方连接器模板（不存在返回 null） */
export function findOfficialConnectorTemplate(
  templateCode: string | null | undefined,
): OfficialConnectorTemplateSpec | null {
  if (!templateCode) return null;
  return TEMPLATE_BY_CODE.get(templateCode) ?? null;
}

/** 判断模板是否显式匹配指定商家行业（不含通配 'ALL'） */
export function isIndustryMatchedForTemplate(
  tpl: Pick<OfficialConnectorTemplateSpec, 'targetIndustries'>,
  industry: TenantIndustry | null | undefined,
): boolean {
  if (!industry) return false;
  return tpl.targetIndustries.includes(industry);
}

/** 判断当前套餐档位是否满足模板最低门槛 */
export function isTemplateAllowedByPlan(
  tpl: Pick<OfficialConnectorTemplateSpec, 'minPlanCode'>,
  planCode: PlanCode,
): boolean {
  return PLAN_CODE_RANKS[planCode] >= PLAN_CODE_RANKS[tpl.minPlanCode];
}

/** 按商家行业智能置顶排序：精确命中行业优先，其次按 L1 -> L2 -> L3 与固定目录顺序 */
export function sortTemplatesForIndustry(
  industry: TenantIndustry | null | undefined,
): OfficialConnectorTemplateSpec[] {
  const indexMap = new Map<string, number>(
    OFFICIAL_CONNECTOR_TEMPLATES.map((t, idx) => [t.templateCode, idx]),
  );
  return [...OFFICIAL_CONNECTOR_TEMPLATES].sort((a, b) => {
    const aMatch = isIndustryMatchedForTemplate(a, industry) ? 0 : 1;
    const bMatch = isIndustryMatchedForTemplate(b, industry) ? 0 : 1;
    if (aMatch !== bMatch) return aMatch - bMatch;
    const tierDiff = TIER_ORDER[a.tier] - TIER_ORDER[b.tier];
    if (tierDiff !== 0) return tierDiff;
    return (indexMap.get(a.templateCode) ?? 0) - (indexMap.get(b.templateCode) ?? 0);
  });
}

/** 为指定数字员工筛选最多 N 条尚未接入的官方推荐模板（行业匹配优先、套餐可用优先） */
export function pickRecommendedTemplatesForAgent(input: {
  readonly agentCode: string;
  readonly industry: TenantIndustry | null | undefined;
  readonly planCode: PlanCode;
  readonly installedTemplateCodes: ReadonlySet<string>;
  readonly limit?: number;
}): OfficialConnectorTemplateSpec[] {
  const max = input.limit ?? 3;
  const indexMap = new Map<string, number>(
    OFFICIAL_CONNECTOR_TEMPLATES.map((t, idx) => [t.templateCode, idx]),
  );
  return OFFICIAL_CONNECTOR_TEMPLATES.filter(
    (tpl) =>
      tpl.recommendedAgentCodes.includes(input.agentCode) &&
      !input.installedTemplateCodes.has(tpl.templateCode),
  )
    .sort((a, b) => {
      const aMatch = isIndustryMatchedForTemplate(a, input.industry) ? 0 : 1;
      const bMatch = isIndustryMatchedForTemplate(b, input.industry) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      const aAllowed = isTemplateAllowedByPlan(a, input.planCode) ? 0 : 1;
      const bAllowed = isTemplateAllowedByPlan(b, input.planCode) ? 0 : 1;
      if (aAllowed !== bAllowed) return aAllowed - bAllowed;
      return (indexMap.get(a.templateCode) ?? 0) - (indexMap.get(b.templateCode) ?? 0);
    })
    .slice(0, max);
}
