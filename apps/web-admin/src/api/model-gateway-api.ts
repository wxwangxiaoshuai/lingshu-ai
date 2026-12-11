import type {
  AutoTierRules,
  ModelAsyncCapabilityFamily,
  ModelAsyncJobStatus,
  ModelAttemptTrace,
  ModelBillingMode,
  ModelCapability,
  ModelConfigJson,
  ModelEntityStatus,
  ModelInvocationStatus,
  ModelProviderPreset,
  ModelResourcePool,
  ModelTarget,
  ModelType,
  ModelWireProtocol,
  PagedResult,
  PlanConcurrencyMap,
  PricingMeterMode,
  RoutingMode,
  RoutingProfileType,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminProviderPresetDto {
  readonly id: string;
  readonly serviceType: ModelType;
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProtocol: ModelWireProtocol;
  readonly defaultBaseUrl: string;
  readonly defaultProviderCode: string;
}

export interface AdminGatewayReadinessDto {
  readonly totalPendingCount: number;
  readonly unboundSystemProfilesCount: number;
  readonly unboundSystemProfileKeys: readonly string[];
  readonly unpricedModelsCount: number;
  readonly unhealthyProvidersCount: number;
  readonly openCircuitProfilesCount: number;
  readonly openCircuitProfileKeys: readonly string[];
}

export interface PlaygroundCallMetaDto {
  readonly modelKey: string;
  readonly latencyMs: number;
  readonly attempts?: readonly ModelAttemptTrace[];
  readonly resolvedTier?: 'fast' | 'pro' | null;
  readonly tierDecisionSource?: string | null;
  readonly usage?: { readonly inputUncachedTokens?: number; readonly outputTokens?: number };
}

export interface PlaygroundBillingSummaryDto {
  readonly costCnyMicros: number;
  readonly chargedPoints?: number;
  readonly estimatedPoints?: number;
  readonly computedPoints?: number | null;
}

export interface AdminModelProviderDto {
  readonly id: string;
  readonly providerCode: string;
  readonly displayName: string;
  readonly preset: ModelProviderPreset;
  readonly protocol: ModelWireProtocol;
  readonly baseUrl: string;
  readonly apiKeyMask: string;
  readonly customHeaders: Record<string, string>;
  readonly defaultTimeoutMs: number;
  readonly status: ModelEntityStatus;
  readonly lastProbeAt: string | null;
  readonly lastProbeStatus: string | null;
  readonly lastProbeLatencyMs: number | null;
  readonly modelCount: number;
  readonly unpricedModelCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminModelAssetDto {
  readonly id: string;
  readonly providerId: string;
  readonly providerCode: string;
  readonly providerName: string;
  readonly protocol: ModelWireProtocol;
  readonly modelKey: string;
  readonly providerModelId: string;
  readonly modelSlug: string;
  readonly displayName: string;
  readonly modelType: ModelType;
  readonly capabilities: readonly ModelCapability[];
  readonly configJson: ModelConfigJson;
  readonly status: ModelEntityStatus;
  readonly meterStatus: 'ACTIVE' | 'DRAFT' | 'DISABLED' | 'UNPRICED';
  readonly meterMode: PricingMeterMode | null;
  readonly unitName: string | null;
  readonly unitCostMicros: number | null;
  readonly pointsPerUnit: number | null;
  readonly inputUncachedPricePerMillionMicros: number | null;
  readonly inputCachedPricePerMillionMicros: number | null;
  readonly cacheWritePricePerMillionMicros: number | null;
  readonly outputPricePerMillionMicros: number | null;
}

export interface AdminRoutingProfileDto {
  readonly id: string;
  readonly profileKey: string;
  readonly displayName: string;
  readonly description: string;
  readonly profileType: RoutingProfileType;
  readonly ownerModule: string;
  readonly triggerDescription: string;
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly routingMode: RoutingMode;
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
  readonly autoTierRulesJson: AutoTierRules | null;
  readonly defaultMaxOutputTokens: number;
  readonly attemptTimeoutMs: number;
  readonly totalTimeoutMs: number;
  readonly circuitFailureThreshold: number;
  readonly circuitCooldownSeconds: number;
  readonly poolOverride: ModelResourcePool | null;
  readonly tenantMaxConcurrency: number;
  readonly tenantRpmLimit: number;
  readonly tenantTpmLimit: number;
  readonly embeddingDimensions: number | null;
  readonly allowCrossFamilyFallback: boolean;
  readonly enableOutputModeration: boolean;
  readonly allowVoiceFallback: boolean;
  readonly planConcurrencyJson: PlanConcurrencyMap | null;
  readonly status: ModelEntityStatus;
  readonly circuitStates: Record<string, string>;
}

export interface AdminOverviewMetricsDto {
  readonly kpis: {
    readonly totalCalls: number;
    readonly successRateBps: number;
    readonly p95LatencyMs: number;
    readonly totalCostCnyMicros: number;
    readonly totalChargedPoints: number;
    readonly totalDirectChargedPoints?: number;
    readonly totalAggregatedComputedPoints?: number;
    readonly fallbackRateBps: number;
    readonly activeAsyncJobsCount?: number;
    readonly asyncSuccessRate24h?: number;
    readonly asyncFinished24h?: number;
  };
  readonly capabilityCostBreakdown?: ReadonlyArray<{
    readonly capabilityFamily: string;
    readonly calls: number;
    readonly costMicros: number;
    readonly points: number;
  }>;
  readonly modelDistribution: ReadonlyArray<{
    readonly modelKey: string;
    readonly modelDisplayName?: string;
    readonly modelArchived?: boolean;
    readonly calls: number;
    readonly costMicros: number;
    readonly tokens: number;
  }>;
  readonly profileRanking: ReadonlyArray<{
    readonly profileKey: string;
    readonly profileDisplayName?: string;
    readonly profileArchived?: boolean;
    readonly calls: number;
    readonly costMicros: number;
    readonly points: number;
    readonly directPoints?: number;
    readonly aggregatedPoints?: number;
  }>;
  readonly trend: ReadonlyArray<{
    readonly bucket: string;
    readonly calls: number;
    readonly fallbacks: number;
  }>;
}

export interface AdminInvocationSummaryDto {
  readonly id: string;
  readonly traceId: string;
  readonly tenantId: string;
  readonly tenantName?: string;
  readonly callMode: 'profile' | 'model';
  readonly profileKey: string | null;
  readonly profileDisplayName?: string | null;
  readonly profileArchived?: boolean;
  readonly resolvedTier: 'fast' | 'pro' | null;
  readonly capabilityFamily: string;
  readonly modelKey: string;
  readonly modelDisplayName?: string;
  readonly modelArchived?: boolean;
  readonly protocol: ModelWireProtocol;
  readonly fallbackTraceJson: readonly ModelAttemptTrace[];
  readonly inputUncachedTokens: number;
  readonly inputCachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly ttftMs: number | null;
  readonly totalLatencyMs: number;
  readonly status: ModelInvocationStatus;
  readonly errorCode: string | null;
  readonly billingMode: ModelBillingMode;
  readonly chargedPoints: number;
  readonly computedPoints: number | null;
  readonly parentBizKey: string | null;
  readonly parentHoldId: string | null;
  readonly asyncJobId?: string | null;
  readonly billingMultiplierBps?: number;
  readonly costCnyMicros: number;
  readonly jsonRepairLevel: string | null;
  readonly jevCalibrated: boolean | null;
  readonly createdAt: string;
}

export interface AdminInvocationDetailDto extends AdminInvocationSummaryDto {
  readonly redactedRequestBody: string | null;
  readonly redactedResponseBody: string | null;
  readonly bodyPurgedAt: string | null;
}

export interface DiscoveredModelItemDto {
  readonly providerModelId: string;
  readonly suggestedSlug: string;
  readonly suggestedDisplayName: string;
  readonly inferredModelType: ModelType;
  readonly inferredCapabilities: readonly ModelCapability[];
  readonly defaultConfigJson: ModelConfigJson;
  readonly alreadyImported: boolean;
}

export interface ModelPresetSpecDto {
  readonly id: string;
  readonly modelType: 'image_gen' | 'video_gen' | 'asr' | 'tts';
  readonly protocols?: readonly ModelWireProtocol[];
  readonly modelIdPrefixes: readonly string[];
  readonly vendorLabel: string;
  readonly config: Record<string, unknown>;
}

export interface AdminModelGatewayMetaDto {
  readonly modelPresetSpecs: readonly ModelPresetSpecDto[];
}

export interface AdminAsyncJobOutputFileDto {
  readonly fileId: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly width?: number;
  readonly height?: number;
  readonly durationSeconds?: number;
  readonly hasAudio?: boolean;
  readonly role?: 'primary' | 'cover';
  readonly previewUrl?: string | null;
}

export interface AdminAsyncJobDto {
  readonly jobId: string;
  readonly tenantId: string;
  readonly tenantName?: string;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly status: ModelAsyncJobStatus;
  readonly callMode: 'profile' | 'model';
  readonly profileKey: string | null;
  readonly profileDisplayName?: string | null;
  readonly profileArchived?: boolean;
  readonly modelKey: string | null;
  readonly modelDisplayName?: string | null;
  readonly modelArchived?: boolean;
  readonly protocol: ModelWireProtocol | null;
  readonly vendorTaskId: string | null;
  readonly billingMode: ModelBillingMode;
  readonly holdId: string | null;
  readonly billingMultiplierBps: number;
  readonly cancelRequested: boolean;
  readonly bizType: string | null;
  readonly bizRefId: string | null;
  readonly retriedFromJobId: string | null;
  readonly inputSummary: Record<string, unknown>;
  readonly outputFiles: readonly AdminAsyncJobOutputFileDto[];
  readonly result: Record<string, unknown> | null;
  readonly usage: Record<string, unknown> | null;
  readonly billingSummary: {
    readonly estimatedPoints?: number;
    readonly chargedPoints?: number;
    readonly computedPoints?: number | null;
    readonly costCnyMicros?: number;
    readonly ledgerId?: string;
  } | null;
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

export interface AdminAsyncJobHandleDto {
  readonly jobId: string;
  readonly status: ModelAsyncJobStatus;
  readonly capabilityFamily: ModelAsyncCapabilityFamily;
  readonly modelKey: string | null;
  readonly estimatedPoints?: number;
  readonly createdAt: string;
}

export const adminModelGatewayApi = {
  getReadiness() {
    return adminFetch<AdminGatewayReadinessDto>('/api/v1/admin/model-gateway/readiness');
  },

  getMeta() {
    return adminFetch<AdminModelGatewayMetaDto>('/api/v1/admin/model-gateway/meta');
  },

  listAsyncJobs(params: {
    page?: number;
    pageSize?: number;
    status?: ModelAsyncJobStatus;
    activeOnly?: boolean;
    capabilityFamily?: ModelAsyncCapabilityFamily;
    tenantId?: string;
    jobId?: string;
  }) {
    const q = new URLSearchParams();
    if (params.page) q.set('page', String(params.page));
    if (params.pageSize) q.set('pageSize', String(params.pageSize));
    if (params.status) q.set('status', params.status);
    if (params.activeOnly) q.set('activeOnly', 'true');
    if (params.capabilityFamily) q.set('capabilityFamily', params.capabilityFamily);
    if (params.tenantId) q.set('tenantId', params.tenantId);
    if (params.jobId) q.set('jobId', params.jobId);
    return adminFetch<PagedResult<AdminAsyncJobDto>>(`/api/v1/admin/model-gateway/async-jobs?${q.toString()}`);
  },

  getAsyncJobDetail(jobId: string) {
    return adminFetch<AdminAsyncJobDto>(`/api/v1/admin/model-gateway/async-jobs/${encodeURIComponent(jobId)}`);
  },

  retryAsyncJob(jobId: string) {
    return adminFetch<AdminAsyncJobHandleDto>(
      `/api/v1/admin/model-gateway/async-jobs/${encodeURIComponent(jobId)}/retry`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  releaseAsyncJobHold(jobId: string, reason?: string) {
    return adminFetch<AdminAsyncJobDto>(
      `/api/v1/admin/model-gateway/async-jobs/${encodeURIComponent(jobId)}/release-hold`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    );
  },

  playgroundMediaImage(body: {
    target: ModelTarget;
    prompt: string;
    negativePrompt?: string;
    size?: string;
    aspectRatio?: '1:1' | '16:9' | '9:16' | '4:3' | '3:4';
    quality?: 'standard' | 'hd' | 'ultra';
    n?: number;
  }) {
    return adminFetch<AdminAsyncJobHandleDto>('/api/v1/admin/model-gateway/playground/media-image', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  playgroundMediaVideo(body: {
    target: ModelTarget;
    prompt: string;
    resolution?: '480p' | '720p' | '1080p';
    durationSeconds?: number;
    aspectRatio?: '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
    generateAudio?: boolean;
    firstFrameUrl?: string;
    lastFrameUrl?: string;
  }) {
    return adminFetch<AdminAsyncJobHandleDto>('/api/v1/admin/model-gateway/playground/media-video', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  playgroundSpeechAsr(body: {
    target: ModelTarget;
    audioBase64?: string;
    mimeType?: string;
    fileName?: string;
    enableDiarization?: boolean;
    hotwords?: readonly string[];
  }) {
    return adminFetch<{
      text: string;
      segments: ReadonlyArray<{ startMs: number; endMs: number; text: string; speakerId?: string }>;
      language?: string;
      durationMs: number;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/speech-asr', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  playgroundSpeechTts(body: {
    target: ModelTarget;
    text: string;
    voiceId?: string;
    speed?: number;
    format?: 'mp3' | 'wav' | 'pcm' | 'opus' | 'aac' | 'flac';
  }) {
    return adminFetch<{
      audioDataUrl: string | null;
      mimeType: string;
      billedChars: number;
      charCountMode: 'unicode' | 'cjk_double';
      voiceId: string;
      voiceFallbackApplied: boolean;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/speech-tts', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  getOverviewMetrics(params: { window: '24h' | '7d' | '30d'; trafficSource: 'all' | 'merchant' | 'platform' }) {
    const q = new URLSearchParams(params);
    return adminFetch<AdminOverviewMetricsDto>(`/api/v1/admin/model-gateway/overview/metrics?${q.toString()}`);
  },

  listInvocations(params: {
    page: number;
    pageSize: number;
    window?: '24h' | '7d' | '30d';
    trafficSource?: 'all' | 'merchant' | 'platform';
    status?: ModelInvocationStatus;
    traceId?: string;
    capabilityFamily?: string;
    billingMode?: ModelBillingMode;
    parentBizKey?: string;
    parentHoldId?: string;
  }) {
    const q = new URLSearchParams();
    q.set('page', String(params.page));
    q.set('pageSize', String(params.pageSize));
    if (params.window) q.set('window', params.window);
    if (params.trafficSource) q.set('trafficSource', params.trafficSource);
    if (params.status) q.set('status', params.status);
    if (params.traceId) q.set('traceId', params.traceId);
    if (params.capabilityFamily) q.set('capabilityFamily', params.capabilityFamily);
    if (params.billingMode) q.set('billingMode', params.billingMode);
    if (params.parentBizKey) q.set('parentBizKey', params.parentBizKey);
    if (params.parentHoldId) q.set('parentHoldId', params.parentHoldId);
    return adminFetch<PagedResult<AdminInvocationSummaryDto>>(
      `/api/v1/admin/model-gateway/invocations?${q.toString()}`,
    );
  },

  getInvocationDetail(id: string) {
    return adminFetch<AdminInvocationDetailDto>(`/api/v1/admin/model-gateway/invocations/${encodeURIComponent(id)}`);
  },

  listPresets() {
    return adminFetch<readonly AdminProviderPresetDto[]>('/api/v1/admin/model-gateway/presets');
  },

  listProviders() {
    return adminFetch<AdminModelProviderDto[]>('/api/v1/admin/model-gateway/providers');
  },

  probeProviderDraft(body: {
    preset: ModelProviderPreset;
    protocol: ModelWireProtocol;
    baseUrl: string;
    apiKey?: string;
    reuseCredentialFromProviderId?: string;
    customHeaders?: Record<string, string>;
    defaultTimeoutMs?: number;
  }) {
    return adminFetch<{ ok: boolean; latencyMs: number; errorReason?: string }>(
      '/api/v1/admin/model-gateway/providers/probe-draft',
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  createProvider(body: {
    providerCode: string;
    displayName: string;
    preset: ModelProviderPreset;
    protocol: ModelWireProtocol;
    baseUrl: string;
    apiKey?: string;
    reuseCredentialFromProviderId?: string;
    verifiedProbeLatencyMs?: number;
    customHeaders?: Record<string, string>;
    defaultTimeoutMs?: number;
  }) {
    return adminFetch<AdminModelProviderDto>('/api/v1/admin/model-gateway/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateProvider(
    id: string,
    body: {
      displayName?: string;
      protocol?: ModelWireProtocol;
      baseUrl?: string;
      apiKey?: string;
      customHeaders?: Record<string, string>;
      status?: ModelEntityStatus;
    },
  ) {
    return adminFetch<AdminModelProviderDto>(`/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  deleteProvider(id: string) {
    return adminFetch<{ deleted: boolean }>(`/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  probeProvider(id: string) {
    return adminFetch<{ ok: boolean; latencyMs: number; errorReason?: string }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/probe`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  discoverVendorModels(id: string) {
    return adminFetch<{
      supported: boolean;
      reasonCode?: string;
      message?: string;
      models: readonly DiscoveredModelItemDto[];
    }>(`/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/discover-models`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  importVendorModels(
    id: string,
    models: ReadonlyArray<{
      providerModelId: string;
      modelSlug?: string;
      displayName?: string;
      modelType: ModelType;
      capabilities: readonly ModelCapability[];
      configJson?: Record<string, unknown>;
    }>,
  ) {
    return adminFetch<{ importedCount: number; skippedCount: number; importedKeys: readonly string[] }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/import-models`,
      { method: 'POST', body: JSON.stringify({ models }) },
    );
  },

  listModels(params?: {
    providerId?: string;
    status?: ModelEntityStatus;
    modelType?: ModelType;
    capability?: ModelCapability;
  }) {
    const q = new URLSearchParams();
    if (params?.providerId) q.set('providerId', params.providerId);
    if (params?.status) q.set('status', params.status);
    if (params?.modelType) q.set('modelType', params.modelType);
    if (params?.capability) q.set('capability', params.capability);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return adminFetch<AdminModelAssetDto[]>(`/api/v1/admin/model-gateway/models${suffix}`);
  },

  createModel(body: {
    providerId: string;
    providerModelId: string;
    modelSlug?: string;
    displayName: string;
    modelType: ModelType;
    capabilities: readonly ModelCapability[];
    configJson?: Record<string, unknown>;
  }) {
    return adminFetch<AdminModelAssetDto>('/api/v1/admin/model-gateway/models', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateModel(
    id: string,
    body: {
      displayName?: string;
      capabilities?: readonly ModelCapability[];
      configJson?: Record<string, unknown>;
      status?: ModelEntityStatus;
    },
  ) {
    return adminFetch<AdminModelAssetDto>(`/api/v1/admin/model-gateway/models/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  },

  listProfiles() {
    return adminFetch<AdminRoutingProfileDto[]>('/api/v1/admin/model-gateway/profiles');
  },

  createProfile(body: Record<string, unknown>) {
    return adminFetch<{ profile: AdminRoutingProfileDto; warnings: readonly string[] }>(
      '/api/v1/admin/model-gateway/profiles',
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  updateProfile(profileKey: string, body: Record<string, unknown>) {
    return adminFetch<{ profile: AdminRoutingProfileDto; warnings: readonly string[] }>(
      `/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}`,
      { method: 'PATCH', body: JSON.stringify(body) },
    );
  },

  deleteProfile(profileKey: string) {
    return adminFetch<{ deleted: boolean }>(
      `/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}`,
      { method: 'DELETE' },
    );
  },

  resetProfileCircuit(profileKey: string) {
    return adminFetch<{ resetModelKeys: readonly string[] }>(
      `/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}/reset-circuit`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  playgroundJev(body: {
    target: ModelTarget;
    primitive: 'choice' | 'noul' | 'score';
    prompt: string;
    options?: ReadonlyArray<{ key: string; label: string }>;
  }) {
    return adminFetch<{
      winnerKey?: string;
      passed?: boolean;
      scoreBps?: number;
      confidenceBps: number;
      calibrated: boolean;
      degradedReason?: string;
      reason: string;
      meta?: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/jev', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  playgroundEmbedding(
    body: { target: ModelTarget; textA: string; textB: string; dimensions?: number },
    signal?: AbortSignal,
  ) {
    return adminFetch<{
      dimensions: number;
      vectorAPreview: readonly number[];
      cosineSimilarity: number;
      similarityPercent: number;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/embedding', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  },

  playgroundRerank(
    body: { target: ModelTarget; query: string; documents: readonly string[]; topN?: number },
    signal?: AbortSignal,
  ) {
    return adminFetch<{
      results: ReadonlyArray<{ index: number; relevanceScore: number; relevanceBps: number; document?: string }>;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/rerank', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  },

  playgroundOcr(
    body: {
      target: ModelTarget;
      sampleId?: 'menu_table' | 'invoice_scan';
      fileBase64?: string;
      mimeType?: string;
      fileName?: string;
      outputFormat?: 'markdown' | 'plain_text' | 'structured_json';
    },
    signal?: AbortSignal,
  ) {
    return adminFetch<{
      markdown: string;
      pageCount: number;
      engineType: string;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/ocr', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  },

  playgroundModeration(
    body: { target: ModelTarget; text?: string; imageUrl?: string; imageDataUrl?: string; fileUrl?: string; sampleImageId?: 'clean_product' | 'promo_poster' },
    signal?: AbortSignal,
  ) {
    return adminFetch<{
      decision: 'pass' | 'review' | 'block';
      categories: ReadonlyArray<{ category: string; label: string; scoreBps: number; flagged: boolean }>;
      reasonSummary: string;
      upstreamRequestId?: string;
      meta: PlaygroundCallMetaDto;
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/moderation', {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  },
};
