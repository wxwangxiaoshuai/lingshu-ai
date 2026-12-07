import { z } from 'zod';
import type { PlanCode } from './enums.js';

/**
 * 灵枢 AI 模型执行底座与模型网关共享契约（SSOT）
 * 所有协议、能力标签、模型主类型 Manifest、路由策略、调用目标与中文展示名均在此统一定义
 */

export const MODEL_WIRE_PROTOCOLS = [
  // 对话与多模态
  'openai_chat',
  'openai_responses',
  'anthropic_messages',
  'google_gemini',
  // 向量检索
  'embedding_openai',
  'embedding_gemini',
  // 检索重排
  'rerank_standard',
  'dashscope_rerank',
  // 文档解析
  'ocr_zhipu_layout',
  'ocr_paddle',
  'ocr_cloud_aliyun',
  // 内容安全审核
  'moderation_standard',
  'moderation_aliyun',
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
  // 978 新增 4 类能力
  'embedding',
  'rerank',
  'ocr',
  'moderation',
] as const;
export const ModelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

export const MODEL_TYPES = ['llm', 'embedding', 'rerank', 'ocr', 'moderation'] as const;
export const ModelTypeSchema = z.enum(MODEL_TYPES);
export type ModelType = z.infer<typeof ModelTypeSchema>;

export const MODEL_KEY_PREFIXES = ['llm', 'emb', 'rerank', 'ocr', 'mod'] as const;
export type ModelKeyPrefix = (typeof MODEL_KEY_PREFIXES)[number];

/** BR-01：模型主类型与 model_key 前缀 1:1 确定性映射（创建后只读） */
export const MODEL_TYPE_TO_KEY_PREFIX: Record<ModelType, ModelKeyPrefix> = {
  llm: 'llm',
  embedding: 'emb',
  rerank: 'rerank',
  ocr: 'ocr',
  moderation: 'mod',
};

export const MODEL_ENTITY_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const ModelEntityStatusSchema = z.enum(MODEL_ENTITY_STATUSES);
export type ModelEntityStatus = z.infer<typeof ModelEntityStatusSchema>;

export const RoutingProfileTypeSchema = z.enum(['system', 'custom']);
export type RoutingProfileType = z.infer<typeof RoutingProfileTypeSchema>;

export const RoutingModeSchema = z.enum(['fixed', 'auto_tier']);
export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export const ModelComplexityTierSchema = z.enum(['fast', 'pro']);
export type ModelComplexityTier = z.infer<typeof ModelComplexityTierSchema>;

export const ModelResourcePoolSchema = z.enum(['standard', 'priority', 'platform', 'kb_ingest']);
export type ModelResourcePool = z.infer<typeof ModelResourcePoolSchema>;

export const CircuitBreakerStateSchema = z.enum(['closed', 'open', 'half_open']);
export type CircuitBreakerState = z.infer<typeof CircuitBreakerStateSchema>;

export const ModelCallModeSchema = z.enum(['profile', 'model']);
export type ModelCallMode = z.infer<typeof ModelCallModeSchema>;

export const ModelBillingModeSchema = z.enum([
  'CREDIT_HOLD_COMMIT',
  'COST_ONLY',
  'AGGREGATED_SUB_CALL',
]);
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
export const MODEL_KEY_PATTERN = /^(?:llm|emb|rerank|ocr|mod)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

/** 将厂商原始模型名规范化为合法的 modelSlug */
export function sanitizeModelSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
}

/** 仅在厂商模型自动发现（discoverVendorModels）阶段用于按能力推断建议 modelType */
export function inferModelTypeFromCapabilities(capabilities: readonly ModelCapability[]): ModelType {
  if (capabilities.includes('chat') || capabilities.includes('vision') || capabilities.includes('reasoning')) {
    return 'llm';
  }
  if (capabilities.includes('embedding')) return 'embedding';
  if (capabilities.includes('rerank')) return 'rerank';
  if (capabilities.includes('ocr')) return 'ocr';
  if (capabilities.includes('moderation')) return 'moderation';
  return 'llm';
}

/**
 * 按 1:1 契约构造不可变 modelKey（同时作为 985 meterKey）
 * 第三参接受 ModelType（推荐）或直接传 ModelKeyPrefix，缺省为 'llm'
 */
export function buildModelKey(
  providerCode: string,
  modelSlug: string,
  modelTypeOrPrefix: ModelType | ModelKeyPrefix = 'llm',
): string {
  const prefix: ModelKeyPrefix =
    modelTypeOrPrefix in MODEL_TYPE_TO_KEY_PREFIX
      ? MODEL_TYPE_TO_KEY_PREFIX[modelTypeOrPrefix as ModelType]
      : (modelTypeOrPrefix as ModelKeyPrefix);
  const key = `${prefix}.${providerCode}.${modelSlug}`;
  if (key.length > 64 || !MODEL_KEY_PATTERN.test(key)) {
    throw new RangeError(`modelKey "${key}" 不符合 <prefix>.<providerCode>.<modelSlug> 且 <= 64 字符规范`);
  }
  return key;
}

/** 各模型类型专属 config_json 强校验 Schema（存入 model_assets.config_json） */
export const LlmModelConfigSchema = z
  .object({
    contextWindowTokens: z.number().int().min(1024).max(10_000_000).default(128_000),
    maxOutputTokens: z.number().int().min(64).max(1_000_000).default(8_192),
  })
  .strict()
  .refine((v) => v.maxOutputTokens <= v.contextWindowTokens, {
    message: '单次最大输出 Token 不能大于上下文窗口',
    path: ['maxOutputTokens'],
  });

export const EmbeddingModelConfigSchema = z
  .object({
    defaultDimensions: z.number().int().min(64).max(8192).default(1024),
    supportedDimensions: z.array(z.number().int().min(64).max(8192)).min(1).max(16).default([1024]),
    maxBatchSize: z.number().int().min(1).max(256).default(32),
    /** 向量空间家族标识（同开源模型多渠道托管时显式对齐，缺省退回 providerModelId） */
    embeddingFamily: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine((v) => v.supportedDimensions.includes(v.defaultDimensions), {
    message: '支持维度列表必须包含默认向量维度',
    path: ['supportedDimensions'],
  });

export const RerankModelConfigSchema = z
  .object({
    maxDocumentsPerCall: z.number().int().min(1).max(1000).default(100),
  })
  .strict();

export const OcrModelConfigSchema = z
  .object({
    supportedMimeTypes: z
      .array(z.string().trim().min(3).max(64))
      .min(1)
      .max(16)
      .default(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
    maxPagesPerCall: z.number().int().min(1).max(200).default(20),
    maxFileSizeBytes: z.number().int().min(1024).max(50 * 1024 * 1024).default(10 * 1024 * 1024),
  })
  .strict();

export const ModerationModelConfigSchema = z
  .object({
    supportedModalities: z.array(z.enum(['text', 'image'])).min(1).max(2).default(['text', 'image']),
  })
  .strict();

export type LlmModelConfig = z.infer<typeof LlmModelConfigSchema>;
export type EmbeddingModelConfig = z.infer<typeof EmbeddingModelConfigSchema>;
export type RerankModelConfig = z.infer<typeof RerankModelConfigSchema>;
export type OcrModelConfig = z.infer<typeof OcrModelConfigSchema>;
export type ModerationModelConfig = z.infer<typeof ModerationModelConfigSchema>;
export type ModelConfigJson =
  | LlmModelConfig
  | EmbeddingModelConfig
  | RerankModelConfig
  | OcrModelConfig
  | ModerationModelConfig;

export const MODEL_CONFIG_SCHEMAS: Record<ModelType, z.ZodType<ModelConfigJson, z.ZodTypeDef, unknown>> = {
  llm: LlmModelConfigSchema,
  embedding: EmbeddingModelConfigSchema,
  rerank: RerankModelConfigSchema,
  ocr: OcrModelConfigSchema,
  moderation: ModerationModelConfigSchema,
};

/** 后端唯一校验入口：按 modelType 解析并补齐 config_json 默认值 */
export function parseModelConfigByType(modelType: ModelType, raw: unknown): ModelConfigJson {
  return MODEL_CONFIG_SCHEMAS[modelType].parse(raw ?? {});
}

/** 轻量声明式模型配置清单（Manifest）：前后端唯一真源，驱动表单渲染、默认能力与计价推荐 */
export interface ModelConfigFieldManifest {
  readonly key: string;
  readonly label: string;
  readonly widget: 'number' | 'text' | 'select' | 'number_list' | 'string_list';
  readonly required?: boolean;
  readonly defaultValue?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly placeholder?: string;
  readonly helpText?: string;
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}

/** 根据 meterKey 前缀（<prefix>.<provider>.<slug>）反推模型主类型，供定价抽屉在 /billing 入口自适应 */
export function inferModelTypeFromMeterKey(meterKey: string): ModelType {
  const prefix = meterKey.trim().split('.')[0];
  if (prefix === 'emb') return 'embedding';
  if (prefix === 'rerank') return 'rerank';
  if (prefix === 'ocr') return 'ocr';
  if (prefix === 'mod') return 'moderation';
  return 'llm';
}

export interface ModelTypeManifest {
  readonly type: ModelType;
  readonly label: string;
  readonly keyPrefix: ModelKeyPrefix;
  readonly defaultCapabilities: readonly ModelCapability[];
  readonly allowedCapabilities: readonly ModelCapability[];
  readonly recommendedMeterMode: 'LLM_TOKEN' | 'FLAT_UNIT';
  readonly recommendedUnitName: string;
  /** 按词元计费时是否产生输出 Token（embedding / rerank 仅输入 Token） */
  readonly hasOutputTokens: boolean;
  /** 按词元计费时是否支持 Prompt 缓存四维成本（仅 llm 支持） */
  readonly supportsPromptCache: boolean;
  readonly fields: readonly ModelConfigFieldManifest[];
}

export const MODEL_TYPE_MANIFEST: Record<ModelType, ModelTypeManifest> = {
  llm: {
    type: 'llm',
    label: '对话与多模态',
    keyPrefix: 'llm',
    defaultCapabilities: ['chat', 'structured'],
    allowedCapabilities: ['chat', 'reasoning', 'vision', 'tool_use', 'structured', 'logprobs', 'ocr', 'moderation'],
    recommendedMeterMode: 'LLM_TOKEN',
    recommendedUnitName: '百万词元',
    hasOutputTokens: true,
    supportsPromptCache: true,
    fields: [
      { key: 'contextWindowTokens', label: '上下文窗口（Token）', widget: 'number', required: true, defaultValue: 128_000, min: 1024, max: 10_000_000 },
      { key: 'maxOutputTokens', label: '单次最大输出（Token）', widget: 'number', required: true, defaultValue: 8_192, min: 64, max: 1_000_000 },
    ],
  },
  embedding: {
    type: 'embedding',
    label: '向量检索',
    keyPrefix: 'emb',
    defaultCapabilities: ['embedding'],
    allowedCapabilities: ['embedding'],
    recommendedMeterMode: 'LLM_TOKEN',
    recommendedUnitName: '百万词元',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'defaultDimensions', label: '默认向量维度', widget: 'number', required: true, defaultValue: 1024, min: 64, max: 8192 },
      { key: 'supportedDimensions', label: '支持维度列表', widget: 'number_list', required: true, defaultValue: [1024], placeholder: '如 1024, 1536…' },
      { key: 'maxBatchSize', label: '单批最大条数', widget: 'number', required: true, defaultValue: 32, min: 1, max: 256 },
      { key: 'embeddingFamily', label: '向量家族标识（可选）', widget: 'text', placeholder: '同开源模型多渠道容灾时填写，如 bge-m3…' },
    ],
  },
  rerank: {
    type: 'rerank',
    label: '结果重排',
    keyPrefix: 'rerank',
    defaultCapabilities: ['rerank'],
    allowedCapabilities: ['rerank'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '次',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'maxDocumentsPerCall', label: '单次最大候选文档数', widget: 'number', required: true, defaultValue: 100, min: 1, max: 1000 },
    ],
  },
  ocr: {
    type: 'ocr',
    label: '文档解析',
    keyPrefix: 'ocr',
    defaultCapabilities: ['ocr'],
    allowedCapabilities: ['ocr'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '页',
    hasOutputTokens: true,
    supportsPromptCache: false,
    fields: [
      { key: 'maxPagesPerCall', label: '单次最大解析页数', widget: 'number', required: true, defaultValue: 20, min: 1, max: 200 },
      { key: 'supportedMimeTypes', label: '支持文件格式', widget: 'string_list', required: true, defaultValue: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] },
    ],
  },
  moderation: {
    type: 'moderation',
    label: '内容审核',
    keyPrefix: 'mod',
    defaultCapabilities: ['moderation'],
    allowedCapabilities: ['moderation'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '张',
    hasOutputTokens: true,
    supportsPromptCache: false,
    fields: [
      { key: 'supportedModalities', label: '支持审核模态', widget: 'string_list', required: true, defaultValue: ['text', 'image'] },
    ],
  },
};

/** 渠道服务类型（与 ModelType 1:1 对齐，后续新增文生图/视频/语音按同范式扩展） */
export type ProviderServiceType = ModelType;

export interface ProtocolManifestSpec {
  readonly protocol: ModelWireProtocol;
  /** 归属渠道服务类型（1:1 映射 ModelType，决定可挂载模型类型与计费形态） */
  readonly serviceType: ProviderServiceType;
  readonly groupLabel: string;
  /** 简洁单行展示名（≤10 字，禁止在协议下拉框塞入厂商括号或路径导致换行） */
  readonly label: string;
  /** 协议兼容性与报文说明（用于表单问号悬浮提示） */
  readonly description: string;
  /** 该通信协议下允许注册的模型主类型（严格 1:1 单类型，零歧义） */
  readonly allowedModelTypes: readonly [ModelType];
  /** 内网私有化服务允许不填 API Key */
  readonly allowEmptyApiKey: boolean;
  /** 是否支持标准 GET /models 自动拉取模型列表 */
  readonly supportsDiscovery: boolean;
  readonly baseUrlPlaceholder: string;
}

/** 渠道协议清单（SSOT）：按 5 大服务类型严格 1:1 划分，单行短名，选择清晰且与计费规则天然对齐 */
export const MODEL_PROTOCOL_MANIFEST: Record<ModelWireProtocol, ProtocolManifestSpec> = {
  openai_chat: {
    protocol: 'openai_chat',
    serviceType: 'llm',
    groupLabel: '对话与多模态',
    label: 'OpenAI 兼容',
    description: '标准 Chat Completions 协议，兼容 DeepSeek、百炼、方舟、Kimi、智谱及自建 vLLM/Ollama。',
    allowedModelTypes: ['llm'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  openai_responses: {
    protocol: 'openai_responses',
    serviceType: 'llm',
    groupLabel: '对话与多模态',
    label: 'OpenAI Responses',
    description: 'OpenAI 新一代 Responses 对话与推理协议。',
    allowedModelTypes: ['llm'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  anthropic_messages: {
    protocol: 'anthropic_messages',
    serviceType: 'llm',
    groupLabel: '对话与多模态',
    label: 'Anthropic Messages',
    description: 'Anthropic Claude 原生 Messages 协议，支持 Prompt 缓存控制。',
    allowedModelTypes: ['llm'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com…',
  },
  google_gemini: {
    protocol: 'google_gemini',
    serviceType: 'llm',
    groupLabel: '对话与多模态',
    label: 'Google Gemini',
    description: 'Google Gemini 原生多模态对话协议。',
    allowedModelTypes: ['llm'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1beta…',
  },
  embedding_openai: {
    protocol: 'embedding_openai',
    serviceType: 'embedding',
    groupLabel: '向量检索',
    label: 'OpenAI 兼容',
    description: '标准 /embeddings 向量接口，兼容智谱、百炼、方舟、OpenAI 及私有化 TEI/vLLM/Ollama。',
    allowedModelTypes: ['embedding'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  embedding_gemini: {
    protocol: 'embedding_gemini',
    serviceType: 'embedding',
    groupLabel: '向量检索',
    label: 'Google Gemini',
    description: 'Google Gemini 批量向量接口（batchEmbedContents）。',
    allowedModelTypes: ['embedding'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1beta…',
  },
  rerank_standard: {
    protocol: 'rerank_standard',
    serviceType: 'rerank',
    groupLabel: '检索重排',
    label: '标准重排协议',
    description: '业内通用 /rerank 接口，兼容 Cohere、Jina、硅基流动及私有化 BGE-Reranker。',
    allowedModelTypes: ['rerank'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://rerank.example.com/v1…',
  },
  dashscope_rerank: {
    protocol: 'dashscope_rerank',
    serviceType: 'rerank',
    groupLabel: '检索重排',
    label: '百炼重排协议',
    description: '阿里云百炼 text-rerank 专用重排接口。',
    allowedModelTypes: ['rerank'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://rerank.example.com/api/v1…',
  },
  ocr_zhipu_layout: {
    protocol: 'ocr_zhipu_layout',
    serviceType: 'ocr',
    groupLabel: '文档解析',
    label: '智谱版面解析',
    description: '智谱 GLM-OCR 专用版面解析接口（/layout_parsing），支持图片与 PDF 转 Markdown。',
    allowedModelTypes: ['ocr'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://ocr.example.com/api/paas/v4…',
  },
  ocr_paddle: {
    protocol: 'ocr_paddle',
    serviceType: 'ocr',
    groupLabel: '文档解析',
    label: 'PaddleOCR 协议',
    description: '私有化部署 PaddleOCR / PP-StructureV3 版面解析接口（/layout-parsing），支持内网免密。',
    allowedModelTypes: ['ocr'],
    allowEmptyApiKey: true,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'http://127.0.0.1:8080…',
  },
  ocr_cloud_aliyun: {
    protocol: 'ocr_cloud_aliyun',
    serviceType: 'ocr',
    groupLabel: '文档解析',
    label: '阿里云文档解析',
    description: '阿里云商业文档解析 HTTP 接口。',
    allowedModelTypes: ['ocr'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://ocr.example.com/api/v1…',
  },
  moderation_standard: {
    protocol: 'moderation_standard',
    serviceType: 'moderation',
    groupLabel: '内容安全审核',
    label: '标准审核协议',
    description: 'OpenAI 兼容 /moderations 内容安全审核接口，亦可用于自建审核网关。',
    allowedModelTypes: ['moderation'],
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  moderation_aliyun: {
    protocol: 'moderation_aliyun',
    serviceType: 'moderation',
    groupLabel: '内容安全审核',
    label: '阿里云内容安全',
    description: '阿里云内容安全（增强版）商业审核接口。',
    allowedModelTypes: ['moderation'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://safety.example.com/api…',
  },
};

/** 按渠道服务类型列出对应的可选协议（供新增/编辑渠道二级联动） */
export function getProtocolsByServiceType(serviceType: ProviderServiceType): ModelWireProtocol[] {
  return MODEL_WIRE_PROTOCOLS.filter((p) => MODEL_PROTOCOL_MANIFEST[p].serviceType === serviceType);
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

/** kb_ingest 等资源池按订阅套餐分档并发覆写表 */
export const PlanConcurrencyMapSchema = z
  .object({
    TRIAL: z.number().int().min(1).max(100).optional(),
    LITE: z.number().int().min(1).max(100).optional(),
    PRO: z.number().int().min(1).max(100).optional(),
    ENTERPRISE: z.number().int().min(1).max(100).optional(),
  })
  .strict();
export type PlanConcurrencyMap = z.infer<typeof PlanConcurrencyMapSchema>;

/** BR-07：kb_ingest 池默认按套餐分档并发上限 */
export const DEFAULT_KB_INGEST_PLAN_CONCURRENCY: Record<PlanCode, number> = {
  TRIAL: 1,
  LITE: 2,
  PRO: 5,
  ENTERPRISE: 10,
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
    modelKey: z.string().regex(MODEL_KEY_PATTERN, 'modelKey 格式必须为 <prefix>.<providerCode>.<modelSlug>'),
    fallbackModelKeys: z.array(z.string().regex(MODEL_KEY_PATTERN)).max(4).optional(),
  }),
]);
export type ModelTarget = z.infer<typeof ModelTargetSchema>;

/** 系统内置路由策略键（979 4 条 + 978 新增 4 条，运营台禁止删除） */
export const SYSTEM_ROUTING_PROFILE_KEYS = {
  COMPLIANCE_REWRITE: 'compliance.rewrite',
  COMPLIANCE_SEMANTIC_REVIEW: 'compliance.semantic_review',
  COMPLIANCE_CANDIDATE_SCORER: 'compliance.candidate_scorer',
  CHAT_GENERAL: 'chat.general',
  // 978 新增 4 条系统策略
  KB_EMBEDDING: 'kb.embedding',
  KB_RERANK: 'kb.rerank',
  DOC_OCR: 'doc.ocr',
  SAFETY_MODERATION: 'safety.moderation',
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

/** 13 类通信协议中文展示名（从 MODEL_PROTOCOL_MANIFEST 派生） */
export const MODEL_PROTOCOL_LABELS: Record<ModelWireProtocol, string> = {
  openai_responses: MODEL_PROTOCOL_MANIFEST.openai_responses.label,
  openai_chat: MODEL_PROTOCOL_MANIFEST.openai_chat.label,
  anthropic_messages: MODEL_PROTOCOL_MANIFEST.anthropic_messages.label,
  google_gemini: MODEL_PROTOCOL_MANIFEST.google_gemini.label,
  embedding_openai: MODEL_PROTOCOL_MANIFEST.embedding_openai.label,
  embedding_gemini: MODEL_PROTOCOL_MANIFEST.embedding_gemini.label,
  rerank_standard: MODEL_PROTOCOL_MANIFEST.rerank_standard.label,
  dashscope_rerank: MODEL_PROTOCOL_MANIFEST.dashscope_rerank.label,
  ocr_paddle: MODEL_PROTOCOL_MANIFEST.ocr_paddle.label,
  ocr_zhipu_layout: MODEL_PROTOCOL_MANIFEST.ocr_zhipu_layout.label,
  ocr_cloud_aliyun: MODEL_PROTOCOL_MANIFEST.ocr_cloud_aliyun.label,
  moderation_standard: MODEL_PROTOCOL_MANIFEST.moderation_standard.label,
  moderation_aliyun: MODEL_PROTOCOL_MANIFEST.moderation_aliyun.label,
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
  embedding: '向量检索',
  rerank: '结果重排',
  ocr: '文档解析',
  moderation: '内容审核',
};

/** 模型主类型中文展示名 */
export const MODEL_TYPE_LABELS: Record<ModelType, string> = {
  llm: '对话与多模态',
  embedding: '向量检索',
  rerank: '结果重排',
  ocr: '文档解析',
  moderation: '内容审核',
};

/** 资源隔离池中文展示名 */
export const MODEL_RESOURCE_POOL_LABELS: Record<ModelResourcePool, string> = {
  standard: '在线实时标准通道',
  priority: '高优实时通道',
  platform: '平台内部通道',
  kb_ingest: '知识库入库专用通道',
};

/** 计费结算方式中文展示名 */
export const MODEL_BILLING_MODE_LABELS: Record<ModelBillingMode, string> = {
  CREDIT_HOLD_COMMIT: '独立扣分',
  AGGREGATED_SUB_CALL: '父单聚合归因',
  COST_ONLY: '平台内部试跑',
};

/** OCR 解析引擎中文展示名（供管理端试跑与列表复用，禁止裸露底层枚举） */
export const OCR_ENGINE_LABELS: Record<string, string> = {
  paddleocr: '私有化 PaddleOCR',
  zhipu_layout: '智谱 GLM-OCR 版面解析',
  cloud_aliyun: '阿里云文档解析',
  vlm_fallback: '多模态视觉兜底',
};

/** 复合业务聚合父业务键中文展示名（供运行纵览与详情抽屉复用，对齐 COPY-09） */
export const PARENT_BIZ_KEY_LABELS: Record<string, string> = {
  'kb.ingest': '知识库入库',
};
