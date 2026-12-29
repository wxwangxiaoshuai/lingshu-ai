import { z } from 'zod';
import { isAllowedMerchantPath } from './a2ui-actions.js';
import type { PermissionCode } from './permissions.js';

/**
 * AI 总管家系统能力包（SystemCapabilityPack）与多步规划白板、商家端深链白名单 SSOT
 */

export const SYSTEM_CAPABILITY_PACK_CODES = [
  'sys_overview',
  'sys_nav',
  'sys_kb',
  'sys_approval',
  'sys_store_team',
  'sys_agent_ops',
  'sys_compliance',
  'sys_memory',
  'sys_routine',
  'sys_lead',
  'sys_geo',
  'sys_assets',
  'sys_viral',
  'sys_wecom',
  'sys_map',
  'sys_legal',
  // Phase 4A 开放式执行能力包（Phase 4B open_sandbox / Phase 4C open_desktop 后续拆分）
  'open_web',
  'open_media',
  'open_desktop',
] as const;
export const SystemCapabilityPackCodeSchema = z.enum(SYSTEM_CAPABILITY_PACK_CODES);
export type SystemCapabilityPackCode = z.infer<typeof SystemCapabilityPackCodeSchema>;

/** 专项数字员工原生能力包访问裁剪模式 */
export const AGENT_SYSTEM_PACK_ACCESS_MODES = ['FULL', 'READ_ONLY', 'TOOL_ALLOWLIST'] as const;
export type AgentSystemPackAccessMode = (typeof AGENT_SYSTEM_PACK_ACCESS_MODES)[number];

/** 专项数字员工原生能力包声明式绑定契约（存入 agent_preset_versions.harnessPolicy.systemPackBindings） */
export const AgentSystemPackBindingSchema = z
  .object({
    packCode: SystemCapabilityPackCodeSchema,
    /** FULL: 挂载该包经角色/套餐剪枝后的全部工具；READ_ONLY: 仅保留 isReadOnly===true 工具；TOOL_ALLOWLIST: 仅保留 allowedToolNames 内的工具 */
    access: z.enum(AGENT_SYSTEM_PACK_ACCESS_MODES).default('FULL'),
    /** 仅当 access === 'TOOL_ALLOWLIST' 时必填，精确指定允许挂载的工具名白名单 */
    allowedToolNames: z.array(z.string().min(1).max(80)).max(24).optional(),
    /** 是否随本轮启动预载；false 时进入按需池由 system_pack_load 解锁，缺省沿用 Pack 默认 preload */
    preload: z.boolean().optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.access === 'TOOL_ALLOWLIST' && (!val.allowedToolNames || val.allowedToolNames.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['allowedToolNames'],
        message: 'TOOL_ALLOWLIST 模式必须声明至少一个允许的工具名',
      });
    }
  });
export type AgentSystemPackBinding = z.infer<typeof AgentSystemPackBindingSchema>;

/** 规划白板步骤状态枚举（6 态） */
export const PLAN_STEP_STATUSES = [
  'pending',
  'in_progress',
  'waiting_approval',
  'completed',
  'failed',
  'skipped',
] as const;
export const PlanStepStatusSchema = z.enum(PLAN_STEP_STATUSES);
export type PlanStepStatus = z.infer<typeof PlanStepStatusSchema>;

/** 规划白板单步结构 */
export const PlanBoardStepSchema = z
  .object({
    stepId: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    ownerLabel: z.string().min(1).max(40),
    status: PlanStepStatusSchema,
    summary: z.string().max(300).optional(),
    errorMessage: z.string().max(300).optional(),
    /** FR-18：单步开始时间（ISO 字符串，旧快照缺失自动回退） */
    startedAtIso: z.string().max(64).optional(),
    /** FR-18：单步完成/终态时间（ISO 字符串） */
    completedAtIso: z.string().max(64).optional(),
    /** FR-18：单步已交付产物摘要（部分失败时保留已交付内容） */
    deliveredSummary: z.string().max(240).optional(),
  })
  .strict();
export type PlanBoardStep = z.infer<typeof PlanBoardStepSchema>;

export const PLAN_BOARD_STATUSES = ['ACTIVE', 'COMPLETED', 'CANCELLED'] as const;
export const PlanBoardStatusSchema = z.enum(PLAN_BOARD_STATUSES);
export type PlanBoardStatus = z.infer<typeof PlanBoardStatusSchema>;

/** 持久化在 agent_thread_states[namespace='plan_board'] 的任务规划白板状态 */
export const PlanBoardStateSchema = z
  .object({
    planId: z.string().min(1).max(64),
    goal: z.string().min(1).max(200),
    status: PlanBoardStatusSchema.optional(),
    steps: z.array(PlanBoardStepSchema).min(1).max(12),
    updatedAtIso: z.string().datetime(),
    collapsedByDefault: z.boolean().optional(),
    cancelledAtIso: z.string().max(64).optional(),
    cancelReason: z.string().max(200).optional(),
  })
  .strict();
export type PlanBoardState = z.infer<typeof PlanBoardStateSchema>;

/** 商家端站内白名单深链定义 */
export interface MerchantDeepLinkEntry {
  readonly pageKey: MerchantDeepLinkPageKey;
  readonly routePath: string;
  readonly label: string;
  /** 访问该页面所需权限（任一满足即可；空数组表示全员可见） */
  readonly requiredPermissions: readonly PermissionCode[];
  /** 无权限时建议联系的角色中文名 */
  readonly suggestedRole: string;
  /** 允许透传的 URL query 白名单键 */
  readonly allowedQueryKeys: readonly string[];
}

export const MERCHANT_DEEP_LINK_PAGE_KEYS = [
  'knowledge_list',
  'knowledge_detail',
  'knowledge_platform',
  'approvals_pending',
  'approvals_all',
  'agents_team',
  'agents_skills',
  'agents_connectors',
  'settings_stores',
  'settings_team',
  'settings_compliance',
  'settings_billing',
  'settings_desktop',
  'crm_leads',
  'growth_geo',
  'assets_library',
  'assets_anchors',
  'viral_center',
  'viral_task_detail',
  'viral_roi',
  'scrm_hosting',
  'scrm_codes',
  'scrm_settings',
  'legal_contracts',
  'legal_marketing',
  'legal_rules',
] as const;
export const MerchantDeepLinkPageKeySchema = z.enum(MERCHANT_DEEP_LINK_PAGE_KEYS);
export type MerchantDeepLinkPageKey = z.infer<typeof MerchantDeepLinkPageKeySchema>;

/** 商家端 14 个逻辑页面白名单注册表（SSOT） */
export const MERCHANT_DEEP_LINK_REGISTRY: Readonly<
  Record<MerchantDeepLinkPageKey, MerchantDeepLinkEntry>
> = {
  knowledge_list: {
    pageKey: 'knowledge_list',
    routePath: '/knowledge',
    label: '知识库',
    requiredPermissions: ['workspace.chat'],
    suggestedRole: '门店主管或老板',
    allowedQueryKeys: ['kbId', 'tab', 'subView'],
  },
  knowledge_detail: {
    pageKey: 'knowledge_detail',
    routePath: '/knowledge',
    label: '知识库详情',
    requiredPermissions: ['workspace.chat'],
    suggestedRole: '门店主管或老板',
    allowedQueryKeys: ['kbId', 'tab', 'subView'],
  },
  knowledge_platform: {
    pageKey: 'knowledge_platform',
    routePath: '/knowledge',
    label: '官方行业知识库',
    requiredPermissions: ['kb.manage'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['kbId', 'tab'],
  },
  approvals_pending: {
    pageKey: 'approvals_pending',
    routePath: '/approvals',
    label: '待处理审批',
    requiredPermissions: ['workspace.chat'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'status', 'approvalId'],
  },
  approvals_all: {
    pageKey: 'approvals_all',
    routePath: '/approvals',
    label: '全部审批记录',
    requiredPermissions: ['workspace.chat'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'status', 'approvalId'],
  },
  agents_team: {
    pageKey: 'agents_team',
    routePath: '/agents',
    label: '数字员工团队',
    requiredPermissions: ['workspace.chat'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'openId'],
  },
  agents_skills: {
    pageKey: 'agents_skills',
    routePath: '/agents',
    label: '技能库',
    requiredPermissions: ['agent.config.manage'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'openId'],
  },
  agents_connectors: {
    pageKey: 'agents_connectors',
    routePath: '/agents',
    label: '连接器配置',
    requiredPermissions: ['connector.manage'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'openId'],
  },
  settings_stores: {
    pageKey: 'settings_stores',
    routePath: '/settings/stores',
    label: '门店管理',
    requiredPermissions: ['store.manage'],
    suggestedRole: '老板',
    allowedQueryKeys: [],
  },
  settings_team: {
    pageKey: 'settings_team',
    routePath: '/settings/team',
    label: '成员与权限',
    requiredPermissions: ['team.manage'],
    suggestedRole: '老板',
    allowedQueryKeys: [],
  },
  settings_compliance: {
    pageKey: 'settings_compliance',
    routePath: '/legal',
    label: '法务合规 · 词库与红线',
    requiredPermissions: ['compliance.manage', 'legal.marketing.audit'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab'],
  },
  settings_billing: {
    pageKey: 'settings_billing',
    routePath: '/settings/billing',
    label: '订阅与积分账单',
    requiredPermissions: ['billing.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: [],
  },
  settings_desktop: {
    pageKey: 'settings_desktop',
    routePath: '/settings/desktop',
    label: '桌面端执行器',
    requiredPermissions: [],
    suggestedRole: '店长或老板',
    allowedQueryKeys: [],
  },
  crm_leads: {
    pageKey: 'crm_leads',
    routePath: '/crm',
    label: '线索中心',
    requiredPermissions: ['lead.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['leadId', 'status', 'viewFilter'],
  },
  assets_library: {
    pageKey:'assets_library',routePath:'/assets',label:'素材库',requiredPermissions:['workspace.chat'],
    suggestedRole:'店长或老板',allowedQueryKeys:['tab','view','assetId','anchorSlot'],
  },
  assets_anchors: {
    pageKey:'assets_anchors',routePath:'/assets',label:'品牌视觉锚点',requiredPermissions:['workspace.chat'],
    suggestedRole:'店长或老板',allowedQueryKeys:['tab','view','assetId','anchorSlot'],
  },
  growth_geo: {
    pageKey: 'growth_geo',
    routePath: '/geo',
    label: 'AI 搜索获客',
    requiredPermissions: ['lead.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'keywordId', 'anchorPageId'],
  },
  viral_center: {
    pageKey: 'viral_center',
    routePath: '/viral',
    label: '追爆中心',
    requiredPermissions: ['content.generate'],
    suggestedRole: '运营、店长或老板',
    allowedQueryKeys: ['tab', 'taskId', 'radarId'],
  },
  viral_task_detail: {
    pageKey: 'viral_task_detail',
    routePath: '/viral',
    label: '追爆任务详情',
    requiredPermissions: ['content.generate'],
    suggestedRole: '运营、店长或老板',
    allowedQueryKeys: ['tab', 'taskId'],
  },
  viral_roi: {
    pageKey: 'viral_roi',
    routePath: '/viral',
    label: '追爆效果与 ROI',
    requiredPermissions: ['content.generate'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'workId'],
  },
  scrm_hosting: {
    pageKey: 'scrm_hosting',
    routePath: '/scrm',
    label: '私域实时托管',
    requiredPermissions: ['lead.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'sessionId'],
  },
  scrm_codes: {
    pageKey: 'scrm_codes',
    routePath: '/scrm',
    label: '活码与客服入口',
    requiredPermissions: ['lead.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab'],
  },
  scrm_settings: {
    pageKey: 'scrm_settings',
    routePath: '/scrm',
    label: '企微接入与接待规则',
    requiredPermissions: ['lead.view'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab'],
  },
  legal_contracts: {
    pageKey: 'legal_contracts',
    routePath: '/legal',
    label: '法务合规 · 合同审查与比对',
    requiredPermissions: ['legal.contract.review'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab', 'subTab', 'reviewId', 'diffId', 'checkId'],
  },
  legal_marketing: {
    pageKey: 'legal_marketing',
    routePath: '/legal',
    label: '法务合规 · 营销合规留痕',
    requiredPermissions: ['legal.marketing.audit'],
    suggestedRole: '运营、店长或老板',
    allowedQueryKeys: ['tab', 'auditId'],
  },
  legal_rules: {
    pageKey: 'legal_rules',
    routePath: '/legal',
    label: '法务合规 · 词库与红线',
    requiredPermissions: ['compliance.manage', 'legal.marketing.audit'],
    suggestedRole: '店长或老板',
    allowedQueryKeys: ['tab'],
  },
};

/** 预设页面对应的默认固定 query（确保不同逻辑键落位到正确子视图） */
const DEFAULT_PAGE_QUERY: Partial<Record<MerchantDeepLinkPageKey, Readonly<Record<string, string>>>> = {
  knowledge_platform: { tab: 'platform' },
  assets_anchors: { view:'anchors' },
  approvals_pending: { tab: 'pending', status: 'PENDING' },
  approvals_all: { tab: 'all' },
  agents_team: { tab: 'agents' },
  agents_skills: { tab: 'skills' },
  agents_connectors: { tab: 'connectors' },
  viral_task_detail: { tab: 'tasks' },
  viral_roi: { tab: 'roi' },
  scrm_hosting: { tab: 'hosting' },
  scrm_codes: { tab: 'codes' },
  scrm_settings: { tab: 'settings' },
  settings_compliance: { tab: 'rules' },
  legal_contracts: { tab: 'contracts' },
  legal_marketing: { tab: 'marketing' },
  legal_rules: { tab: 'rules' },
};

/**
 * 构造受白名单保护的商家端站内深链路径。
 * 仅保留该页面声明的 allowedQueryKeys，过滤控制字符与超长值，并经 isAllowedMerchantPath 终验。
 */
export function buildMerchantDeepLink(
  pageKey: MerchantDeepLinkPageKey,
  query?: Readonly<Record<string, string | undefined>>,
): string {
  const entry = MERCHANT_DEEP_LINK_REGISTRY[pageKey];
  const allowedSet = new Set(entry.allowedQueryKeys);
  const merged: Record<string, string> = { ...(DEFAULT_PAGE_QUERY[pageKey] ?? {}) };

  if (query) {
    for (const [k, rawVal] of Object.entries(query)) {
      if (!allowedSet.has(k) || typeof rawVal !== 'string') continue;
      const trimmed = rawVal.trim();
      if (!trimmed || trimmed.length > 128 || /[\r\n\0]/.test(trimmed)) continue;
      merged[k] = trimmed;
    }
  }

  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(merged)) {
    params.set(k, v);
  }
  const qs = params.toString();
  const fullPath = qs ? `${entry.routePath}?${qs}` : entry.routePath;
  if (!isAllowedMerchantPath(fullPath)) {
    throw new Error(`Invalid merchant deep link path generated for ${pageKey}`);
  }
  return fullPath;
}
