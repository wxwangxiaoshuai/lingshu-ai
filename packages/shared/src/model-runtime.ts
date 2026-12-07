import { z } from 'zod';

/**
 * 灵枢 AI 模型执行底座与模型网关共享契约（SSOT）
 * 所有协议、能力标签、路由策略、调用目标与管理端 DTO 均在此统一定义
 */

export const MODEL_WIRE_PROTOCOLS = [
  'openai_responses',
  'openai_chat',
  'anthropic_messages',
  'google_gemini',
] as const;
export const ModelWireProtocolSchema = z.enum(MODEL_WIRE_PROTOCOLS);
export type ModelWireProtocol = z.infer<typeof ModelWireProtocolSchema>;

export const MODEL_PROVIDER_PRESETS = [
  'deepseek',
  'aliyun_bailian',
  'volcengine_ark',
  'moonshot_kimi',
  'zhipu_glm',
  'custom',
] as const;
export const ModelProviderPresetSchema = z.enum(MODEL_PROVIDER_PRESETS);
export type ModelProviderPreset = z.infer<typeof ModelProviderPresetSchema>;

export const MODEL_CAPABILITIES = [
  'chat',
  'reasoning',
  'vision',
  'tool_use',
  'structured',
  'logprobs',
] as const;
export const ModelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

export const MODEL_ENTITY_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const ModelEntityStatusSchema = z.enum(MODEL_ENTITY_STATUSES);
export type ModelEntityStatus = z.infer<typeof ModelEntityStatusSchema>;

export const RoutingProfileTypeSchema = z.enum(['system', 'custom']);
export type RoutingProfileType = z.infer<typeof RoutingProfileTypeSchema>;

export const RoutingModeSchema = z.enum(['fixed', 'auto_tier']);
export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export const ModelComplexityTierSchema = z.enum(['fast', 'pro']);
export type ModelComplexityTier = z.infer<typeof ModelComplexityTierSchema>;

export const ModelResourcePoolSchema = z.enum(['standard', 'priority', 'platform']);
export type ModelResourcePool = z.infer<typeof ModelResourcePoolSchema>;

export const CircuitBreakerStateSchema = z.enum(['closed', 'open', 'half_open']);
export type CircuitBreakerState = z.infer<typeof CircuitBreakerStateSchema>;

export const ModelCallModeSchema = z.enum(['profile', 'model']);
export type ModelCallMode = z.infer<typeof ModelCallModeSchema>;

export const ModelBillingModeSchema = z.enum(['CREDIT_HOLD_COMMIT', 'COST_ONLY']);
export type ModelBillingMode = z.infer<typeof ModelBillingModeSchema>;

export const ModelInvocationStatusSchema = z.enum(['SUCCEEDED', 'FAILED', 'ABORTED']);
export type ModelInvocationStatus = z.infer<typeof ModelInvocationStatusSchema>;

export const JsonRepairLevelSchema = z.enum(['NONE', 'L1', 'L2', 'L3', 'FAILED']);
export type JsonRepairLevel = z.infer<typeof JsonRepairLevelSchema>;

export const TierDecisionSourceSchema = z.enum([
  'fixed',
  'direct_model',
  'explicit_hint',
  'rule_engine',
  'custom_router',
  'tier_escalation',
]);
export type TierDecisionSource = z.infer<typeof TierDecisionSourceSchema>;

/** BR-01：providerCode / modelSlug 仅限小写字母、数字、下划线、连字符；modelKey 总长 <= 64（对齐 985 METER_KEY_PATTERN） */
export const MODEL_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MODEL_KEY_PATTERN = /^llm\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

/** 将厂商原始模型名规范化为合法的 modelSlug */
export function sanitizeModelSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
}

/** 按 1:1 契约构造不可变 modelKey（同时作为 985 meterKey） */
export function buildModelKey(providerCode: string, modelSlug: string): string {
  const key = `llm.${providerCode}.${modelSlug}`;
  if (key.length > 64 || !MODEL_KEY_PATTERN.test(key)) {
    throw new RangeError(`modelKey "${key}" 不符合 llm.<providerCode>.<modelSlug> 且 <= 64 字符规范`);
  }
  return key;
}

/** 2 档智能分级确定性规则配置 */
export const AutoTierRulesSchema = z.object({
  inputCharThreshold: z.number().int().min(200).max(200_000).default(4000),
  upgradeOnVision: z.boolean().default(true),
  upgradeOnToolsMinCount: z.number().int().min(1).max(32).default(3),
  upgradeOnReasoning: z.boolean().default(true),
});
export type AutoTierRules = z.infer<typeof AutoTierRulesSchema>;

export const DEFAULT_AUTO_TIER_RULES: AutoTierRules = {
  inputCharThreshold: 4000,
  upgradeOnVision: true,
  upgradeOnToolsMinCount: 3,
  upgradeOnReasoning: true,
};

/** 互斥调用目标：按路由策略 或 指定具体模型 */
export const ModelTargetSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('profile'),
    profileKey: z.string().trim().min(1).max(64),
    complexityHint: ModelComplexityTierSchema.optional(),
  }),
  z.object({
    mode: z.literal('model'),
    modelKey: z.string().regex(MODEL_KEY_PATTERN, 'modelKey 格式必须为 llm.<providerCode>.<modelSlug>'),
    fallbackModelKeys: z.array(z.string().regex(MODEL_KEY_PATTERN)).max(4).optional(),
  }),
]);
export type ModelTarget = z.infer<typeof ModelTargetSchema>;

/** 4 条系统内置路由策略键（代码常量绑定，运营台禁止删除） */
export const SYSTEM_ROUTING_PROFILE_KEYS = {
  COMPLIANCE_REWRITE: 'compliance.rewrite',
  COMPLIANCE_SEMANTIC_REVIEW: 'compliance.semantic_review',
  COMPLIANCE_CANDIDATE_SCORER: 'compliance.candidate_scorer',
  CHAT_GENERAL: 'chat.general',
} as const;

export type SystemRoutingProfileKey =
  (typeof SYSTEM_ROUTING_PROFILE_KEYS)[keyof typeof SYSTEM_ROUTING_PROFILE_KEYS];

/** 观测回退尝试轨单项 */
export interface ModelAttemptTrace {
  readonly attempt: number;
  readonly modelKey: string;
  readonly protocol?: ModelWireProtocol;
  readonly status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED_UNPRICED' | 'SKIPPED_CIRCUIT_OPEN';
  readonly latencyMs?: number;
  readonly errorCode?: string;
  readonly reason?: string;
}

/** 4 大协议中文展示名 */
export const MODEL_PROTOCOL_LABELS: Record<ModelWireProtocol, string> = {
  openai_responses: 'OpenAI Responses',
  openai_chat: 'OpenAI 兼容对话',
  anthropic_messages: 'Anthropic Messages',
  google_gemini: 'Google Gemini',
};

/** 6 类供应商预设中文展示名 */
export const MODEL_PROVIDER_PRESET_LABELS: Record<ModelProviderPreset, string> = {
  deepseek: 'DeepSeek 官方',
  aliyun_bailian: '阿里云百炼',
  volcengine_ark: '火山方舟',
  moonshot_kimi: '月之暗面 Kimi',
  zhipu_glm: '智谱 GLM',
  custom: '自定义接入',
};

/** 能力标签中文展示名 */
export const MODEL_CAPABILITY_LABELS: Record<ModelCapability, string> = {
  chat: '文本对话',
  reasoning: '深度思考',
  vision: '视觉理解',
  tool_use: '工具调用',
  structured: '结构化输出',
  logprobs: '置信度校准',
};
