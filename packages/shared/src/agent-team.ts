import type { PreparationGuide } from './skill-preparation.js';
import { z } from 'zod';
import type {
  AgentKbPolicyMode,
  AgentRoleCategory,
  ConnectorCapabilityCategory,
  KbBizScopeCategory,
  SkillCategory,
} from './agent-capability-catalog.js';
import type { ConnectorTemplateCode } from './connector-templates.js';
import type { PlanCode } from './enums.js';
import type { DossierNativeAbilityDto } from './native-ability-catalog.js';
import type { AgentSkillScope } from './agent.js';
import type { HitlLevel, OfficialAiAgentCode } from './hitl-handoff.js';
import type { KbScope } from './kb.js';

/**
 * 商家端数字员工交互模式、团队名录 DTO 与默认引导语（SSOT）
 */

/** 商家端数字员工交互模式（总管家主入口 / 由总管家调度 / 岗位专属空间） */
export const AGENT_INTERACTION_MODES = [
  'orchestrator_hub',
  'orchestrator_delegated',
  'dedicated_workspace',
] as const;
export const AgentInteractionModeSchema = z.enum(AGENT_INTERACTION_MODES);
export type AgentInteractionMode = z.infer<typeof AgentInteractionModeSchema>;

/** 商家端数字员工套餐编制准入三态（已包含 / 按次雇佣 / 未包含） */
export const MERCHANT_AGENT_ACCESS_DECISIONS = [
  'INCLUDED',
  'TEMP_HIRE_ALLOWED',
  'DENIED',
] as const;
export const MerchantAgentAccessDecisionSchema = z.enum(MERCHANT_AGENT_ACCESS_DECISIONS);
export type MerchantAgentAccessDecision = z.infer<typeof MerchantAgentAccessDecisionSchema>;

/** 岗位专属空间入口元数据（仅 dedicated_workspace 模式使用，阻断外链与协议注入） */
export const AgentWorkspaceEntrySchema = z.object({
  routePath: z
    .string()
    .trim()
    .min(1, '专属空间路由不能为空')
    .max(200, '专属空间路由不能超过 200 字符')
    .refine((p) => p.startsWith('/') && !p.startsWith('//'), '专属空间路由必须为站内相对路径'),
  actionLabel: z
    .string()
    .trim()
    .min(1, '入口按钮文案不能为空')
    .max(32, '入口按钮文案不能超过 32 字符'),
});
export type AgentWorkspaceEntry = z.infer<typeof AgentWorkspaceEntrySchema>;

/** 商家端团队卡片与档案 Tab 1 精选招式卡片 DTO */
export interface FeaturedSkillCardDto {
  readonly skillCode: string;
  readonly title: string;
  readonly summary: string;
  readonly guide?: PreparationGuide;
  readonly sampleOutputTitle: string | null;
  readonly sampleOutputContent: string | null;
  readonly starterPrompt: string | null;
  readonly isTenantPrivate: boolean;
  readonly isPinned: boolean;
}

/** 商家端数字员工团队名录项 DTO（GET /api/v1/merchant/agent/presets 唯一契约） */
export interface MerchantAgentTeamItemDto {
  readonly agentCode: string;
  readonly name: string;
  readonly icon?: string | null;
  readonly description: string;
  readonly category: AgentRoleCategory;
  readonly roleCategory: AgentRoleCategory;
  readonly roleCategoryLabel: string;
  readonly featuredSkills: readonly FeaturedSkillCardDto[];
  readonly accessDecision: MerchantAgentAccessDecision;
  readonly interactionMode: AgentInteractionMode;
  readonly delegationPrompt: string | null;
  readonly workspaceEntry: AgentWorkspaceEntry | null;
}

/** 档案 Tab 2 技能项 DTO（已过滤 system_ops） */
export interface DossierSkillItemDto {
  readonly id: string;
  readonly skillCode: string;
  readonly title: string;
  readonly summary: string;
  readonly scope: AgentSkillScope;
  readonly category: SkillCategory;
  readonly categoryLabel: string;
  readonly isPinned: boolean;
  readonly hasSampleOutput: boolean;
  readonly requiredConnectors: readonly string[];
}

/** 档案 Tab 2 知识库项 DTO */
export interface DossierKbItemDto {
  readonly id: string;
  readonly name: string;
  readonly scope: KbScope;
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly bizScope: KbBizScopeCategory;
  readonly bizScopeLabel: string;
  readonly docCount: number;
  readonly isBound: boolean;
  readonly isRecommendedByPolicy: boolean;
}

/** 档案 Tab 2 团队共享外部工具项 DTO（用于按员工勾选装备） */
export interface DossierTenantConnectorItemDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly templateCode: string | null;
  readonly templateName: string | null;
  readonly category: ConnectorCapabilityCategory;
  readonly status: 'READY' | 'NEEDS_AUTH' | 'DISABLED';
  readonly degradedHint: string | null;
  readonly isRecommendedByDefault: boolean;
  readonly isEquipped: boolean;
}

/** 档案 Tab 2 当前用户个人私有外部工具项 DTO（仅只读展示，不进入租户级绑定） */
export interface DossierPersonalConnectorItemDto {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly templateCode: string | null;
  readonly templateName: string | null;
  readonly status: 'READY' | 'NEEDS_AUTH' | 'DISABLED';
}

/** 档案 Tab 2 推荐未连接官方模板 DTO（最多 3 条，支持原位「去连接」） */
export interface DossierRecommendedTemplateDto {
  readonly templateCode: ConnectorTemplateCode;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly tierLabel: string;
  readonly minPlanCode: PlanCode;
  readonly isIndustryRecommended: boolean;
  readonly requiresUpgrade: boolean;
}

/** 档案 Tab 3 协作链路节点 DTO */
export interface DossierCollabStepDto {
  readonly stepOrder: number;
  readonly roleLabel: string;
  readonly agentCode: string;
  readonly agentName: string;
  readonly description: string;
}

/** 档案 Tab 4 HITL 审批红线项 DTO */
export interface DossierHitlBoundaryDto {
  readonly actionType: string;
  readonly actionLabel: string;
  readonly level: HitlLevel;
  readonly levelLabel: string;
}

/** 档案 Tab 4 渐进授权项 DTO */
export interface DossierProgressiveTrustItemDto {
  readonly id: string;
  readonly scope: 'TENANT' | 'STORE';
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly actionType: string;
  readonly actionLabel: string;
  readonly consecutiveApprovedCount: number;
  readonly upgradedAt: string | null;
  readonly canRevoke: boolean;
}

/** 商家端 4 Tab 数字员工职业档案聚合 DTO（GET /api/v1/merchant/agent/presets/:agentCode/dossier） */
export interface AgentDossierDto {
  readonly header: {
    readonly agentCode: string;
    readonly name: string;
    readonly icon: string | null;
    readonly description: string;
    readonly roleCategory: AgentRoleCategory;
    readonly roleCategoryLabel: string;
    readonly interactionMode: AgentInteractionMode;
    readonly accessDecision: MerchantAgentAccessDecision;
    readonly isOrchestrator: boolean;
    readonly delegationPrompt: string | null;
    readonly workspaceEntry: AgentWorkspaceEntry | null;
  };
  readonly tab1_capabilities: {
    readonly featuredSkills: readonly FeaturedSkillCardDto[];
  };
  readonly tab2_skillsAndData: {
    readonly nativeAbilities: readonly DossierNativeAbilityDto[];
    readonly skills: readonly DossierSkillItemDto[];
    readonly kbPolicyMode: AgentKbPolicyMode;
    readonly kbPolicySummary: string;
    readonly isUsingExplicitKbBinding: boolean;
    readonly canAdjustKbBinding: boolean;
    readonly boundKbIds: readonly string[];
    readonly availableKbs: readonly DossierKbItemDto[];
    readonly canAdjustConnectorBinding: boolean;
    /** 三态：null=跟随岗位默认推荐；[]=明确禁止任何团队共享外部工具；非空=显式允许列表 */
    readonly boundConnectorIds: readonly string[] | null;
    readonly tenantConnectors: readonly DossierTenantConnectorItemDto[];
    readonly personalConnectors: readonly DossierPersonalConnectorItemDto[];
    readonly recommendedTemplates: readonly DossierRecommendedTemplateDto[];
  };
  readonly tab3_collaboration: {
    readonly summary: string;
    readonly steps: readonly DossierCollabStepDto[];
  };
  readonly tab4_permissionsAndBilling: {
    readonly accessDecision: MerchantAgentAccessDecision;
    readonly billingNote: string;
    readonly hitlBoundaries: readonly DossierHitlBoundaryDto[];
    readonly progressiveTrustItems: readonly DossierProgressiveTrustItemDto[];
  };
}

/** 商家端防脏引用预检 DTO（技能禁用/删除、知识库删除/归档/卸载共用） */
export interface AgentReferenceCheckDto {
  readonly affectedAgents: readonly {
    readonly agentCode: string;
    readonly agentName: string;
    readonly isPinned?: boolean;
  }[];
}

/** 管理端平台技能引用预检 DTO */
export interface AdminSkillReferenceCheckDto {
  readonly affectedPresets: readonly {
    readonly agentCode: string;
    readonly agentName: string;
    readonly inFeatured: boolean;
  }[];
}

/** 管理端连接器引用预检 DTO */
export interface AdminConnectorReferenceCheckDto {
  readonly affectedPresets: readonly {
    readonly agentCode: string;
    readonly agentName: string;
  }[];
  readonly affectedSkills: readonly {
    readonly skillCode: string;
    readonly title: string;
  }[];
}

/** 管理端平台官方知识库引用预检 DTO */
export interface AdminKbReferenceCheckDto {
  readonly affectedPresets: readonly {
    readonly agentCode: string;
    readonly agentName: string;
  }[];
  readonly affectedTenantBindingCount: number;
}

/** 官方专项员工默认引导语（供 Seed 与服务端兜底复用，与 907 PRD COPY-05 对齐） */
export const OFFICIAL_AGENT_DELEGATION_PROMPTS: Readonly<
  Partial<Record<OfficialAiAgentCode, string>>
> = {
  acquisition: '帮我安排获客官，拆解同城爆款或准备一条本周的门店获客内容：',
  geo: '帮我安排 GEO 专员，检查一下门店在 AI 搜店里的曝光与推荐情况：',
  wecom_basic: '帮我安排企微私域管家，处理一下私域接待、活码或老客唤醒：',
  radar: '帮我安排全域拓客雷达，找一批高意向评论客户或周边地图商机：',
  voice_outbound: '帮我安排 AI 外呼专员，规划一批高意向客户的回访外呼：',
  legal: '帮我安排 AI 法务官，检查一下这份内容或合同的合规风险：',
  live_host: '帮我安排数字人直播场控，准备下一场直播的脚本和互动安排：',
  multi_store_brain: '帮我安排经营分析大脑，体检一下近期门店线索转化与经营情况：',
  private_skill: '帮我安排 AI 销冠教练，帮我萃取话术、做聊单救急或开始新人对练：',
};

/** 构造专项员工默认引导语：优先取官方种子语，自定义员工按名称自动生成 */
export function buildDefaultDelegationPrompt(agentCode: string, agentName: string): string {
  const official = OFFICIAL_AGENT_DELEGATION_PROMPTS[agentCode as OfficialAiAgentCode];
  if (official) return official;
  return `帮我安排${agentName}处理这项任务：`;
}
