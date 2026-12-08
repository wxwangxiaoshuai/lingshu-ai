import type {
  ComplianceAiScene,
  ComplianceChannel,
  ComplianceDecision,
  ComplianceDictLayer,
  ComplianceMatchMode,
  ComplianceRewriteMode,
  ComplianceRewriteProvider,
  ComplianceSeverity,
  PlatformComplianceDictLayer,
  RewriteCandidateSource,
  RewriteCandidateStatus,
  TenantComplianceDictLayer,
} from './compliance.js';

/**
 * 全域合规中文展示映射与法定说明常量（SSOT）
 * 供管理端 /compliance 与商家端 /settings/compliance 双向复用
 */

export const PLATFORM_DICT_LAYER_LABELS: Readonly<Record<PlatformComplianceDictLayer, string>> = {
  PLATFORM_BASE: '基础广告法',
  PLATFORM_INDUSTRY: '行业词库',
  PLATFORM_CHANNEL: '渠道词库',
};

export const TENANT_DICT_LAYER_LABELS: Readonly<Record<TenantComplianceDictLayer, string>> = {
  TENANT_BLACKLIST: '企业黑名单',
  TENANT_WHITELIST: '持证白名单',
};

export const COMPLIANCE_DICT_LAYER_LABELS: Readonly<Record<ComplianceDictLayer, string>> = {
  ...PLATFORM_DICT_LAYER_LABELS,
  ...TENANT_DICT_LAYER_LABELS,
};

export const COMPLIANCE_MATCH_MODE_LABELS: Readonly<Record<ComplianceMatchMode, string>> = {
  CONTAINS: '包含匹配',
  WORD_BOUNDARY: '整词边界',
};

export const COMPLIANCE_SEVERITY_LABELS: Readonly<Record<ComplianceSeverity, string>> = {
  BLOCK: '强制拦截',
  WARN: '风险预警',
};

export const COMPLIANCE_DECISION_LABELS: Readonly<Record<ComplianceDecision, string>> = {
  PASS: '检测通过',
  WARN: '存在预警',
  BLOCK: '已拦截',
};

export const COMPLIANCE_CHANNEL_LABELS: Readonly<Record<ComplianceChannel, string>> = {
  GENERAL: '通用渠道',
  XIAOHONGSHU: '小红书',
  DOUYIN: '抖音',
  WECHAT_MOMENTS: '微信朋友圈',
  WECHAT_PRIVATE: '企微私域',
  OUTBOUND_CALL: 'AI 外呼',
};

export const COMPLIANCE_AI_SCENE_LABELS: Readonly<Record<ComplianceAiScene, string>> = {
  public_publish: '公开发布',
  outbound_call: 'AI 外呼',
  private_assist: '私域辅助',
  internal_draft: '内部草稿',
};

export const REWRITE_CANDIDATE_STATUS_LABELS: Readonly<Record<RewriteCandidateStatus, string>> = {
  CANDIDATE: '待审批',
  ACTIVE: '已晋升',
  REJECTED: '已驳回',
  ARCHIVED: '已归档',
};

export const REWRITE_CANDIDATE_SOURCE_LABELS: Readonly<Record<RewriteCandidateSource, string>> = {
  LLM_EVOLVED: 'AI 进化',
  ADMIN_CURATED: '运营维护',
  MERCHANT_EDITED: '商家编辑',
};

export const COMPLIANCE_REWRITE_PROVIDER_LABELS: Readonly<
  Record<ComplianceRewriteProvider, string>
> = {
  none: '无需改写',
  rule_static: '静态规则',
  llm: 'AI 改写',
  hybrid: '混合改写',
};

export const COMPLIANCE_REWRITE_MODE_LABELS: Readonly<Record<ComplianceRewriteMode, string>> = {
  auto: '自动改写（静态优先）',
  full_polish: '全文深度润色',
};

/** 将一天内的分钟数（0–1439）格式化为东八区 HH:mm */
export function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export interface AiDisclosurePolicyTier {
  readonly scene: ComplianceAiScene;
  readonly label: string;
  readonly requirement: string;
  readonly tone: 'red' | 'orange' | 'blue' | 'gray';
  readonly description: string;
  readonly standardNotice: string | null;
}

/** 平台统一 AI 标识分级法定规范（商家端只读展示，不可关闭） */
export const AI_DISCLOSURE_POLICY_TIERS: readonly AiDisclosurePolicyTier[] = [
  {
    scene: 'outbound_call',
    label: 'AI 外呼',
    requirement: '强制开场声明',
    tone: 'red',
    description: '发起外呼通话时必须在开场白明确告知对方为 AI 智能助手，未声明将被闸门拦截。',
    standardNotice: '您好，我是智能客服助手，本次通话由 AI 辅助为您服务。',
  },
  {
    scene: 'public_publish',
    label: '公开发布',
    requirement: '强制附带标识',
    tone: 'orange',
    description: '发布至小红书、抖音、朋友圈等公开内容平台时，须附带 AI 辅助生成标识。',
    standardNotice: '内容由 AI 辅助生成，请以门店实际服务为准。',
  },
  {
    scene: 'private_assist',
    label: '私域辅助',
    requirement: '建议轻提示',
    tone: 'blue',
    description: '企微私域一对一沟通辅助回复场景建议保留人工复核与轻提示，不强制拦截。',
    standardNotice: null,
  },
  {
    scene: 'internal_draft',
    label: '内部草稿',
    requirement: '免标识',
    tone: 'gray',
    description: '仅限团队内部预览、编辑与审校的草稿内容免除对外 AI 标识要求。',
    standardNotice: null,
  },
] as const;
