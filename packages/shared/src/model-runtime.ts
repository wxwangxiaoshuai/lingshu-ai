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
  // 图像生成
  'image_openai',
  'dashscope_image_async',
  // 视频生成
  'dashscope_video_async',
  'ark_video_async',
  'zhipu_video_async',
  // 语音转写
  'asr_openai',
  'dashscope_asr_async',
  // 语音合成
  'tts_openai',
  'dashscope_tts',
  // 实时语音（预留）
  'realtime_ws',
  // 轻量裁决专用协议
  'jev_vllm_score',
  'jev_jina_classify',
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
  'audio_in',
  'video_in',
  'file_in',
  'tool_use',
  'structured',
  'logprobs',
  // 978 新增 4 类能力
  'embedding',
  'rerank',
  'ocr',
  'moderation',
  // 977 新增 6 类媒资与语音能力
  'image_gen',
  'image_edit',
  'video_gen',
  'asr',
  'tts',
  'realtime_voice',
  // 轻量裁决能力（jev 专用模型必带，llm 模型可选作为兜底）
  'jev',
] as const;
export const ModelCapabilitySchema = z.enum(MODEL_CAPABILITIES);
export type ModelCapability = z.infer<typeof ModelCapabilitySchema>;

/** 963 深度思考三态模式 */
export const THINKING_MODES = ['none', 'always_on', 'toggleable'] as const;
export const ThinkingModeSchema = z.enum(THINKING_MODES);
export type ThinkingMode = z.infer<typeof ThinkingModeSchema>;

/** 963 能力元数据主来源（优先级：manual > probed > vendor_native > open_catalog > heuristic） */
export const CAPABILITY_SOURCES = [
  'manual',
  'probed',
  'vendor_native',
  'open_catalog',
  'heuristic',
] as const;
export const CapabilitySourceSchema = z.enum(CAPABILITY_SOURCES);
export type CapabilitySource = z.infer<typeof CapabilitySourceSchema>;

/** 963 运营人工锁定字段列表 */
export const MODEL_LOCKED_FIELDS = ['capabilities', 'thinkingMode', 'configJson'] as const;
export const ModelLockedFieldSchema = z.enum(MODEL_LOCKED_FIELDS);
export type ModelLockedField = z.infer<typeof ModelLockedFieldSchema>;

/** 963 对话策略四模态键 */
export const MODALITY_KEYS = ['image', 'audio', 'video', 'document'] as const;
export const ModalityKeySchema = z.enum(MODALITY_KEYS);
export type ModalityKey = z.infer<typeof ModalityKeySchema>;

/** 对话策略四模态履行方式：OFF-关闭，NATIVE-全链原生，PRO_NATIVE-仅强链原生，BRIDGE-桥接 */
export const MODALITY_FULFILLMENT_MODES = ['OFF', 'NATIVE', 'PRO_NATIVE', 'BRIDGE'] as const;
export const ModalityFulfillmentModeSchema = z.enum(MODALITY_FULFILLMENT_MODES);
export type ModalityFulfillmentMode = z.infer<typeof ModalityFulfillmentModeSchema>;

export const ModalityPolicyEntrySchema = z
  .object({
    mode: ModalityFulfillmentModeSchema.default('OFF'),
    bridgeProfileKey: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type ModalityPolicyEntry = z.infer<typeof ModalityPolicyEntrySchema>;

export const ModalityPolicyJsonSchema = z
  .object({
    image: ModalityPolicyEntrySchema.default({ mode: 'OFF' }),
    audio: ModalityPolicyEntrySchema.default({ mode: 'OFF' }),
    video: ModalityPolicyEntrySchema.default({ mode: 'OFF' }),
    document: ModalityPolicyEntrySchema.default({ mode: 'OFF' }),
  })
  .strict();
export type ModalityPolicyJson = z.infer<typeof ModalityPolicyJsonSchema>;

export const DEFAULT_MODALITY_POLICY_JSON: ModalityPolicyJson = {
  image: { mode: 'OFF' },
  audio: { mode: 'OFF' },
  video: { mode: 'OFF' },
  document: { mode: 'OFF' },
};

/** 963 对话策略三档深度思考契约 */
export const THINKING_POLICIES = ['off', 'user_controlled', 'always_on'] as const;
export const ThinkingPolicySchema = z.enum(THINKING_POLICIES);
export type ThinkingPolicy = z.infer<typeof ThinkingPolicySchema>;

/** 963 L3 真实能力微探针单项证据 */
export const ModelProbeEvidenceEntrySchema = z.object({
  status: z.enum(['supported', 'unsupported', 'error']),
  probedAt: z.string(),
  errorReason: z.string().optional(),
  thinkingModeDetected: ThinkingModeSchema.optional(),
});
export type ModelProbeEvidenceEntry = z.infer<typeof ModelProbeEvidenceEntrySchema>;
export type ModelProbeEvidenceJson = Record<string, ModelProbeEvidenceEntry>;

/** 963 统一厂商按能力域（ModelType）局部覆写结构（入库加密存储形态） */
export interface ProviderDomainOverrideStored {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly encryptedApiKey?: string;
  readonly apiKeyMask?: string;
  readonly customHeaders?: Record<string, string>;
}
export type ProviderCapabilityOverridesStored = Partial<Record<ModelType, ProviderDomainOverrideStored>>;

export const MODEL_TYPES = [
  'llm',
  'embedding',
  'rerank',
  'ocr',
  'moderation',
  'image_gen',
  'video_gen',
  'asr',
  'tts',
  'realtime_voice',
  'jev',
] as const;
export const ModelTypeSchema = z.enum(MODEL_TYPES);
export type ModelType = z.infer<typeof ModelTypeSchema>;

export const MODEL_KEY_PREFIXES = [
  'llm',
  'emb',
  'rerank',
  'ocr',
  'mod',
  'img',
  'vid',
  'asr',
  'tts',
  'rtv',
  'jev',
] as const;
export type ModelKeyPrefix = (typeof MODEL_KEY_PREFIXES)[number];

/** BR-01：模型主类型与 model_key 前缀 1:1 确定性映射（创建后只读） */
export const MODEL_TYPE_TO_KEY_PREFIX: Record<ModelType, ModelKeyPrefix> = {
  llm: 'llm',
  embedding: 'emb',
  rerank: 'rerank',
  ocr: 'ocr',
  moderation: 'mod',
  image_gen: 'img',
  video_gen: 'vid',
  asr: 'asr',
  tts: 'tts',
  realtime_voice: 'rtv',
  jev: 'jev',
};

export const MODEL_ENTITY_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export const ModelEntityStatusSchema = z.enum(MODEL_ENTITY_STATUSES);
export type ModelEntityStatus = z.infer<typeof ModelEntityStatusSchema>;

export const RoutingModeSchema = z.enum(['fixed', 'auto_tier']);
export type RoutingMode = z.infer<typeof RoutingModeSchema>;

export const ModelComplexityTierSchema = z.enum(['fast', 'pro']);
export type ModelComplexityTier = z.infer<typeof ModelComplexityTierSchema>;

export const ModelResourcePoolSchema = z.enum([
  'standard',
  'priority',
  'platform',
  'kb_ingest',
  'media_async',
]);
export type ModelResourcePool = z.infer<typeof ModelResourcePoolSchema>;

export const MODEL_ASYNC_JOB_STATUSES = [
  'PENDING',
  'QUEUED',
  'RUNNING',
  'TRANSFERRING',
  'SUCCEEDED',
  'FAILED',
  'TIMEOUT',
  'CANCELLED',
] as const;
export const ModelAsyncJobStatusSchema = z.enum(MODEL_ASYNC_JOB_STATUSES);
export type ModelAsyncJobStatus = z.infer<typeof ModelAsyncJobStatusSchema>;

export const MODEL_ASYNC_CAPABILITY_FAMILIES = [
  'media.image_gen',
  'media.video_gen',
  'speech.asr',
  'speech.tts',
] as const;
export const ModelAsyncCapabilityFamilySchema = z.enum(MODEL_ASYNC_CAPABILITY_FAMILIES);
export type ModelAsyncCapabilityFamily = z.infer<typeof ModelAsyncCapabilityFamilySchema>;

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
  'custom_router_fallback',
  'tier_escalation',
]);
export type TierDecisionSource = z.infer<typeof TierDecisionSourceSchema>;

/** 955 模型调用流量泳道（primary 主链 / canary 灰度） */
export const MODEL_TRAFFIC_LANES = ['primary', 'canary'] as const;
export const ModelTrafficLaneSchema = z.enum(MODEL_TRAFFIC_LANES);
export type ModelTrafficLane = z.infer<typeof ModelTrafficLaneSchema>;

export const MODEL_TRAFFIC_LANE_LABELS: Record<ModelTrafficLane, string> = {
  primary: '主链',
  canary: '灰度',
};

/** 955 上游模型漂移状态（NORMAL 正常 / UPSTREAM_MISSING 上游已下线 / CAPABILITY_DRIFT 能力待核对） */
export const MODEL_DRIFT_STATUSES = ['NORMAL', 'UPSTREAM_MISSING', 'CAPABILITY_DRIFT'] as const;
export const ModelDriftStatusSchema = z.enum(MODEL_DRIFT_STATUSES);
export type ModelDriftStatus = z.infer<typeof ModelDriftStatusSchema>;

export const MODEL_DRIFT_STATUS_LABELS: Record<ModelDriftStatus, string> = {
  NORMAL: '正常',
  UPSTREAM_MISSING: '上游已下线',
  CAPABILITY_DRIFT: '能力待核对',
};

/** 955 渠道最近一次上游漂移巡检状态 */
export const MODEL_DRIFT_CHECK_STATUSES = [
  'OK',
  'SKIPPED_UNSUPPORTED',
  'FAILED_TIMEOUT',
  'FAILED_ERROR',
] as const;
export const ModelDriftCheckStatusSchema = z.enum(MODEL_DRIFT_CHECK_STATUSES);
export type ModelDriftCheckStatus = z.infer<typeof ModelDriftCheckStatusSchema>;

export const MODEL_DRIFT_CHECK_STATUS_LABELS: Record<ModelDriftCheckStatus, string> = {
  OK: '巡检正常',
  SKIPPED_UNSUPPORTED: '跳过巡检',
  FAILED_TIMEOUT: '探测超时',
  FAILED_ERROR: '探测失败',
};

/** 955 模型能力漂移单项差异结构（持久化至 model_assets.drift_details_json） */
export interface ModelDriftDiffItem {
  readonly field: string;
  readonly label: string;
  readonly localValue: string;
  readonly upstreamValue: string;
  readonly lockedByManual: boolean;
}

export interface ModelDriftDetailsJson {
  readonly checkedAt: string;
  readonly diffs: readonly ModelDriftDiffItem[];
}

/** BR-01：providerCode / modelSlug 仅限小写字母、数字、下划线、连字符；modelKey 总长 <= 64（对齐 985 METER_KEY_PATTERN） */
export const MODEL_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MODEL_KEY_PATTERN =
  /^(?:llm|emb|rerank|ocr|mod|img|vid|asr|tts|rtv|jev)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/;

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
  if (capabilities.includes('jev')) return 'jev';
  if (capabilities.includes('embedding')) return 'embedding';
  if (capabilities.includes('rerank')) return 'rerank';
  if (capabilities.includes('ocr')) return 'ocr';
  if (capabilities.includes('moderation')) return 'moderation';
  if (capabilities.includes('image_gen') || capabilities.includes('image_edit')) return 'image_gen';
  if (capabilities.includes('video_gen')) return 'video_gen';
  if (capabilities.includes('asr')) return 'asr';
  if (capabilities.includes('tts')) return 'tts';
  if (capabilities.includes('realtime_voice')) return 'realtime_voice';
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
    /** 模型单条最大上下文长度（Token），供知识库切片按模型上限自动防截断（主流默认 8K） */
    maxInputTokens: z.number().int().min(128).max(131_072).default(8_192),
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
    /** 模型单次最大输入上下文长度（Token），用于重排前按上下文上限防超长截断（主流如 qwen3.7-text-rerank 为 32K） */
    maxInputTokens: z.number().int().min(128).max(131_072).default(32_768),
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
    supportedModalities: z.array(z.enum(['text', 'image', 'file'])).min(1).max(2).default(['text', 'image']),
    imageSource: z.enum(['https_url', 'https_or_inline']).optional(),
  })
  .strict();

export const GUARDRAIL_IMAGE_MAX_BYTES = 512 * 1024;

/** 独立同步审核 API 的内置服务目录。服务码直接作为渠道内模型 ID。 */
export const BUILT_IN_GUARDRAIL_SERVICES = [
  { serviceCode: 'query_security_check_pro', displayName: '文本输入审核 Pro', modalities: ['text'], direction: 'input' },
  { serviceCode: 'response_security_check_pro', displayName: '文本输出审核 Pro', modalities: ['text'], direction: 'output' },
  { serviceCode: 'img_query_security_check', displayName: '图片输入审核', modalities: ['image'], direction: 'input' },
  { serviceCode: 'img_response_security_check', displayName: '图片输出审核', modalities: ['image'], direction: 'output' },
  { serviceCode: 'text_img_security_check', displayName: '图文联合审核', modalities: ['text', 'image'], direction: 'both' },
  { serviceCode: 'text_file_sec_sync_check', displayName: '文本与文件审核', modalities: ['text', 'file'], direction: 'both' },
] as const;

export function findBuiltInGuardrailService(protocol: ModelWireProtocol | undefined, serviceCode: string) {
  if (protocol !== 'moderation_aliyun') return undefined;
  return BUILT_IN_GUARDRAIL_SERVICES.find((entry) => entry.serviceCode === serviceCode);
}

export function resolveBuiltInModerationConfig(protocol: ModelWireProtocol | undefined, serviceCode: string) {
  const service = findBuiltInGuardrailService(protocol, serviceCode);
  if (!service) return undefined;
  const supportedModalities: ModerationModelConfig['supportedModalities'] = [...service.modalities];
  return { supportedModalities, ...(supportedModalities.includes('image') || !supportedModalities.includes('file')
    ? { imageSource: 'https_or_inline' as const }
    : {}) };
}

const BpsMultiplierSchema = z.number().int().min(1_000).max(500_000);

export const ImageGenModelConfigSchema = z
  .object({
    supportedSizes: z.array(z.string().trim().min(3).max(24)).min(1).max(16).default(['1024x1024']),
    supportedAspectRatios: z
      .array(z.enum(['1:1', '16:9', '9:16', '4:3', '3:4']))
      .min(1)
      .max(5)
      .default(['1:1', '16:9', '9:16']),
    maxImagesPerCall: z.number().int().min(1).max(4).default(4),
    maxReferenceImages: z.number().int().min(0).max(8).default(0),
    supportsEdit: z.boolean().default(false),
    /** 画质档位倍率（整数万分比 bps，10000 = 1.0x） */
    qualityMultipliers: z
      .object({
        standard: BpsMultiplierSchema.default(10_000),
        hd: BpsMultiplierSchema.optional(),
        ultra: BpsMultiplierSchema.optional(),
      })
      .strict()
      .default({ standard: 10_000 }),
  })
  .strict();

export const VideoGenModelConfigSchema = z
  .object({
    supportedResolutions: z.array(z.enum(['480p', '720p', '1080p'])).min(1).max(3).default(['720p']),
    supportedDurations: z.array(z.number().int().min(1).max(30)).min(1).max(8).default([5]),
    supportedAspectRatios: z
      .array(z.enum(['16:9', '9:16', '1:1', '4:3', '3:4']))
      .min(1)
      .max(5)
      .default(['16:9', '9:16', '1:1']),
    supportsFirstFrame: z.boolean().default(true),
    supportsLastFrame: z.boolean().default(false),
    maxReferenceImages: z.number().int().min(0).max(4).default(0),
    supportsAudio: z.boolean().default(false),
    /** 分辨率倍率（bps）与原生音效倍率（bps） */
    resolutionMultipliers: z
      .object({
        '480p': BpsMultiplierSchema.optional(),
        '720p': BpsMultiplierSchema.default(10_000),
        '1080p': BpsMultiplierSchema.optional(),
      })
      .strict()
      .default({ '720p': 10_000 }),
    audioMultiplier: BpsMultiplierSchema.default(15_000),
  })
  .strict();

export const AsrModelConfigSchema = z
  .object({
    supportedFormats: z
      .array(z.enum(['mp3', 'wav', 'm4a', 'ogg', 'flac', 'webm', 'mp4']))
      .min(1)
      .max(7)
      .default(['mp3', 'wav', 'm4a', 'mp4']),
    maxSyncDurationSeconds: z.number().int().min(10).max(60).default(60),
    maxSyncFileSizeBytes: z.number().int().min(1024 * 1024).max(25 * 1024 * 1024).default(25 * 1024 * 1024),
    maxAsyncDurationSeconds: z.number().int().min(60).max(7200).default(3600),
    supportsDiarization: z.boolean().default(false),
    supportsHotwords: z.boolean().default(true),
  })
  .strict();

export const TtsVoiceEntrySchema = z
  .object({
    id: z.string().trim().min(1).max(96),
    label: z.string().trim().min(1).max(64),
    gender: z.enum(['female', 'male', 'neutral']).optional(),
    style: z.string().trim().max(32).optional(),
  })
  .strict();

export const TtsModelConfigSchema = z
  .object({
    voiceCatalog: z.array(TtsVoiceEntrySchema).max(64).default([]),
    defaultVoice: z.string().trim().max(96).default(''),
    allowCustomVoiceId: z.boolean().default(true),
    supportedFormats: z
      .array(z.enum(['mp3', 'wav', 'pcm', 'opus', 'aac', 'flac']))
      .min(1)
      .max(6)
      .default(['mp3', 'wav']),
    maxSyncChars: z.number().int().min(100).max(10_000).default(2_000),
    maxAsyncChars: z.number().int().min(1_000).max(100_000).default(50_000),
    charCountMode: z.enum(['unicode', 'cjk_double']).default('unicode'),
  })
  .strict();

export const RealtimeVoiceModelConfigSchema = z
  .object({
    note: z.string().trim().max(256).default('由独立语音网关承接运行时，当前仅资产预留'),
  })
  .strict();

/** 轻量裁决实际命中的引擎层级（三态枚举） */
export const JEV_ENGINE_TIERS = [
  'dedicated_model',
  'llm_logprobs',
  'llm_structured_fallback',
] as const;
export const JevEngineTierSchema = z.enum(JEV_ENGINE_TIERS);
export type JevEngineTier = z.infer<typeof JevEngineTierSchema>;

export const JEV_ENGINE_TIER_LABELS: Record<JevEngineTier, string> = {
  dedicated_model: '专用模型校准',
  llm_logprobs: '大模型概率校准',
  llm_structured_fallback: '大模型结构化降级',
};

/** 轻量裁决专用模型分值归一化模式 */
export const JEV_SCORE_NORMALIZATIONS = ['auto', 'sigmoid', 'probability'] as const;
export const JevScoreNormalizationSchema = z.enum(JEV_SCORE_NORMALIZATIONS);
export type JevScoreNormalization = z.infer<typeof JevScoreNormalizationSchema>;

/** 轻量裁决专用模型配置 Schema（存入 model_assets.config_json） */
export const JevModelConfigSchema = z
  .object({
    maxInputTokens: z.number().int().min(128).max(131_072).default(8_192),
    maxLabelsPerCall: z.number().int().min(2).max(64).default(26),
    calibrationTemperatureBps: z.number().int().min(1_000).max(50_000).default(10_000),
    scoreNormalization: JevScoreNormalizationSchema.default('auto'),
  })
  .strict();

export type LlmModelConfig = z.infer<typeof LlmModelConfigSchema>;
export type EmbeddingModelConfig = z.infer<typeof EmbeddingModelConfigSchema>;
export type RerankModelConfig = z.infer<typeof RerankModelConfigSchema>;
export type OcrModelConfig = z.infer<typeof OcrModelConfigSchema>;
export type ModerationModelConfig = z.infer<typeof ModerationModelConfigSchema>;
export type ImageGenModelConfig = z.infer<typeof ImageGenModelConfigSchema>;
export type VideoGenModelConfig = z.infer<typeof VideoGenModelConfigSchema>;
export type AsrModelConfig = z.infer<typeof AsrModelConfigSchema>;
export type TtsVoiceEntry = z.infer<typeof TtsVoiceEntrySchema>;
export type TtsModelConfig = z.infer<typeof TtsModelConfigSchema>;
export type RealtimeVoiceModelConfig = z.infer<typeof RealtimeVoiceModelConfigSchema>;
export type JevModelConfig = z.infer<typeof JevModelConfigSchema>;
export type ModelConfigJson =
  | LlmModelConfig
  | EmbeddingModelConfig
  | RerankModelConfig
  | OcrModelConfig
  | ModerationModelConfig
  | ImageGenModelConfig
  | VideoGenModelConfig
  | AsrModelConfig
  | TtsModelConfig
  | RealtimeVoiceModelConfig
  | JevModelConfig;

export const MODEL_CONFIG_SCHEMAS: Record<ModelType, z.ZodType<ModelConfigJson, z.ZodTypeDef, unknown>> = {
  llm: LlmModelConfigSchema,
  embedding: EmbeddingModelConfigSchema,
  rerank: RerankModelConfigSchema,
  ocr: OcrModelConfigSchema,
  moderation: ModerationModelConfigSchema,
  image_gen: ImageGenModelConfigSchema,
  video_gen: VideoGenModelConfigSchema,
  asr: AsrModelConfigSchema,
  tts: TtsModelConfigSchema,
  realtime_voice: RealtimeVoiceModelConfigSchema,
  jev: JevModelConfigSchema,
};

/** 后端唯一校验入口：按 modelType 解析并补齐 config_json 默认值 */
export function parseModelConfigByType(modelType: ModelType, raw: unknown): ModelConfigJson {
  return MODEL_CONFIG_SCHEMAS[modelType].parse(raw ?? {});
}

/** 轻量声明式模型配置清单（Manifest）：前后端唯一真源，驱动表单渲染、默认能力与计价推荐 */
export interface ModelConfigFieldManifest {
  readonly key: string;
  readonly label: string;
  readonly widget:
    | 'number'
    | 'text'
    | 'select'
    | 'number_list'
    | 'string_list'
    | 'boolean'
    | 'bps_map'
    | 'voice_catalog';
  /** 字段披露层级：缺省为 basic，低频规格标为 advanced 收纳至折叠区 */
  readonly fieldGroup?: 'basic' | 'advanced';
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
  if (prefix === 'img') return 'image_gen';
  if (prefix === 'vid') return 'video_gen';
  if (prefix === 'asr') return 'asr';
  if (prefix === 'tts') return 'tts';
  if (prefix === 'rtv') return 'realtime_voice';
  if (prefix === 'jev') return 'jev';
  return 'llm';
}

export interface ModelTypeManifest {
  readonly type: ModelType;
  readonly label: string;
  readonly keyPrefix: ModelKeyPrefix;
  readonly defaultCapabilities: readonly ModelCapability[];
  readonly allowedCapabilities: readonly ModelCapability[];
  /** 该模型类型允许的计费模式（用于计价表单约束） */
  readonly allowedMeterModes: readonly ('LLM_TOKEN' | 'FLAT_UNIT')[];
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
    allowedCapabilities: [
      'chat',
      'reasoning',
      'vision',
      'audio_in',
      'video_in',
      'file_in',
      'tool_use',
      'structured',
      'logprobs',
      'ocr',
      'moderation',
      'jev',
    ],
    allowedMeterModes: ['LLM_TOKEN'],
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
    allowedMeterModes: ['LLM_TOKEN'],
    recommendedMeterMode: 'LLM_TOKEN',
    recommendedUnitName: '百万词元',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'maxInputTokens', label: '上下文长度（Token）', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 8_192, min: 128, max: 131_072 },
      { key: 'defaultDimensions', label: '默认向量维度', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 1024, min: 64, max: 8192 },
      { key: 'supportedDimensions', label: '支持维度列表', widget: 'number_list', fieldGroup: 'advanced', required: true, defaultValue: [1024], placeholder: '如 1024, 1536…' },
      { key: 'maxBatchSize', label: '单批最大条数', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 32, min: 1, max: 256 },
      { key: 'embeddingFamily', label: '向量家族标识（可选）', widget: 'text', fieldGroup: 'advanced', placeholder: '同开源模型多渠道容灾时填写，如 bge-m3…' },
    ],
  },
  rerank: {
    type: 'rerank',
    label: '结果重排',
    keyPrefix: 'rerank',
    defaultCapabilities: ['rerank'],
    allowedCapabilities: ['rerank'],
    allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '次',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'maxInputTokens', label: '最大输入上下文（Token）', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 32_768, min: 128, max: 131_072 },
      { key: 'maxDocumentsPerCall', label: '单次最大候选文档数', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 100, min: 1, max: 1000 },
    ],
  },
  ocr: {
    type: 'ocr',
    label: '文档解析',
    keyPrefix: 'ocr',
    defaultCapabilities: ['ocr'],
    allowedCapabilities: ['ocr'],
    allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '页',
    hasOutputTokens: true,
    supportsPromptCache: false,
    fields: [
      { key: 'maxPagesPerCall', label: '单次最大解析页数', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 20, min: 1, max: 200 },
      { key: 'supportedMimeTypes', label: '支持文件格式', widget: 'string_list', fieldGroup: 'advanced', required: true, defaultValue: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] },
    ],
  },
  moderation: {
    type: 'moderation',
    label: '内容审核',
    keyPrefix: 'mod',
    defaultCapabilities: ['moderation'],
    allowedCapabilities: ['moderation'],
    allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '次',
    hasOutputTokens: true,
    supportsPromptCache: false,
    fields: [
      { key: 'supportedModalities', label: '支持审核模态', widget: 'string_list', required: true, defaultValue: ['text', 'image'] },
    ],
  },
  image_gen: {
    type: 'image_gen',
    label: '图像生成',
    keyPrefix: 'img',
    defaultCapabilities: ['image_gen'],
    allowedCapabilities: ['image_gen', 'image_edit'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '张',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'supportedSizes', label: '支持输出尺寸', widget: 'string_list', fieldGroup: 'basic', required: true, defaultValue: ['1024x1024'], placeholder: '如 1024x1024, 1280x720…' },
      { key: 'maxImagesPerCall', label: '单次最大出图张数', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 4, min: 1, max: 4 },
      { key: 'supportedAspectRatios', label: '支持画幅比例', widget: 'string_list', fieldGroup: 'advanced', required: true, defaultValue: ['1:1', '16:9', '9:16'] },
      { key: 'maxReferenceImages', label: '最大参考图张数', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 0, min: 0, max: 8 },
      { key: 'supportsEdit', label: '支持局部编辑/图生图', widget: 'boolean', fieldGroup: 'advanced', defaultValue: false },
      { key: 'qualityMultipliers', label: '画质档位计费倍率', widget: 'bps_map', fieldGroup: 'advanced', defaultValue: { standard: 10_000 } },
    ],
  },
  video_gen: {
    type: 'video_gen',
    label: '视频生成',
    keyPrefix: 'vid',
    defaultCapabilities: ['video_gen'],
    allowedCapabilities: ['video_gen'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '秒',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'supportedResolutions', label: '支持视频分辨率', widget: 'string_list', fieldGroup: 'basic', required: true, defaultValue: ['720p'] },
      { key: 'supportedDurations', label: '支持生成时长（秒）', widget: 'number_list', fieldGroup: 'basic', required: true, defaultValue: [5] },
      { key: 'supportedAspectRatios', label: '支持画幅比例', widget: 'string_list', fieldGroup: 'advanced', required: true, defaultValue: ['16:9', '9:16', '1:1'] },
      { key: 'supportsFirstFrame', label: '支持首帧参考图', widget: 'boolean', fieldGroup: 'advanced', defaultValue: true },
      { key: 'supportsLastFrame', label: '支持尾帧参考图', widget: 'boolean', fieldGroup: 'advanced', defaultValue: false },
      { key: 'supportsAudio', label: '支持原生音画同步', widget: 'boolean', fieldGroup: 'advanced', defaultValue: false },
      { key: 'resolutionMultipliers', label: '分辨率计费倍率', widget: 'bps_map', fieldGroup: 'advanced', defaultValue: { '720p': 10_000 } },
      { key: 'audioMultiplier', label: '原生音效附加倍率（万分比）', widget: 'number', fieldGroup: 'advanced', defaultValue: 15_000, min: 1_000, max: 500_000 },
    ],
  },
  asr: {
    type: 'asr',
    label: '语音转写',
    keyPrefix: 'asr',
    defaultCapabilities: ['asr'],
    allowedCapabilities: ['asr'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '秒',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'maxAsyncDurationSeconds', label: '异步转写最大时长（秒）', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 3600, min: 60, max: 7200 },
      { key: 'supportsDiarization', label: '支持说话人分离', widget: 'boolean', fieldGroup: 'basic', defaultValue: false },
      { key: 'supportedFormats', label: '支持音频格式', widget: 'string_list', fieldGroup: 'advanced', required: true, defaultValue: ['mp3', 'wav', 'm4a', 'mp4'] },
      { key: 'maxSyncDurationSeconds', label: '同步转写最大时长（秒）', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 60, min: 10, max: 60 },
      { key: 'supportsHotwords', label: '支持行业热词增强', widget: 'boolean', fieldGroup: 'advanced', defaultValue: true },
    ],
  },
  tts: {
    type: 'tts',
    label: '语音合成',
    keyPrefix: 'tts',
    defaultCapabilities: ['tts'],
    allowedCapabilities: ['tts'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '千字符',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'defaultVoice', label: '默认音色标识', widget: 'text', fieldGroup: 'basic', defaultValue: '', placeholder: '如 longanyang、Cherry、alloy…' },
      { key: 'supportedFormats', label: '支持输出音频格式', widget: 'string_list', fieldGroup: 'basic', required: true, defaultValue: ['mp3', 'wav'] },
      { key: 'voiceCatalog', label: '可用音色清单', widget: 'voice_catalog', fieldGroup: 'advanced', defaultValue: [] },
      { key: 'allowCustomVoiceId', label: '允许透传自定义音色标识', widget: 'boolean', fieldGroup: 'advanced', defaultValue: true },
      { key: 'maxSyncChars', label: '同步合成最大字符数', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 2_000, min: 100, max: 10_000 },
      { key: 'maxAsyncChars', label: '异步合成最大字符数', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 50_000, min: 1_000, max: 100_000 },
      {
        key: 'charCountMode',
        label: '字符计量口径',
        widget: 'select',
        fieldGroup: 'advanced',
        required: true,
        defaultValue: 'unicode',
        options: [
          { value: 'unicode', label: '按统一字符数计费（1 字 = 1 字符）' },
          { value: 'cjk_double', label: '中文按双字符计费（1 汉字 = 2 字符）' },
        ],
      },
    ],
  },
  realtime_voice: {
    type: 'realtime_voice',
    label: '实时语音（预留）',
    keyPrefix: 'rtv',
    defaultCapabilities: ['realtime_voice'],
    allowedCapabilities: ['realtime_voice'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '分钟',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'note', label: '预留说明', widget: 'text', defaultValue: '由独立语音网关承接运行时，当前仅资产预留' },
    ],
  },
  jev: {
    type: 'jev',
    label: '轻量裁决',
    keyPrefix: 'jev',
    defaultCapabilities: ['jev'],
    allowedCapabilities: ['jev'],
    allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN'],
    recommendedMeterMode: 'FLAT_UNIT',
    recommendedUnitName: '次',
    hasOutputTokens: false,
    supportsPromptCache: false,
    fields: [
      { key: 'maxInputTokens', label: '最大输入上下文（Token）', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 8_192, min: 128, max: 131_072 },
      { key: 'maxLabelsPerCall', label: '单次最大候选选项数', widget: 'number', fieldGroup: 'basic', required: true, defaultValue: 26, min: 2, max: 64 },
      { key: 'calibrationTemperatureBps', label: '概率校准温度（万分比）', widget: 'number', fieldGroup: 'advanced', required: true, defaultValue: 10_000, min: 1_000, max: 50_000, helpText: '10000 表示原始温度 1.0，数值越小分布越尖锐' },
      {
        key: 'scoreNormalization',
        label: '分值输出归一化方式',
        widget: 'select',
        fieldGroup: 'advanced',
        required: true,
        defaultValue: 'auto',
        options: [
          { value: 'auto', label: '自动识别（推荐）' },
          { value: 'sigmoid', label: '原始 Logits 经 Sigmoid' },
          { value: 'probability', label: '上游已归一化概率' },
        ],
      },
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
  /** 协议级计费模式覆写（缺省继承 MODEL_TYPE_MANIFEST[serviceType]；用于区分 GLM-OCR 按 Token vs PaddleOCR 按页） */
  readonly allowedMeterModes?: readonly ('LLM_TOKEN' | 'FLAT_UNIT')[];
  readonly recommendedMeterMode?: 'LLM_TOKEN' | 'FLAT_UNIT';
  /** 凭证录入形态：默认单框 api_key；阿里云 OpenAPI V3 渠道使用双框 aliyun_ak_sk */
  readonly credentialMode?: 'api_key' | 'aliyun_ak_sk';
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
    description: '标准 Chat Completions 协议，兼容 DeepSeek、千问、方舟、Kimi、智谱及自建 vLLM/Ollama。',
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
    description: '标准 /embeddings 向量接口，兼容智谱、千问、方舟、OpenAI 及私有化 TEI/vLLM/Ollama。',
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
    label: '千问重排协议',
    description: '千问 text-rerank 专用重排接口。',
    allowedModelTypes: ['rerank'],
    allowedMeterModes: ['LLM_TOKEN', 'FLAT_UNIT'],
    recommendedMeterMode: 'LLM_TOKEN',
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
    allowedMeterModes: ['LLM_TOKEN'],
    recommendedMeterMode: 'LLM_TOKEN',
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
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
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
    allowedMeterModes: ['FLAT_UNIT', 'LLM_TOKEN'],
    recommendedMeterMode: 'FLAT_UNIT',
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
    description: '阿里云 AI 安全护栏及内容安全接口。通过 AccessKey ID / Secret 连接，按服务码调用。',
    allowedModelTypes: ['moderation'],
    allowedMeterModes: ['FLAT_UNIT'],
    recommendedMeterMode: 'FLAT_UNIT',
    credentialMode: 'aliyun_ak_sk',
    allowEmptyApiKey: false,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://moderation.example.com',
  },
  image_openai: {
    protocol: 'image_openai',
    serviceType: 'image_gen',
    groupLabel: '图像生成',
    label: 'OpenAI 兼容',
    description: '标准 /images/generations 与 /images/edits 协议，兼容火山方舟、智谱、OpenAI 及私有化生图网关。',
    allowedModelTypes: ['image_gen'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  dashscope_image_async: {
    protocol: 'dashscope_image_async',
    serviceType: 'image_gen',
    groupLabel: '图像生成',
    label: '千问万相异步',
    description: '千问万相异步生图接口（X-DashScope-Async + 任务轮询）。',
    allowedModelTypes: ['image_gen'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://media.example.com/api/v1…',
  },
  dashscope_video_async: {
    protocol: 'dashscope_video_async',
    serviceType: 'video_gen',
    groupLabel: '视频生成',
    label: '千问万相视频',
    description: '千问万相异步视频生成接口，支持文生视频、首尾帧与原生音效。',
    allowedModelTypes: ['video_gen'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://media.example.com/api/v1…',
  },
  ark_video_async: {
    protocol: 'ark_video_async',
    serviceType: 'video_gen',
    groupLabel: '视频生成',
    label: '火山方舟视频',
    description: '火山方舟 Seedance 异步视频生成协议，支持首尾帧、原生音效与回调唤醒。',
    allowedModelTypes: ['video_gen'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://video.example.com/api/v3…',
  },
  zhipu_video_async: {
    protocol: 'zhipu_video_async',
    serviceType: 'video_gen',
    groupLabel: '视频生成',
    label: '智谱视频异步',
    description: '智谱 CogVideoX 异步视频生成协议，支持文生视频与首尾帧图生视频。',
    allowedModelTypes: ['video_gen'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://video.example.com/api/paas/v4…',
  },
  asr_openai: {
    protocol: 'asr_openai',
    serviceType: 'asr',
    groupLabel: '语音转写',
    label: 'Whisper 兼容',
    description: '标准 /audio/transcriptions 语音转写接口，兼容 OpenAI 及私有化 Faster-Whisper / FunASR 网关。',
    allowedModelTypes: ['asr'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  dashscope_asr_async: {
    protocol: 'dashscope_asr_async',
    serviceType: 'asr',
    groupLabel: '语音转写',
    label: '千问语音异步',
    description: '千问 Paraformer / SenseVoice 异步录音文件转写协议，支持说话人分离与分句时间戳。',
    allowedModelTypes: ['asr'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://media.example.com/api/v1…',
  },
  tts_openai: {
    protocol: 'tts_openai',
    serviceType: 'tts',
    groupLabel: '语音合成',
    label: 'OpenAI 语音',
    description: '标准 /audio/speech 语音合成接口，兼容 OpenAI 及私有化 Fish-Speech / GPT-SoVITS 网关。',
    allowedModelTypes: ['tts'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'https://api.example.com/v1…',
  },
  dashscope_tts: {
    protocol: 'dashscope_tts',
    serviceType: 'tts',
    groupLabel: '语音合成',
    label: '千问语音合成',
    description: '千问 CosyVoice / Qwen-TTS 语音合成接口，支持按中文双字符精确计量。',
    allowedModelTypes: ['tts'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://media.example.com/api/v1…',
  },
  realtime_ws: {
    protocol: 'realtime_ws',
    serviceType: 'realtime_voice',
    groupLabel: '实时语音（预留）',
    label: '实时语音协议',
    description: '实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。',
    allowedModelTypes: ['realtime_voice'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'wss://realtime.example.com/v1…',
  },
  jev_vllm_score: {
    protocol: 'jev_vllm_score',
    serviceType: 'jev',
    groupLabel: '轻量裁决',
    label: 'vLLM / SGLang Score',
    description: '标准 /v1/score 轻量裁决协议，适用于自建 vLLM/SGLang Cross-Encoder、NLI 或 Reward 模型，支持内网免密。',
    allowedModelTypes: ['jev'],
    allowEmptyApiKey: true,
    supportsDiscovery: true,
    baseUrlPlaceholder: 'http://127.0.0.1:8000/v1…',
  },
  jev_jina_classify: {
    protocol: 'jev_jina_classify',
    serviceType: 'jev',
    groupLabel: '轻量裁决',
    label: 'Jina Classify',
    description: 'Jina /v1/classify 零样本多标签分类协议，支持完整概率分布与 Top-1 兼容返回。',
    allowedModelTypes: ['jev'],
    allowEmptyApiKey: false,
    supportsDiscovery: false,
    baseUrlPlaceholder: 'https://classify.example.com/v1…',
  },
};

/** 按渠道服务类型列出对应的可选协议（供新增/编辑渠道二级联动） */
export function getProtocolsByServiceType(serviceType: ProviderServiceType): ModelWireProtocol[] {
  return MODEL_WIRE_PROTOCOLS.filter((p) => MODEL_PROTOCOL_MANIFEST[p].serviceType === serviceType);
}

/** 双档智能分级确定性规则配置（方案 A：仅统计本轮用户消息正文 + 可选 JEV 语义分流） */
export const AutoTierRulesSchema = z.object({
  /** 仅统计本轮最新用户消息正文字符数（剔除 System Prompt、工具定义与历史消息） */
  inputCharThreshold: z.number().int().min(200).max(50_000).default(1500),
  /** 是否启用基于 jev.default 的轻量语义复杂度分流（默认关闭） */
  enableJevRouter: z.boolean().default(false),
  /** JEV 语义分流硬超时毫秒数（范围 300..2000，默认 800ms，超时静默降级至 fast） */
  jevTimeoutMs: z.number().int().min(300).max(2000).default(800),
});
export type AutoTierRules = z.infer<typeof AutoTierRulesSchema>;

export const DEFAULT_AUTO_TIER_RULES: AutoTierRules = {
  inputCharThreshold: 1500,
  enableJevRouter: false,
  jevTimeoutMs: 800,
};

/** 955 会话粘滞热窗秒数（0 表示关闭，开启范围 60..7200 秒，默认 900 秒 = 15 分钟） */
export const DEFAULT_STICKY_TTL_SECONDS = 900;
export const StickyTtlSecondsSchema = z
  .number()
  .int()
  .refine((v) => v === 0 || (v >= 60 && v <= 7200), {
    message: '会话粘滞热窗必须为 0（关闭）或 60～7200 秒',
  });

/** 955 策略级轻量灰度分流（Canary）配置 */
export const CanaryConfigSchema = z.object({
  enabled: z.boolean().default(false),
  percent: z.number().int().min(0).max(50).default(0),
  whitelistTenantIds: z.array(z.string().min(1)).max(20).default([]),
  fixedModelKey: z.string().min(1).nullable().optional(),
  fastModelKey: z.string().min(1).nullable().optional(),
  proModelKey: z.string().min(1).nullable().optional(),
  /** 本轮灰度开启或变更灰度目标模型的时间（ISO-8601），大盘对比据此隔离历史脏数据 */
  startedAt: z.string().datetime().nullable().optional(),
});
export type CanaryConfig = z.infer<typeof CanaryConfigSchema>;

/** 955 BR-03（含 P0-3 方案 A）：灰度配置业务校验纯函数（供 API 与管理端表单共用） */
export function validateCanaryBusinessRules(input: {
  readonly routingMode: 'fixed' | 'auto_tier';
  readonly fixedChain: readonly string[];
  readonly fastChain: readonly string[];
  readonly proChain: readonly string[];
  readonly canaryConfig: CanaryConfig | null | undefined;
  readonly pricedModelKeys: ReadonlySet<string>;
}): string | null {
  const c = input.canaryConfig;
  if (!c || !c.enabled) return null;

  if (c.percent === 0 && c.whitelistTenantIds.length === 0) {
    return '请至少设置灰度流量占比或选择 1 家测试商家';
  }

  const targetKeys: string[] = [];
  if (input.routingMode === 'fixed') {
    if (!c.fixedModelKey) return '请至少选择 1 个灰度目标模型';
    if (c.fixedModelKey === input.fixedChain[0]) return '灰度模型不能与当前主模型相同';
    targetKeys.push(c.fixedModelKey);
  } else {
    if (!c.fastModelKey && !c.proModelKey) return '请至少选择 1 个灰度目标模型';
    if (c.fastModelKey && c.fastModelKey === input.fastChain[0]) {
      return '灰度模型不能与当前主模型相同';
    }
    if (c.proModelKey && c.proModelKey === input.proChain[0]) {
      return '灰度模型不能与当前主模型相同';
    }
    if (c.fastModelKey) targetKeys.push(c.fastModelKey);
    if (c.proModelKey) targetKeys.push(c.proModelKey);
  }

  // P0-3 方案 A：启用灰度时所有选定灰度目标模型（含纯白名单）均须已完成配价，与运行期 SKIPPED_UNPRICED 一致
  const unpriced = targetKeys.find((k) => !input.pricedModelKeys.has(k));
  if (unpriced) {
    return '启用灰度前请先完成灰度模型配价';
  }
  return null;
}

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

/** BR-10：media_async 池默认按套餐分档在途异步并发上限 */
export const DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY: Record<PlanCode, number> = {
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

/** 固定 4 档数字员工对话策略（有序） */
export const BUILTIN_CHAT_PROFILE_KEYS = [
  'chat.standard',
  'chat.deep',
  'chat.fast',
  'chat.multimodal',
] as const;
export const BuiltinChatProfileKeySchema = z.enum(BUILTIN_CHAT_PROFILE_KEYS);
export type BuiltinChatProfileKey = z.infer<typeof BuiltinChatProfileKeySchema>;

/** 固定 13 条系统专用功能策略（有序） */
export const SYSTEM_SPECIALIZED_PROFILE_KEYS = [
  'compliance.rewrite',
  'compliance.semantic_review',
  'compliance.candidate_scorer',
  'kb.embedding',
  'kb.rerank',
  'doc.ocr',
  'safety.moderation',
  'media.image_gen',
  'media.video_gen',
  'speech.asr',
  'speech.tts',
  'jev.default',
  'agent.utility',
] as const;
export const SystemSpecializedProfileKeySchema = z.enum(SYSTEM_SPECIALIZED_PROFILE_KEYS);
export type SystemSpecializedProfileKey = z.infer<typeof SystemSpecializedProfileKeySchema>;

/** 系统内置路由策略键（固定 17 条：4 档数字员工对话 + 13 条系统专用功能） */
export const SYSTEM_ROUTING_PROFILE_KEYS = {
  CHAT_STANDARD: 'chat.standard',
  CHAT_DEEP: 'chat.deep',
  CHAT_FAST: 'chat.fast',
  CHAT_MULTIMODAL: 'chat.multimodal',
  COMPLIANCE_REWRITE: 'compliance.rewrite',
  COMPLIANCE_SEMANTIC_REVIEW: 'compliance.semantic_review',
  COMPLIANCE_CANDIDATE_SCORER: 'compliance.candidate_scorer',
  KB_EMBEDDING: 'kb.embedding',
  KB_RERANK: 'kb.rerank',
  DOC_OCR: 'doc.ocr',
  SAFETY_MODERATION: 'safety.moderation',
  MEDIA_IMAGE_GEN: 'media.image_gen',
  MEDIA_VIDEO_GEN: 'media.video_gen',
  SPEECH_ASR: 'speech.asr',
  SPEECH_TTS: 'speech.tts',
  JEV_DEFAULT: 'jev.default',
  AGENT_UTILITY: 'agent.utility',
} as const;

export const ALL_BUILTIN_ROUTING_PROFILE_KEYS = [
  ...BUILTIN_CHAT_PROFILE_KEYS,
  ...SYSTEM_SPECIALIZED_PROFILE_KEYS,
] as const;
export const BuiltinRoutingProfileKeySchema = z.enum(ALL_BUILTIN_ROUTING_PROFILE_KEYS);
export type BuiltinRoutingProfileKey = z.infer<typeof BuiltinRoutingProfileKeySchema>;

export type SystemRoutingProfileKey = BuiltinRoutingProfileKey;

/** 桥接模态默认匹配的内置辅助策略 */
export const DEFAULT_BRIDGE_PROFILE_BY_MODALITY: Record<
  Exclude<ModalityKey, 'video'>,
  BuiltinRoutingProfileKey
> = {
  image: 'doc.ocr',
  audio: 'speech.asr',
  document: 'doc.ocr',
};

export interface BuiltinProfileConstraintSpec {
  readonly profileGroup: 'chat' | 'specialized';
  readonly lockedRequiredCapabilities: readonly ModelCapability[];
  readonly allowAutoTier: boolean;
  /** 允许的深度思考契约集合（chat.fast 禁止 always_on，系统专用策略锁定 off） */
  readonly allowedThinkingPolicies: readonly ThinkingPolicy[];
  /** 图片模态必须保持原生（chat.multimodal 为 true） */
  readonly requireNativeImage: boolean;
  /** 后台业务调用/触发场景摘要（供管理端策略行辅助展示） */
  readonly bizUsageSummary: string;
}

/** 17 条内置策略系统约束与使用方元数据（前后端与 Seed 唯一真源） */
export const BUILTIN_PROFILE_CONSTRAINTS: Record<
  BuiltinRoutingProfileKey,
  BuiltinProfileConstraintSpec
> = {
  'chat.standard': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: false,
    bizUsageSummary: '含 GEO 长文改写',
  },
  'chat.deep': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: false,
    bizUsageSummary: '',
  },
  'chat.fast': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled'],
    requireNativeImage: false,
    bizUsageSummary: '含企微客服/养熟/线索抽取、素材摘要预估与摘要回退',
  },
  'chat.multimodal': {
    profileGroup: 'chat',
    lockedRequiredCapabilities: ['chat', 'tool_use'],
    allowAutoTier: true,
    allowedThinkingPolicies: ['off', 'user_controlled', 'always_on'],
    requireNativeImage: true,
    bizUsageSummary: '含知识库图片理解、企微发图描述与素材视觉预估',
  },
  'compliance.rewrite': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['chat', 'structured'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '商家文案发布前触发合规改写',
  },
  'compliance.semantic_review': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['chat', 'structured'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '规则命中疑似违规时触发语义复核',
  },
  'compliance.candidate_scorer': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['jev'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '合规改写多候选文案自动择优打分',
  },
  'kb.embedding': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['embedding'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '知识库入库切片与检索向量化',
  },
  'kb.rerank': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['rerank'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '知识库多路召回结果语义精排',
  },
  'doc.ocr': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['ocr'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '知识库 PDF/图片版面解析与对话文档桥接',
  },
  'safety.moderation': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['moderation'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '输入输出文本与图片内容安全审核',
  },
  'media.image_gen': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['image_gen'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '营销海报与种草配图生成与编辑',
  },
  'media.video_gen': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['video_gen'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '商品短视频异步生成',
  },
  'speech.asr': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['asr'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '语音附件转写、视频口播提取与对话音频桥接',
  },
  'speech.tts': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['tts'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '营销口播与外呼语音合成',
  },
  'jev.default': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['jev'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: '双档智能分级语义判别与平台通用轻量裁决',
  },
  'agent.utility': {
    profileGroup: 'specialized',
    lockedRequiredCapabilities: ['chat'],
    allowAutoTier: false,
    allowedThinkingPolicies: ['off'],
    requireNativeImage: false,
    bizUsageSummary: 'Agent 上下文摘要与首轮会话起标题（空链回退 chat.fast）',
  },
};

/** 观测回退尝试轨单项 */
export interface ModelAttemptTrace {
  readonly attempt: number;
  readonly modelKey: string;
  readonly protocol?: ModelWireProtocol;
  readonly status:
    | 'SUCCEEDED'
    | 'FAILED'
    | 'SKIPPED_UNPRICED'
    | 'SKIPPED_CIRCUIT_OPEN'
    | 'SKIPPED_CAPABILITY_LIMIT';
  readonly latencyMs?: number;
  readonly errorCode?: string;
  readonly reason?: string;
}

/** 23 类通信协议中文展示名（从 MODEL_PROTOCOL_MANIFEST 派生） */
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
  image_openai: MODEL_PROTOCOL_MANIFEST.image_openai.label,
  dashscope_image_async: MODEL_PROTOCOL_MANIFEST.dashscope_image_async.label,
  dashscope_video_async: MODEL_PROTOCOL_MANIFEST.dashscope_video_async.label,
  ark_video_async: MODEL_PROTOCOL_MANIFEST.ark_video_async.label,
  zhipu_video_async: MODEL_PROTOCOL_MANIFEST.zhipu_video_async.label,
  asr_openai: MODEL_PROTOCOL_MANIFEST.asr_openai.label,
  dashscope_asr_async: MODEL_PROTOCOL_MANIFEST.dashscope_asr_async.label,
  tts_openai: MODEL_PROTOCOL_MANIFEST.tts_openai.label,
  dashscope_tts: MODEL_PROTOCOL_MANIFEST.dashscope_tts.label,
  realtime_ws: MODEL_PROTOCOL_MANIFEST.realtime_ws.label,
  jev_vllm_score: MODEL_PROTOCOL_MANIFEST.jev_vllm_score.label,
  jev_jina_classify: MODEL_PROTOCOL_MANIFEST.jev_jina_classify.label,
};

/** 6 类供应商预设中文展示名 */
export const MODEL_PROVIDER_PRESET_LABELS: Record<ModelProviderPreset, string> = {
  deepseek: 'DeepSeek 官方',
  aliyun_bailian: '千问',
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
  audio_in: '音频输入',
  video_in: '视频输入',
  file_in: '文档输入',
  tool_use: '工具调用',
  structured: '结构化输出',
  logprobs: '置信度校准',
  embedding: '向量检索',
  rerank: '结果重排',
  ocr: '文档解析',
  moderation: '内容审核',
  image_gen: '图像生成',
  image_edit: '图像编辑',
  video_gen: '视频生成',
  asr: '语音转写',
  tts: '语音合成',
  realtime_voice: '实时语音',
  jev: '轻量裁决',
};

/** 963 思考模式中文展示名 */
export const THINKING_MODE_LABELS: Record<ThinkingMode, string> = {
  none: '不支持思考',
  always_on: '始终开启',
  toggleable: '可开关',
};

/** 963 能力元数据来源中文展示名 */
export const CAPABILITY_SOURCE_LABELS: Record<CapabilitySource, string> = {
  manual: '人工锁定',
  probed: '已实测',
  vendor_native: '厂商原生',
  open_catalog: '开放字典',
  heuristic: '智能推断',
};

/** 963 模态键中文展示名 */
export const MODALITY_KEY_LABELS: Record<ModalityKey, string> = {
  image: '图片理解',
  audio: '音频理解',
  video: '视频理解',
  document: '文档理解',
};

/** 模态履行方式中文展示名 */
export const MODALITY_MODE_LABELS: Record<ModalityFulfillmentMode, string> = {
  OFF: '关闭',
  NATIVE: '全链原生',
  PRO_NATIVE: '仅强链原生',
  BRIDGE: '桥接',
};

/** 963 策略级深度思考契约中文展示名 */
export const THINKING_POLICY_LABELS: Record<ThinkingPolicy, string> = {
  off: '关闭思考',
  user_controlled: '用户可控',
  always_on: '强制开启',
};

/** 963 人工锁定字段中文展示名 */
export const MODEL_LOCKED_FIELD_LABELS: Record<ModelLockedField, string> = {
  capabilities: '能力标签',
  thinkingMode: '思考模式',
  configJson: '规格参数',
};

/** 模型主类型中文展示名 */
export const MODEL_TYPE_LABELS: Record<ModelType, string> = {
  llm: '对话与多模态',
  embedding: '向量检索',
  rerank: '结果重排',
  ocr: '文档解析',
  moderation: '内容审核',
  image_gen: '图像生成',
  video_gen: '视频生成',
  asr: '语音转写',
  tts: '语音合成',
  realtime_voice: '实时语音（预留）',
  jev: '轻量裁决',
};

/** 资源隔离池中文展示名 */
export const MODEL_RESOURCE_POOL_LABELS: Record<ModelResourcePool, string> = {
  standard: '在线实时标准通道',
  priority: '高优实时通道',
  platform: '平台内部通道',
  kb_ingest: '知识库入库专用通道',
  media_async: '媒资异步专用通道',
};

/** 异步模型作业状态中文展示名 */
export const MODEL_ASYNC_JOB_STATUS_LABELS: Record<ModelAsyncJobStatus, string> = {
  PENDING: '提交占位中',
  QUEUED: '排队中',
  RUNNING: '生成中',
  TRANSFERRING: '成品转存中',
  SUCCEEDED: '已完成',
  FAILED: '已失败',
  TIMEOUT: '已超时',
  CANCELLED: '已取消',
};

/** 异步作业能力类型中文展示名 */
export const MODEL_ASYNC_CAPABILITY_FAMILY_LABELS: Record<ModelAsyncCapabilityFamily, string> = {
  'media.image_gen': '图像生成',
  'media.video_gen': '视频生成',
  'speech.asr': '语音转写',
  'speech.tts': '语音合成',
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

/** 结合模型主类型与通信协议，解析该模型资产允许的计费模式（协议级覆写优先于类型默认） */
export function resolveAllowedMeterModes(
  modelType: ModelType,
  protocol?: ModelWireProtocol,
): readonly ('LLM_TOKEN' | 'FLAT_UNIT')[] {
  const protocolOverride = protocol ? MODEL_PROTOCOL_MANIFEST[protocol]?.allowedMeterModes : undefined;
  return protocolOverride ?? MODEL_TYPE_MANIFEST[modelType].allowedMeterModes;
}

/** 结合模型主类型与通信协议，解析该模型资产推荐的默认计费模式 */
export function resolveRecommendedMeterMode(
  modelType: ModelType,
  protocol?: ModelWireProtocol,
): 'LLM_TOKEN' | 'FLAT_UNIT' {
  const protocolOverride = protocol ? MODEL_PROTOCOL_MANIFEST[protocol]?.recommendedMeterMode : undefined;
  return protocolOverride ?? MODEL_TYPE_MANIFEST[modelType].recommendedMeterMode;
}
