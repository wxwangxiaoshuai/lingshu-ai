import type { Readable } from 'node:stream';
import type { z } from 'zod';
import type {
  AgentTraceLink,
  CapabilitySource,
  ThinkingMode,
  ChargingStrategy,
  EffectiveCapabilities,
  FileId,
  HoldId,
  JevEngineTier,
  JsonRepairLevel,
  MeteringUsageInput,
  ModelAsyncCapabilityFamily,
  ModelAsyncJobId,
  ModelAsyncJobStatus,
  ModelAttemptTrace,
  ModelBillingMode,
  ModelCapability,
  ModelComplexityTier,
  ModelConfigJson,
  ModelDriftCheckStatus,
  ModelProviderId,
  ModelProviderPreset,
  ModelResourcePool,
  ModelTarget,
  ModelTrafficLane,
  ModelType,
  ModelWireProtocol,
  PricingMeterMode,
  RoutingMode,
  TenantContext,
  TenantId,
  TierDecisionSource,
  TraceId,
} from '@lingshu/shared';
import type { NormalizedTokenUsage } from './domain/token-normalizer.js';
import type { MergedParams } from './domain/param-merger.js';

export interface ChatContentPartText {
  readonly type: 'text';
  readonly text: string;
  /** 透传 Prompt 缓存提示（Anthropic 映射为 ephemeral cacheControl） */
  readonly cacheable?: boolean;
}

export interface ChatContentPartImage {
  readonly type: 'image';
  readonly imageUrl: string;
  readonly mimeType?: string;
}

export interface ChatContentPartAudio {
  readonly type: 'audio';
  readonly dataBase64: string;
  readonly format: 'wav' | 'mp3' | 'm4a' | 'ogg' | 'flac' | 'webm';
}

export interface ChatContentPartVideo {
  readonly type: 'video';
  readonly videoUrl: string;
  readonly mimeType?: string;
}

export interface ChatContentPartFile {
  readonly type: 'file';
  readonly fileUrl?: string;
  readonly fileDataBase64?: string;
  readonly fileName: string;
  readonly mimeType: string;
}

export type ChatContentPart =
  | ChatContentPartText
  | ChatContentPartImage
  | ChatContentPartAudio
  | ChatContentPartVideo
  | ChatContentPartFile;

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly ChatContentPart[];
  readonly cacheable?: boolean;
  readonly toolCallId?: string;
  /** F-01：assistant 历史消息中回传上一轮模型发出的工具调用列表 */
  readonly toolCalls?: readonly ChatToolCall[];
  /** F-01：tool 结果消息关联的工具名（避免协议驱动硬编码 'tool'） */
  readonly toolName?: string;
}

export interface ChatToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
  /** 外部连接器工具（MCP / HTTP-to-MCP）归一化后的原始 JSON Schema，优先级高于 parameters（D7/P0-2） */
  readonly rawJsonSchema?: Record<string, unknown>;
}

export interface ChatToolCall {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
}

export interface ChatCommonRequest<T = string> {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly messages: readonly ChatMessage[];
  readonly outputSchema?: z.ZodType<T>;
  readonly tools?: readonly ChatToolDefinition[];
  readonly temperature?: number;
  readonly topP?: number;
  readonly maxOutputTokens?: number;
  readonly timeoutMs?: number;
  readonly enableThinking?: boolean;
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  /** CHG-05：复合业务聚合子调用计费上下文（如 kb.ingest VLM 描述），跳过独立 Hold/Commit */
  readonly billingContext?: SubCallBillingContext;
  /** 960：Agent 链路对账标识（写入 model_invocation_logs.agent_trace_json） */
  readonly agentTrace?: AgentTraceLink;
  /** 955 预留：会话粘滞路由键（透传 sessionId，本期不参与路由计算） */
  readonly affinityKey?: string;
  readonly signal?: AbortSignal;
}

export type ChatInvokeRequest<T = string> = ChatCommonRequest<T>;
export type ChatStreamRequest<T = string> = ChatCommonRequest<T>;

export interface ModelExecutionMeta {
  readonly invocationId: string;
  readonly modelKey: string;
  readonly protocol: ModelWireProtocol;
  readonly routingMode: RoutingMode | null;
  readonly resolvedTier: ModelComplexityTier | null;
  readonly tierDecisionSource: TierDecisionSource;
  readonly usage: NormalizedTokenUsage;
  readonly latencyMs: number;
  readonly ttftMs?: number;
  readonly chargedPoints: number;
  readonly costCnyMicros: number;
  readonly jsonRepairLevel?: JsonRepairLevel;
  readonly jevEngineTier?: JevEngineTier;
  readonly thinkingApplied?: 'on' | 'off' | 'inherit';
  readonly attempts: readonly ModelAttemptTrace[];
}

export interface ChatInvokeResult<T = string> {
  readonly text: string;
  readonly reasoningText?: string;
  readonly object?: T;
  readonly toolCalls: readonly ChatToolCall[];
  readonly meta: ModelExecutionMeta;
  /** CHG-05：聚合子调用或独立结算时的计费摘要 */
  readonly billingSummary?: ModalityBillingSummary;
}

export type ChatStreamChunk<T = string> =
  | { readonly type: 'reasoning-delta'; readonly delta: string }
  | { readonly type: 'text-delta'; readonly delta: string; readonly partialObject?: Partial<T> }
  | { readonly type: 'tool-call'; readonly toolCall: ChatToolCall }
  | {
      readonly type: 'finish';
      readonly text: string;
      readonly reasoningText?: string;
      readonly object?: T;
      readonly toolCalls: readonly ChatToolCall[];
      readonly meta: ModelExecutionMeta;
    };

export interface JevChoiceOption<K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly description?: string;
}

export interface JevChoiceRequest<K extends string = string> {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly options: readonly JevChoiceOption<K>[];
  readonly temperature?: number;
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface JevChoiceResult<K extends string = string> {
  readonly winnerKey: K;
  readonly confidenceBps: number;
  readonly probabilities: Record<K, number>;
  readonly calibrated: boolean;
  readonly engineTier: JevEngineTier;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta: ModelExecutionMeta;
}

export interface JevNoulRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface JevNoulResult {
  readonly passed: boolean;
  readonly confidenceBps: number;
  readonly calibrated: boolean;
  readonly engineTier: JevEngineTier;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta: ModelExecutionMeta;
}

export interface JevScoreRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  /** 可选自定义有序评分标尺（2~26 档，缺省为 S1~S5 五档量表） */
  readonly criteria?: readonly JevChoiceOption[];
  readonly minScore?: number;
  readonly maxScore?: number;
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface JevScoreResult {
  /** 归一化万分比得分 0..10000 */
  readonly scoreBps: number;
  readonly confidenceBps: number;
  readonly calibrated: boolean;
  readonly engineTier: JevEngineTier;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta: ModelExecutionMeta;
}

export interface DecryptedProviderDomainOverride {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly customHeaders?: Record<string, string>;
}

/** 963 统一厂商账号解密态（存 config-cache，供 candidate-planner 与 async-job-engine 按能力域物化） */
export interface DecryptedProviderAccount {
  readonly id: ModelProviderId;
  readonly providerCode: string;
  readonly displayName: string;
  readonly preset: ModelProviderPreset;
  readonly customProtocol: ModelWireProtocol | null;
  readonly customBaseUrl: string | null;
  readonly apiKey: string;
  readonly customHeaders: Record<string, string>;
  readonly capabilityOverrides: Partial<Record<ModelType, DecryptedProviderDomainOverride>>;
  readonly defaultTimeoutMs: number;
}

export interface DecryptedProviderConfig {
  readonly id: ModelProviderId;
  readonly providerCode: string;
  readonly displayName: string;
  readonly preset: ModelProviderPreset;
  readonly protocol: ModelWireProtocol;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly customHeaders: Record<string, string>;
  readonly defaultTimeoutMs: number;
}

export interface DiscoveredVendorModel {
  readonly providerModelId: string;
  readonly suggestedSlug: string;
  readonly suggestedDisplayName: string;
  readonly inferredModelType: ModelType;
  readonly inferredCapabilities: readonly ModelCapability[];
  readonly defaultConfigJson: ModelConfigJson;
}

/** 963 统一厂商四层发现引擎输出的单个模型（未叠加已挂载状态，由控制面合并） */
export interface DiscoveredUnifiedModel {
  readonly providerModelId: string;
  readonly suggestedSlug: string;
  readonly suggestedDisplayName: string;
  readonly modelType: ModelType;
  readonly effectiveProtocol: ModelWireProtocol;
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly capabilitySource: CapabilitySource;
  /** 955 上游原生或 L2 字典提取的上下文窗口大小（Token） */
  readonly contextWindowTokens?: number;
  readonly defaultConfigJson: ModelConfigJson;
  /** 该能力域独立凭证未配置（如阿里云内容安全 AK/SK），前端提示补充 */
  readonly isCredentialMissing: boolean;
}

export interface DiscoveredUnifiedDomainStatus {
  readonly domain: ModelType;
  readonly ok: boolean;
  /** 955 结构化巡检状态码（防多域误报） */
  readonly checkStatus: ModelDriftCheckStatus;
  readonly modelCount: number;
  readonly message?: string;
}

/** 955 上游模型漂移巡检汇总结果 */
export interface ModelDriftSweepResult {
  readonly scannedProviders: number;
  readonly skippedProviders: number;
  readonly failedProviders: number;
  readonly missingCount: number;
  readonly capabilityDriftCount: number;
  readonly newlyDetectedCount: number;
  readonly checkedAt: string;
}

export interface DiscoveredUnifiedResult {
  readonly catalogStatus: { readonly state: 'SYNCED' | 'DEGRADED'; readonly syncedAt?: string; readonly message?: string };
  readonly domains: readonly DiscoveredUnifiedDomainStatus[];
  readonly models: readonly DiscoveredUnifiedModel[];
}

export interface DiscoveredVendorModelsResult {
  readonly supported: boolean;
  readonly reasonCode?: 'DISCOVERY_NOT_SUPPORTED' | 'UPSTREAM_ERROR';
  readonly message?: string;
  readonly models: readonly DiscoveredVendorModel[];
}

/** 978/933 复合业务子调用或平台豁免计费上下文（如 kb.ingest 聚合子调用、TRIAL 免费试写平台豁免） */
export type SubCallBillingContext =
  | {
      readonly mode: 'AGGREGATE_TO_PARENT';
      /** 父业务键（如 kb.ingest） */
      readonly parentBizKey: string;
      /** 父级 995 预冻结单 ID（用于对账归因） */
      readonly parentHoldId: string;
    }
  | {
      /** 933：平台豁免扣费（如 TRIAL 免费试写配额内，仅记租户级 COGS、跳过用户 Hold） */
      readonly mode: 'PLATFORM_WAIVED';
      readonly reason: string;
    };

/** 978 多模态原语统一执行元信息 */
export interface ModalityExecutionMeta {
  readonly invocationId: string;
  readonly modelKey: string;
  readonly protocol: ModelWireProtocol;
  readonly usage: NormalizedTokenUsage;
  readonly latencyMs: number;
  readonly attempts: readonly ModelAttemptTrace[];
}

/** 978 多模态原语统一计费摘要 */
export interface ModalityBillingSummary {
  readonly billingMode: ModelBillingMode;
  readonly points: number;
  readonly costCnyMicros: number;
}

/** 978 Embedding 原语契约 */
export interface EmbeddingEmbedRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly text: string;
  readonly dimensions?: number;
  readonly normalizeL2?: boolean;
  readonly billingContext?: SubCallBillingContext;
  readonly signal?: AbortSignal;
}

export interface EmbeddingEmbedResult {
  readonly vector: readonly number[];
  readonly dimensions: number;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

export interface EmbeddingEmbedBatchRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly texts: readonly string[];
  readonly dimensions?: number;
  readonly normalizeL2?: boolean;
  readonly billingContext?: SubCallBillingContext;
  readonly signal?: AbortSignal;
}

export interface EmbeddingEmbedBatchResult {
  readonly vectors: readonly (readonly number[])[];
  readonly dimensions: number;
  readonly batchCount: number;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

/** 978 Rerank 原语契约 */
export interface RerankRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly query: string;
  readonly documents: readonly string[];
  readonly topN?: number;
  readonly returnDocuments?: boolean;
  readonly billingContext?: SubCallBillingContext;
  readonly signal?: AbortSignal;
}

export interface RerankResultItem {
  readonly index: number;
  readonly relevanceScore: number;
  readonly relevanceBps: number;
  readonly document?: string;
}

export interface RerankResult {
  readonly results: readonly RerankResultItem[];
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

/** 978 OCR 原语契约 */
export type OcrEngineType = 'paddleocr' | 'zhipu_layout' | 'cloud_aliyun' | 'vlm_fallback';

export interface OcrParseSource {
  readonly cosFileId?: FileId;
  readonly signedUrl?: string;
  readonly buffer?: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string;
}

/** CHG-03：OCR 版面解析提取的内嵌图片结构（向后兼容扩展） */
export interface OcrExtractedImage {
  readonly imageId?: string;
  readonly url?: string;
  readonly base64?: string;
  readonly mimeType?: string;
  readonly caption?: string;
  readonly bbox?: readonly number[];
}

export interface OcrPageBlock {
  readonly pageNumber: number;
  readonly content: string;
  readonly tables?: readonly string[];
  readonly extractedImages?: readonly OcrExtractedImage[];
}

export interface OcrParseRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly source: OcrParseSource;
  readonly outputFormat?: 'markdown' | 'plain_text' | 'structured_json';
  readonly pageRange?: { readonly start: number; readonly end: number };
  readonly estimatedPages?: number;
  readonly billingContext?: SubCallBillingContext;
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface OcrParseResult {
  readonly markdown: string;
  readonly pages: readonly OcrPageBlock[];
  readonly pageCount: number;
  readonly engineType: OcrEngineType;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

/** 978 Moderation 原语契约 */
export type ModerationDecision = 'pass' | 'review' | 'block';

export type ModerationCategoryKey = 'porn' | 'politics' | 'violence' | 'illegal' | 'qr_risk' | 'other';

export interface ModerationCategoryScore {
  readonly category: ModerationCategoryKey;
  readonly label: string;
  readonly scoreBps: number;
  readonly flagged: boolean;
}

export type ModerationItem =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly cosFileId?: FileId;
      readonly imageUrl?: string;
      readonly mimeType?: string;
    }
  | { readonly type: 'file'; readonly fileUrl: string };

export interface ModerationCheckRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly items: readonly ModerationItem[];
  readonly policyProfile?: {
    readonly reviewBps?: number;
    readonly blockBps?: number;
  };
  readonly billingContext?: SubCallBillingContext;
  /** 仅 KB 入库与切片改正文传 true，排除 direction === 'output' 的输出审核模型；playground 与媒资复检不传 */
  readonly inputModerationOnly?: boolean;
  readonly signal?: AbortSignal;
}

export interface ModerationCheckResult {
  readonly upstreamRequestId?: string;
  readonly decision: ModerationDecision;
  readonly categories: readonly ModerationCategoryScore[];
  readonly reasonSummary: string;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

/** 985/995 计费对接 Port（由 apps/api 显式注入，避免循环依赖） */
export interface ModelBillingPort {
  releaseConfirmedFailure?(ctx: TenantContext, holdId: string, actionId: string, reason: string): Promise<void>;
  bindModelDispatch?(ctx: TenantContext, input: { holdId: string; actionId: string }, tx?: import('@lingshu/db').TenantTx): Promise<boolean>;
  markInterrupted?(ctx: TenantContext, input: { holdId: string; actionId: string }): Promise<boolean>;

  getActiveMeterPolicy(meterKey: string): Promise<{
    readonly active: boolean;
    readonly freeOnFailure: boolean;
    readonly mode?: PricingMeterMode;
    /** 965：对外扣分策略（PLATFORM_ABSORBED 时普通租户跳过 Hold 仅记租户级 COGS） */
    readonly chargeStrategy?: ChargingStrategy;
  }>;

  estimateAndHold(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly idempotencyKey: string;
      readonly estimatedUsage: MeteringUsageInput;
      readonly ttlSeconds?: number;
      readonly bizRefId?: string;
    },
  ): Promise<{ readonly holdId: string; readonly estimatedPoints?: number }>;

  settleCommit(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly actualUsage: MeteringUsageInput;
    },
  ): Promise<{ readonly ledgerId?: string; readonly actualPoints: number; readonly costCnyMicros: number }>;

  releaseHold(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly failureReason: string;
      readonly forceCancel: boolean;
    },
  ): Promise<void>;

  /** 978 新增：聚合子调用实算（纯读 985 ACTIVE 规则 + calculateUsageMetering，不触碰 995 账本） */
  calculateSubCallMetering(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly actualUsage: MeteringUsageInput;
    },
  ): Promise<{ readonly points: number; readonly costCnyMicros: number }>;

  calculatePlatformCost(input: {
    readonly meterKey: string;
    readonly actualUsage: MeteringUsageInput;
  }): Promise<{ readonly costCnyMicros: number } | null>;

  /** 978 新增：透传 985/995 长程任务 Hold 心跳续约 */
  renewHold(
    ctx: TenantContext,
    input: { readonly holdId: string; readonly extendSeconds: number; readonly maxLifetimeSeconds?: number },
  ): Promise<{ readonly renewed: boolean; readonly status: string }>;
}

/**
 * 978 新增：租户隔离的 COS 文件解析 Port（由 apps/api 复用 993 FileQueryPort 注入 PipelineDeps）
 * 强制以 ctx.tenantId 显式校验文件归属，杜绝跨租户 cosFileId 越权访问（IDOR）
 */
export interface ModelFileResolverPort {
  resolveFileForInference(
    ctx: TenantContext,
    fileId: FileId,
  ): Promise<{
    readonly signedUrl: string;
    readonly mimeType: string;
    readonly sizeBytes: number;
    readonly fileName?: string;
  }>;
}

/** 可插拔输入合规门禁 Port */
export interface ModelInputGuardPort {
  checkInput(ctx: TenantContext, text: string): Promise<void>;
}

/** 977 新增：异步模型轮询队列 Port（适配 981 JobQueuePort） */
export interface ModelAsyncQueuePort {
  enqueuePollJob(input: {
    readonly jobId: ModelAsyncJobId;
    readonly tenantId: TenantId;
    readonly traceId: TraceId;
    readonly delayMs: number;
    readonly priority?: number;
    readonly attempts: 1;
  }): Promise<void>;
}

/** 977 新增：成品媒资租户隔离流式转存 Port（适配 993 FileService + FileQueryPort） */
export interface ModelMediaStoragePort {
  transferFromStream(
    ctx: TenantContext,
    input: {
      readonly bizScene: 'generated_media' | 'generated_audio';
      readonly fileName: string;
      readonly mimeType: string;
      readonly stream: Readable;
      readonly contentLength?: number;
      readonly maxSizeBytes: number;
      readonly idempotencyKey: string;
    },
  ): Promise<{ readonly fileId: FileId; readonly sizeBytes: number; readonly mimeType: string }>;

  quarantineFile(tenantId: TenantId, fileId: FileId): Promise<void>;

  getSignedReadUrl(tenantId: TenantId, fileId: FileId, ttlSeconds?: number,actor?:TenantContext): Promise<{ readonly url: string }>;
}

/** 977 新增：异步作业产出 COS 文件元数据（仅存 fileId，绝不透出上游临时裸链） */
export interface ModelAsyncJobOutputFile {
  readonly fileId: FileId;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly hasAudio?: boolean;
  readonly role?: 'primary' | 'cover';
}

export interface AsyncJobHandle {
  readonly jobId: ModelAsyncJobId;
  readonly status: ModelAsyncJobStatus;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly modelKey: string | null;
  readonly estimatedPoints?: number;
  readonly createdAt: string;
}

export interface ModelAsyncJobSnapshot {
  readonly jobId: ModelAsyncJobId;
  readonly tenantId: TenantId;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly status: ModelAsyncJobStatus;
  readonly callMode: 'profile' | 'model';
  readonly profileKey: string | null;
  readonly modelKey: string | null;
  readonly protocol: ModelWireProtocol | null;
  readonly vendorTaskId: string | null;
  readonly billingMode: ModelBillingMode;
  readonly holdId: HoldId | null;
  readonly billingMultiplierBps: number;
  readonly cancelRequested: boolean;
  readonly bizType: string | null;
  readonly bizRefId: string | null;
  readonly retriedFromJobId: ModelAsyncJobId | null;
  readonly inputSummary: Record<string, unknown>;
  readonly outputFiles: readonly ModelAsyncJobOutputFile[];
  readonly result: Record<string, unknown> | null;
  readonly usage: Record<string, unknown> | null;
  readonly billingSummary: Record<string, unknown> | null;
  readonly fallbackTrace: readonly ModelAttemptTrace[];
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly pollCount: number;
  readonly transferAttempts: number;
  readonly nextPollAt: string | null;
  readonly expiresAt: string;
  readonly finishedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ModelAsyncJobDoneEvent {
  readonly jobId: ModelAsyncJobId;
  readonly tenantId: TenantId;
  readonly traceId: TraceId;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly status: 'SUCCEEDED' | 'FAILED' | 'TIMEOUT' | 'CANCELLED';
  readonly bizType: string | null;
  readonly bizRefId: string | null;
  readonly outputFiles: readonly ModelAsyncJobOutputFile[];
  readonly result: Record<string, unknown> | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  /** 本次异步作业实际扣减积分（SUCCEEDED 时供父业务如 agent_runs 归因累加） */
  readonly chargedPoints?: number;
  readonly finishedAt: string;
}

export interface MediaImageRef {
  readonly cosFileId?: FileId;
  readonly imageUrl?: string;
}

export interface ImageGenSubmitRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly negativePrompt?: string;
  readonly referenceImages?: readonly MediaImageRef[];
  readonly maskImage?: MediaImageRef;
  readonly aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
  readonly size?: string;
  readonly quality?: 'standard' | 'hd' | 'ultra';
  readonly n?: number;
  readonly seed?: number;
  readonly watermark?: boolean;
  readonly billingContext?: SubCallBillingContext;
  readonly bizType?: string;
  readonly bizRefId?: string;
}

export interface VideoGenSubmitRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly firstFrame?: MediaImageRef;
  readonly lastFrame?: MediaImageRef;
  readonly referenceImages?: readonly MediaImageRef[];
  readonly durationSeconds?: number;
  readonly resolution?: '480p' | '720p' | '1080p';
  readonly aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
  readonly generateAudio?: boolean;
  readonly seed?: number;
  readonly watermark?: boolean;
  readonly billingContext?: SubCallBillingContext;
  readonly bizType?: string;
  readonly bizRefId?: string;
}

export interface AsrAudioSource {
  readonly cosFileId?: FileId;
  readonly signedUrl?: string;
  readonly buffer?: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string;
}

export interface AsrTranscribeRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly source: AsrAudioSource;
  readonly languageHint?: string;
  readonly enableDiarization?: boolean;
  readonly hotwords?: readonly string[];
  readonly estimatedDurationSeconds?: number;
  readonly billingContext?: SubCallBillingContext;
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface AsrAsyncSubmitRequest extends Omit<AsrTranscribeRequest, 'signal'> {
  readonly bizType?: string;
  readonly bizRefId?: string;
}

export interface AsrTranscribeResult {
  readonly text: string;
  readonly segments: ReadonlyArray<{
    readonly startMs: number;
    readonly endMs: number;
    readonly text: string;
    readonly speakerId?: string;
  }>;
  readonly language?: string;
  readonly durationMs: number;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

export interface TtsSynthesizeRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly text: string;
  readonly voiceId?: string;
  readonly speed?: number;
  readonly format?: 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac';
  readonly sampleRate?: number;
  readonly saveToCos?: boolean;
  readonly vendorExtras?: Record<string, unknown>;
  readonly billingContext?: SubCallBillingContext;
  readonly agentTrace?: AgentTraceLink;
  readonly signal?: AbortSignal;
}

export interface TtsAsyncSubmitRequest extends Omit<TtsSynthesizeRequest, 'signal' | 'saveToCos'> {
  readonly bizType?: string;
  readonly bizRefId?: string;
}

export interface TtsSynthesizeResult {
  readonly fileId?: FileId;
  readonly audioBuffer?: Buffer;
  readonly mimeType: string;
  readonly durationMs?: number;
  readonly billedChars: number;
  readonly charCountMode: 'unicode' | 'cjk_double';
  readonly voiceId: string;
  readonly voiceFallbackApplied: boolean;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

export interface ModelAsyncJobCompletionRegistry {
  register(bizType: string, handler: (event: ModelAsyncJobDoneEvent) => Promise<void>): void;
  dispatch(event: ModelAsyncJobDoneEvent): Promise<void>;
}

/** 协议底层执行结果 */
export interface ProtocolTextOutput {
  readonly text: string;
  readonly reasoningText?: string;
  readonly toolCalls: readonly ChatToolCall[];
  readonly usage: NormalizedTokenUsage;
  readonly topLogprobs?: ReadonlyArray<{ readonly token: string; readonly logprob: number }>;
}

export type ProtocolStreamPart =
  | { readonly type: 'reasoning-delta'; readonly delta: string }
  | { readonly type: 'text-delta'; readonly delta: string }
  | { readonly type: 'tool-call'; readonly toolCall: ChatToolCall }
  | { readonly type: 'finish'; readonly usage: NormalizedTokenUsage };

/** 可替换协议执行器（便于真库集成测试注入本地 Mock 上游） */
export interface ProtocolExecutor {
  generateText(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly messages: readonly ChatMessage[];
    readonly tools?: readonly ChatToolDefinition[];
    readonly params: MergedParams;
    readonly requestLogprobs?: boolean;
    readonly signal: AbortSignal;
  }): Promise<ProtocolTextOutput>;

  streamText(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly messages: readonly ChatMessage[];
    readonly tools?: readonly ChatToolDefinition[];
    readonly params: MergedParams;
    readonly signal: AbortSignal;
  }): AsyncIterable<ProtocolStreamPart>;
}

/** 只读媒资路由与用量估价请求（供能力自省与 open_media 动态预检共用） */
export interface MediaRouteEstimateRequest {
  readonly mediaKind: 'image' | 'video' | 'speech';
  readonly profileKey?: string;
  readonly n?: number;
  readonly quality?: 'standard' | 'hd' | 'ultra';
  readonly durationSeconds?: number;
  readonly resolution?: '480p' | '720p' | '1080p';
  readonly generateAudio?: boolean;
  readonly text?: string;
  readonly textLength?: number;
}

/** 只读媒资路由与用量估价结果 */
export interface MediaRouteEstimateResult {
  readonly available: boolean;
  readonly unavailableReason?: string;
  readonly modelKey?: string;
  readonly estimatedUnits?: number;
  readonly platformAbsorbed?: boolean;
}

export interface ModelRuntimeClient {
  /** 956：解析路由策略的实时有效能力（含四模态运行态、桥接指纹、思考三态与有效上下文窗口） */
  resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities>;
  /** 945：只读解析媒资路由可用性与参数级计费单位（零 Hold、零外调） */
  estimateMediaRoute?(ctx: TenantContext, req: MediaRouteEstimateRequest): Promise<MediaRouteEstimateResult>;
  readonly chat: {
    estimateHold?<T>(ctx: TenantContext, req: ChatInvokeRequest<T>): Promise<number>;
    invoke<T = string>(ctx: TenantContext, req: ChatInvokeRequest<T>): Promise<ChatInvokeResult<T>>;
    stream<T = string>(ctx: TenantContext, req: ChatStreamRequest<T>): AsyncIterable<ChatStreamChunk<T>>;
  };
  readonly jev: {
    choice<K extends string>(ctx: TenantContext, req: JevChoiceRequest<K>): Promise<JevChoiceResult<K>>;
    noul(ctx: TenantContext, req: JevNoulRequest): Promise<JevNoulResult>;
    score(ctx: TenantContext, req: JevScoreRequest): Promise<JevScoreResult>;
  };
  readonly embedding: {
    embed(ctx: TenantContext, req: EmbeddingEmbedRequest): Promise<EmbeddingEmbedResult>;
    embedBatch(ctx: TenantContext, req: EmbeddingEmbedBatchRequest): Promise<EmbeddingEmbedBatchResult>;
  };
  readonly rerank: {
    rerank(ctx: TenantContext, req: RerankRequest): Promise<RerankResult>;
  };
  readonly ocr: {
    parse(ctx: TenantContext, req: OcrParseRequest): Promise<OcrParseResult>;
  };
  readonly moderation: {
    check(ctx: TenantContext, req: ModerationCheckRequest): Promise<ModerationCheckResult>;
  };
  readonly media: {
    submitImageJob(ctx: TenantContext, req: ImageGenSubmitRequest): Promise<AsyncJobHandle>;
    submitVideoJob(ctx: TenantContext, req: VideoGenSubmitRequest): Promise<AsyncJobHandle>;
    getJob(ctx: TenantContext, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>;
    cancelJob(ctx: TenantContext, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>;
  };
  readonly speech: {
    transcribe(ctx: TenantContext, req: AsrTranscribeRequest): Promise<AsrTranscribeResult>;
    submitTranscribeJob(ctx: TenantContext, req: AsrAsyncSubmitRequest): Promise<AsyncJobHandle>;
    synthesize(ctx: TenantContext, req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>;
    submitSynthesizeJob(ctx: TenantContext, req: TtsAsyncSubmitRequest): Promise<AsyncJobHandle>;
  };
  readonly realtimeVoice: {
    connect(ctx: TenantContext): Promise<never>;
  };
  readonly asyncOps: {
    processPollTick(jobId: ModelAsyncJobId): Promise<void>;
    reconcileStaleJobs(batchSize?: number): Promise<{
      readonly timedOut: number;
      readonly cleanedPending: number;
      readonly reEnqueued: number;
    }>;
    retryJobPlatform(
      jobId: ModelAsyncJobId,
      actor: { readonly userId: TenantContext['userId']; readonly traceId: TraceId },
    ): Promise<AsyncJobHandle>;
    releaseStuckHoldPlatform(
      jobId: ModelAsyncJobId,
      actor: { readonly userId: TenantContext['userId']; readonly traceId: TraceId; readonly reason?: string },
    ): Promise<ModelAsyncJobSnapshot>;
    resolveUnknownDispatchPlatform(
      jobId: ModelAsyncJobId,
      actor: { readonly userId: TenantContext['userId']; readonly traceId: TraceId },
      command: import('@lingshu/shared').ResolveUnknownDispatchCommand,
    ): Promise<ModelAsyncJobSnapshot>;
    readonly completionRegistry: ModelAsyncJobCompletionRegistry;
  };
  readonly adminOps: {
    probeProvider(provider: DecryptedProviderConfig): Promise<{ ok: boolean; latencyMs: number; errorReason?: string }>;
    discoverVendorModels(provider: DecryptedProviderConfig): Promise<DiscoveredVendorModelsResult>;
    probeUnifiedProvider(
      account: DecryptedProviderAccount,
      probeDomain?: ModelType,
    ): Promise<{ ok: boolean; latencyMs: number; errorReason?: string; domain: ModelType | null }>;
    discoverUnifiedProvider(
      account: DecryptedProviderAccount,
      options?: { readonly domain?: ModelType | 'all'; readonly timeoutMs?: number },
    ): Promise<DiscoveredUnifiedResult>;
    /** 955 上游模型漂移共享巡检执行器（带分布式锁、有界并发 4 与按域隔离防误报） */
    sweepModelDrifts(options?: { readonly providerId?: string }): Promise<ModelDriftSweepResult>;
    refreshOpenCatalog(): Promise<{
      readonly state: 'SYNCED' | 'DEGRADED';
      readonly syncedAt?: string;
      readonly modelCount: number;
      readonly message?: string;
    }>;
    probeCapabilities(
      actor: { readonly userId: TenantContext['userId']; readonly traceId: TraceId },
      targets: ReadonlyArray<{
        readonly provider: DecryptedProviderConfig;
        readonly providerModelId: string;
        readonly modelKeyForLog: string;
        readonly items?: ReadonlyArray<'tool_use' | 'structured' | 'vision' | 'thinking_toggle' | 'audio_in'>;
      }>,
    ): Promise<
      ReadonlyArray<{
        readonly providerModelId: string;
        readonly results: Partial<
          Record<
            'tool_use' | 'structured' | 'vision' | 'thinking_toggle' | 'audio_in',
            {
              readonly status: 'supported' | 'unsupported' | 'error';
              readonly errorReason?: string;
              readonly thinkingModeDetected?: ThinkingMode;
            }
          >
        >;
      }>
    >;
  };
}

export interface RateLimitConfig {
  readonly maxConcurrency: number;
  readonly rpmLimit: number;
  readonly tpmLimit: number;
}

export interface ResolvedModelCandidate {
  readonly modelKey: string;
  readonly providerModelId: string;
  readonly modelType: ModelType;
  readonly thinkingMode: ThinkingMode;
  readonly capabilities: readonly ModelCapability[];
  readonly configJson: ModelConfigJson;
  readonly maxOutputTokens: number;
  readonly provider: DecryptedProviderConfig;
  readonly mergedParams: MergedParams;
}

export interface CandidateResolutionPlan {
  readonly callMode: 'profile' | 'model';
  readonly profileKey: string | null;
  readonly routingMode: RoutingMode | null;
  readonly resolvedTier: ModelComplexityTier | null;
  readonly tierDecisionSource: TierDecisionSource;
  readonly pool: ModelResourcePool;
  readonly totalTimeoutMs: number;
  readonly estimatedInputTokens: number;
  readonly rateLimits: RateLimitConfig;
  readonly circuitPolicy: { readonly failureThreshold: number; readonly cooldownSeconds: number };
  readonly enableOutputModeration?: boolean;
  readonly allowVoiceFallback?: boolean;
  /** 955 流量泳道（primary 主链 / canary 灰度） */
  readonly trafficLane: ModelTrafficLane;
  /** 955 会话粘滞是否命中（灰度泳道或未启用粘滞时为 null） */
  readonly stickyHit: boolean | null;
  /** 955 主链粘滞写回配置（仅主链且开启粘滞且有 affinityKey 时非空） */
  readonly stickyConfig?: {
    readonly tenantId: TenantId;
    readonly profileKey: string;
    readonly tier: 'fixed' | 'fast' | 'pro';
    readonly affinityKey: string;
    readonly ttlSeconds: number;
  } | null;
  /** 955 灰度目标模型 Key（用于执行成功后判断是否发生了灰度回退主链） */
  readonly canaryModelKey?: string | null;
  /** 955 JEV 语义复杂度分流单次裁决耗时（ms，仅调用 customRouter 时有值） */
  readonly tierDecisionLatencyMs?: number | null;
  readonly candidates: readonly ResolvedModelCandidate[];
}
