import type { z } from 'zod';
import type {
  JsonRepairLevel,
  ModelAttemptTrace,
  ModelCapability,
  ModelComplexityTier,
  ModelProviderId,
  ModelProviderPreset,
  ModelResourcePool,
  ModelTarget,
  ModelWireProtocol,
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
  readonly inferredCapabilities: readonly ModelCapability[];
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
}

export interface DiscoveredVendorModelsResult {
  readonly supported: boolean;
  readonly reasonCode?: 'DISCOVERY_NOT_SUPPORTED' | 'UPSTREAM_ERROR';
  readonly message?: string;
  readonly models: readonly DiscoveredVendorModel[];
}

/** 985/995 计费对接 Port（由 apps/api 显式注入，避免循环依赖） */
export interface ModelBillingPort {
  getActiveMeterPolicy(meterKey: string): Promise<{ readonly active: boolean; readonly freeOnFailure: boolean }>;

  estimateAndHold(
    ctx: TenantContext,
    input: {
      readonly meterKey: string;
      readonly idempotencyKey: string;
      readonly estimatedInputTokens: number;
      readonly estimatedOutputTokens: number;
      readonly bizRefId?: string;
    },
  ): Promise<{ readonly holdId: string }>;

  settleCommit(
    ctx: TenantContext,
    input: {
      readonly holdId: string;
      readonly inputUncachedTokens: number;
      readonly inputCachedTokens: number;
      readonly cacheWriteTokens: number;
      readonly outputTokens: number;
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

  calculatePlatformCost(input: {
    readonly meterKey: string;
    readonly inputUncachedTokens: number;
    readonly inputCachedTokens: number;
    readonly cacheWriteTokens: number;
    readonly outputTokens: number;
  }): Promise<{ readonly costCnyMicros: number } | null>;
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
  readonly capabilities: readonly ModelCapability[];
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
