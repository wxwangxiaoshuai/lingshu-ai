import type { z } from 'zod';
import type {
  FileId,
  JsonRepairLevel,
  MeteringUsageInput,
  ModelAttemptTrace,
  ModelBillingMode,
  ModelCapability,
  ModelComplexityTier,
  ModelConfigJson,
  ModelProviderId,
  ModelProviderPreset,
  ModelResourcePool,
  ModelTarget,
  ModelType,
  ModelWireProtocol,
  PricingMeterMode,
  RoutingMode,
  TenantContext,
  TierDecisionSource,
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

export type ChatContentPart = ChatContentPartText | ChatContentPartImage;

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string | readonly ChatContentPart[];
  readonly cacheable?: boolean;
  readonly toolCallId?: string;
}

export interface ChatToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: z.ZodTypeAny;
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
  readonly reasoningEffort?: 'low' | 'medium' | 'high';
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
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
  readonly attempts: readonly ModelAttemptTrace[];
}

export interface ChatInvokeResult<T = string> {
  readonly text: string;
  readonly reasoningText?: string;
  readonly object?: T;
  readonly toolCalls: readonly ChatToolCall[];
  readonly meta: ModelExecutionMeta;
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
  readonly signal?: AbortSignal;
}

export interface JevChoiceResult<K extends string = string> {
  readonly winnerKey: K;
  readonly confidenceBps: number;
  readonly probabilities: Record<K, number>;
  readonly calibrated: boolean;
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
  readonly signal?: AbortSignal;
}

export interface JevNoulResult {
  readonly passed: boolean;
  readonly confidenceBps: number;
  readonly calibrated: boolean;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta: ModelExecutionMeta;
}

export interface JevScoreRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly minScore?: number;
  readonly maxScore?: number;
  readonly guardMode?: 'enforce' | 'bypass_for_compliance';
  readonly signal?: AbortSignal;
}

export interface JevScoreResult {
  /** 归一化万分比得分 0..10000 */
  readonly scoreBps: number;
  readonly confidenceBps: number;
  readonly calibrated: boolean;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta: ModelExecutionMeta;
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

export interface DiscoveredVendorModelsResult {
  readonly supported: boolean;
  readonly reasonCode?: 'DISCOVERY_NOT_SUPPORTED' | 'UPSTREAM_ERROR';
  readonly message?: string;
  readonly models: readonly DiscoveredVendorModel[];
}

/** 978 复合业务聚合子调用计费上下文（如 kb.ingest） */
export interface SubCallBillingContext {
  readonly mode: 'AGGREGATE_TO_PARENT';
  /** 父业务键（如 kb.ingest） */
  readonly parentBizKey: string;
  /** 父级 995 预冻结单 ID（用于对账归因） */
  readonly parentHoldId: string;
}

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

export interface OcrPageBlock {
  readonly pageNumber: number;
  readonly content: string;
  readonly tables?: readonly string[];
}

export interface OcrParseRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly source: OcrParseSource;
  readonly outputFormat?: 'markdown' | 'plain_text' | 'structured_json';
  readonly pageRange?: { readonly start: number; readonly end: number };
  readonly estimatedPages?: number;
  readonly billingContext?: SubCallBillingContext;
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
    };

export interface ModerationCheckRequest {
  readonly target: ModelTarget;
  readonly idempotencyKey: string;
  readonly items: readonly ModerationItem[];
  readonly policyProfile?: {
    readonly reviewBps?: number;
    readonly blockBps?: number;
  };
  readonly billingContext?: SubCallBillingContext;
  readonly signal?: AbortSignal;
}

export interface ModerationCheckResult {
  readonly decision: ModerationDecision;
  readonly categories: readonly ModerationCategoryScore[];
  readonly reasonSummary: string;
  readonly meta: ModalityExecutionMeta;
  readonly billingSummary: ModalityBillingSummary;
}

/** 985/995 计费对接 Port（由 apps/api 显式注入，避免循环依赖） */
export interface ModelBillingPort {
  getActiveMeterPolicy(meterKey: string): Promise<{
    readonly active: boolean;
    readonly freeOnFailure: boolean;
    readonly mode?: PricingMeterMode;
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
  ): Promise<{ readonly holdId: string }>;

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

export interface ModelRuntimeClient {
  readonly chat: {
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
  readonly adminOps: {
    probeProvider(provider: DecryptedProviderConfig): Promise<{ ok: boolean; latencyMs: number; errorReason?: string }>;
    discoverVendorModels(provider: DecryptedProviderConfig): Promise<DiscoveredVendorModelsResult>;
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
  readonly candidates: readonly ResolvedModelCandidate[];
}
