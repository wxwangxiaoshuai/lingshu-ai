import type {
  AgentTraceLink,
  AssetImpactItem,
  AutoTierRules,
  CanaryConfig,
  CapabilitySource,
  EffectiveProfileCapabilities,
  JevEngineTier,
  ModalityPolicyJson,
  ModelAsyncCapabilityFamily,
  ModelAsyncJobStatus,
  ModelAttemptTrace,
  ModelBillingMode,
  ModelCapability,
  ModelConfigJson,
  ModelDriftCheckStatus,
  ModelDriftDetailsJson,
  ModelDriftStatus,
  ModelEntityStatus,
  ModelInvocationStatus,
  ModelLockedField,
  ModelProbeEvidenceJson,
  ModelProviderPreset,
  ModelResourcePool,
  ModelTarget,
  ModelTrafficLane,
  ModelType,
  ModelWireProtocol,
  PagedResult,
  PlanConcurrencyMap,
  PricingMeterMode,
  RoutingMode,
  RoutingProfileType,
  ThinkingMode,
  ThinkingPolicy,
  TierDecisionSource,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface UnifiedVendorDomainDefaultDto {
  readonly defaultProtocol: ModelWireProtocol;
  readonly allowedProtocols: readonly ModelWireProtocol[];
  readonly defaultBaseUrl: string;
  readonly credentialMode: 'primary' | 'aliyun_ak_sk';
  readonly supportsDiscovery: boolean;
}

export interface UnifiedVendorSpecDto {
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProviderCode: string;
  readonly domains: Partial<Record<ModelType, UnifiedVendorDomainDefaultDto>>;
}

export type UnifiedVendorCatalogDto = Record<ModelProviderPreset, UnifiedVendorSpecDto>;

export interface ProviderDomainOverrideInputDto {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly clearCredential?: boolean;
  readonly customHeaders?: Record<string, string>;
}

export interface SafeProviderDomainOverrideDto {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly apiKeyMask?: string;
  readonly hasIndependentCredential: boolean;
  readonly customHeaders?: Record<string, string>;
}

export interface AdminGatewayReadinessDto {
  readonly totalPendingCount: number;
  readonly unboundSystemProfilesCount: number;
  readonly unboundSystemProfileKeys: readonly string[];
  readonly unpricedModelsCount: number;
  readonly unhealthyProvidersCount: number;
  readonly openCircuitProfilesCount: number;
  readonly openCircuitProfileKeys: readonly string[];
  readonly upstreamMissingModelsCount: number;
  readonly upstreamMissingAffectedProfilesCount: number;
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
  readonly customProtocol: ModelWireProtocol | null;
  readonly customBaseUrl: string | null;
  readonly capabilityOverrides: Partial<Record<ModelType, SafeProviderDomainOverrideDto>>;
  readonly hasCapabilityOverrides: boolean;
  readonly apiKeyMask: string;
  readonly customHeaders: Record<string, string>;
  readonly defaultTimeoutMs: number;
  readonly status: ModelEntityStatus;
  readonly lastProbeAt: string | null;
  readonly lastProbeStatus: string | null;
  readonly lastProbeLatencyMs: number | null;
  readonly lastDriftCheckedAt?: string | null;
  readonly lastDriftCheckStatus?: ModelDriftCheckStatus | null;
  readonly lastDriftCheckMessage?: string | null;
  readonly modelCount: number;
  readonly modelCountByType: Partial<Record<ModelType, number>>;
  readonly unpricedModelCount?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminModelAssetDto {
  readonly id: string;
  readonly providerId: string;
  readonly providerCode: string;
  readonly providerName: string;
  readonly preset: ModelProviderPreset;
  readonly protocol: ModelWireProtocol;
  readonly protocolOverride: ModelWireProtocol | null;
  readonly modelKey: string;
  readonly providerModelId: string;
  readonly modelSlug: string;
  readonly displayName: string;
  readonly modelType: ModelType;
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly capabilitySource: CapabilitySource;
  readonly lockedFields: readonly ModelLockedField[];
  readonly lastProbedAt: string | null;
  readonly probeEvidence: ModelProbeEvidenceJson | null;
  readonly configJson: ModelConfigJson;
  readonly driftStatus?: ModelDriftStatus;
  readonly driftFingerprint?: string | null;
  readonly driftDetailsJson?: ModelDriftDetailsJson | null;
  readonly driftDetectedAt?: string | null;
  readonly ignoredDriftFingerprint?: string | null;
  readonly ignoredDriftAt?: string | null;
  readonly isDriftIgnored?: boolean;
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
  readonly proRequiredCapabilities: readonly ModelCapability[];
  readonly modalityPolicyJson: ModalityPolicyJson | null;
  readonly thinkingPolicy: ThinkingPolicy;
  readonly effectiveCapabilities?: EffectiveProfileCapabilities;
  readonly unpricedModelKeys?: readonly string[];
  readonly routingMode: RoutingMode;
  readonly fixedChainJson: readonly string[];
  readonly fastChainJson: readonly string[];
  readonly proChainJson: readonly string[];
  readonly autoTierRulesJson: AutoTierRules | null;
  readonly stickyTtlSeconds: number;
  readonly canaryConfigJson: CanaryConfig | null;
  readonly driftedModels?: ReadonlyArray<{ readonly modelKey: string; readonly displayName: string }>;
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
    readonly failedCalls: number;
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
  readonly experienceKpis?: {
    readonly ttftP50Ms: number | null;
    readonly ttftP95Ms: number | null;
    readonly tpotP50TokensPerSec: number | null;
    readonly cacheHitRateBps: number | null;
    readonly cacheNetSavingsMicros: number | null;
    readonly cacheSavingsPricedCalls: number;
    readonly stickyHitRateBps: number | null;
    readonly stickyHitCalls: number;
    readonly stickyEligibleCalls: number;
  };
  readonly governance?: {
    readonly tierBreakdown: {
      readonly fastCalls: number;
      readonly proCalls: number;
      readonly jevDecidedCalls: number;
      readonly totalAutoTierCalls: number;
    };
    readonly jevObservability: {
      readonly totalCalls: number;
      readonly fastCalls: number;
      readonly proCalls: number;
      readonly fallbackCalls: number;
      readonly fallbackRateBps: number | null;
      readonly p95LatencyMs: number | null;
    };
    readonly failover: {
      readonly primaryFallbackCalls: number;
      readonly primaryFallbackRateBps: number | null;
      readonly canaryFallbackCalls: number;
      readonly canaryFallbackRateBps: number | null;
    };
    readonly jsonRepair: {
      readonly totalEligibleCalls: number;
      readonly totalRepairedCalls: number;
      readonly totalRateBps: number | null;
      readonly l1RateBps: number | null;
      readonly l2RateBps: number | null;
      readonly l3RateBps: number | null;
    };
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
    readonly ttftP95Ms?: number | null;
    readonly cacheHitRateBps?: number | null;
    readonly routingMode?: RoutingMode | null;
  }>;
  readonly trend: ReadonlyArray<{
    readonly bucket: string;
    readonly calls: number;
    readonly fallbacks: number;
  }>;
  readonly activeCanaryProfiles?: ReadonlyArray<{
    readonly profileKey: string;
    readonly displayName: string;
    readonly routingMode: RoutingMode;
    readonly enabled: boolean;
    readonly percent: number;
    readonly whitelistCount: number;
    readonly canaryStartedAt: string | null;
    readonly hasFixedCanary: boolean;
    readonly hasFastCanary: boolean;
    readonly hasProCanary: boolean;
  }>;
}

export interface AdminCanaryLaneStatsDto {
  readonly calls: number;
  readonly successRateBps: number | null;
  readonly ttftP95Ms: number | null;
  readonly tpotP50TokensPerSec: number | null;
  readonly cacheHitRateBps: number | null;
  readonly jsonRepairRateBps: number | null;
  readonly avgCostCnyMicros: number | null;
  readonly fallbackCalls: number;
}

export interface AdminCanaryCompareDto {
  readonly profileKey: string;
  readonly profileDisplayName: string;
  readonly routingMode: RoutingMode;
  readonly tier: 'fixed' | 'fast' | 'pro';
  readonly startedAt: string | null;
  readonly ruleSummary: string;
  readonly primaryModel: { readonly modelKey: string; readonly modelDisplayName: string } | null;
  readonly canaryModel: { readonly modelKey: string; readonly modelDisplayName: string } | null;
  readonly primary: AdminCanaryLaneStatsDto;
  readonly canary: AdminCanaryLaneStatsDto;
  readonly lowSampleWarning: boolean;
  readonly highFallbackWarning: boolean;
}

export interface AdminDriftSweepResultDto {
  readonly scannedProviders: number;
  readonly skippedProviders: number;
  readonly failedProviders: number;
  readonly missingCount: number;
  readonly capabilityDriftCount: number;
  readonly newlyDetectedCount: number;
  readonly checkedAt: string;
}

export interface AdminTenantOptionDto {
  readonly tenantId: string;
  readonly tenantName: string;
  readonly status: string;
}

export interface AdminSessionSummaryDto {
  readonly matchType: 'session' | 'turn';
  readonly matchValue: string;
  readonly totalCalls: number;
  readonly cacheHitRateBps: number | null;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCostCnyMicros: number;
  readonly totalChargedPoints: number;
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
  readonly tierDecisionSource?: TierDecisionSource | null;
  readonly tierDecisionLatencyMs?: number | null;
  readonly trafficLane?: ModelTrafficLane;
  readonly stickyHit?: boolean | null;
  readonly canaryFallback?: boolean;
  readonly agentTraceJson?: AgentTraceLink | null;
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
  readonly jevEngineTier: JevEngineTier | null;
  readonly createdAt: string;
}

export interface AdminJevPlaygroundResponse {
  readonly winnerKey?: string;
  readonly passed?: boolean;
  readonly scoreBps?: number;
  readonly confidenceBps: number;
  readonly probabilities?: Record<string, number>;
  readonly calibrated: boolean;
  readonly engineTier: JevEngineTier;
  readonly degradedReason?: string;
  readonly reason: string;
  readonly meta?: PlaygroundCallMetaDto & { readonly jevEngineTier?: JevEngineTier };
  readonly billingSummary?: PlaygroundBillingSummaryDto;
}

export interface AdminInvocationDetailDto extends AdminInvocationSummaryDto {
  readonly redactedRequestBody: string | null;
  readonly redactedResponseBody: string | null;
  readonly bodyPurgedAt: string | null;
}

export interface DiscoveredUnifiedModelDto {
  readonly providerModelId: string;
  readonly suggestedSlug: string;
  readonly suggestedDisplayName: string;
  readonly modelType: ModelType;
  readonly effectiveProtocol: ModelWireProtocol;
  readonly capabilities: readonly ModelCapability[];
  readonly thinkingMode: ThinkingMode;
  readonly capabilitySource: CapabilitySource;
  readonly defaultConfigJson: ModelConfigJson;
  readonly isCredentialMissing: boolean;
  readonly alreadyMounted: boolean;
  readonly mountedModelId: string | null;
  readonly mountedModelKey: string | null;
  readonly lockedFields: readonly ModelLockedField[];
  readonly lastProbedAt: string | null;
  readonly probeEvidence: ModelProbeEvidenceJson | null;
}

export interface DiscoverUnifiedResultDto {
  readonly catalogStatus: {
    readonly state: 'SYNCED' | 'DEGRADED';
    readonly syncedAt?: string;
    readonly message?: string;
  };
  readonly domains: ReadonlyArray<{
    readonly domain: ModelType;
    readonly ok: boolean;
    readonly modelCount: number;
    readonly message?: string;
  }>;
  readonly models: readonly DiscoveredUnifiedModelDto[];
}

export interface RecommendedProfileDto {
  readonly profileKey: string;
  readonly displayName: string;
  readonly isUnboundColdStart: boolean;
  readonly matchedModelKeys: readonly string[];
  readonly suggestedChain: 'fixed' | 'fast' | 'pro';
}

export type ProbeCapabilityItem = 'tool_use' | 'structured' | 'vision' | 'thinking_toggle' | 'audio_in';

export interface ProbeCapabilitiesResultItemDto {
  readonly providerModelId: string;
  readonly modelAssetId: string | null;
  readonly results: Partial<
    Record<
      ProbeCapabilityItem,
      {
        readonly status: 'supported' | 'unsupported' | 'error';
        readonly errorReason?: string;
        readonly thinkingModeDetected?: ThinkingMode;
      }
    >
  >;
  readonly updatedAsset: boolean;
  readonly capabilities?: readonly ModelCapability[];
  readonly thinkingMode?: ThinkingMode;
  readonly capabilitySource?: CapabilitySource;
  readonly writebackBlockedByProfiles?: readonly AssetImpactItem[];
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
  getOverviewMetrics(params: {
    window: '24h' | '7d' | '30d';
    trafficSource: 'all' | 'merchant' | 'platform';
    profileKey?: string;
    modelKey?: string;
  }) {
    const q = new URLSearchParams();
    q.set('window', params.window);
    q.set('trafficSource', params.trafficSource);
    if (params.profileKey) q.set('profileKey', params.profileKey);
    if (params.modelKey) q.set('modelKey', params.modelKey);
    return adminFetch<AdminOverviewMetricsDto>(`/api/v1/admin/model-gateway/overview/metrics?${q.toString()}`);
  },

  getCanaryCompare(params: {
    profileKey: string;
    tier: 'fixed' | 'fast' | 'pro';
    window: '24h' | '7d' | '30d';
    trafficSource: 'all' | 'merchant' | 'platform';
  }) {
    const q = new URLSearchParams(params);
    return adminFetch<AdminCanaryCompareDto>(`/api/v1/admin/model-gateway/overview/canary-compare?${q.toString()}`);
  },

  promoteCanary(profileKey: string, tier: 'fixed' | 'fast' | 'pro') {
    return adminFetch<{
      profileKey: string;
      tier: 'fixed' | 'fast' | 'pro';
      promotedModelKey: string;
      canaryConfigJson: CanaryConfig | null;
    }>(`/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}/canary/promote`, {
      method: 'POST',
      body: JSON.stringify({ tier }),
    });
  },

  stopCanary(profileKey: string, tier?: 'fixed' | 'fast' | 'pro') {
    return adminFetch<{
      profileKey: string;
      canaryConfigJson: CanaryConfig | null;
    }>(`/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}/canary/stop`, {
      method: 'POST',
      body: JSON.stringify(tier ? { tier } : {}),
    });
  },

  sweepModelDrifts(providerId?: string) {
    return adminFetch<AdminDriftSweepResultDto>('/api/v1/admin/model-gateway/drift/sweep', {
      method: 'POST',
      body: JSON.stringify(providerId ? { providerId } : {}),
    });
  },

  ignoreModelDrift(modelId: string) {
    return adminFetch<AdminModelAssetDto>(
      `/api/v1/admin/model-gateway/models/${encodeURIComponent(modelId)}/ignore-drift`,
      { method: 'POST', body: JSON.stringify({}) },
    );
  },

  searchTenantOptions(params: { q?: string; ids?: readonly string[] }) {
    const sp = new URLSearchParams();
    if (params.q) sp.set('q', params.q);
    if (params.ids && params.ids.length > 0) sp.set('ids', params.ids.join(','));
    const suffix = sp.toString() ? `?${sp.toString()}` : '';
    return adminFetch<AdminTenantOptionDto[]>(`/api/v1/admin/model-gateway/tenants/options${suffix}`);
  },

  listInvocations(params: {
    page: number;
    pageSize: number;
    window?: '24h' | '7d' | '30d';
    trafficSource?: 'all' | 'merchant' | 'platform';
    profileKey?: string;
    modelKey?: string;
    status?: ModelInvocationStatus;
    traceId?: string;
    keyword?: string;
    trafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
    tierDecisionSource?: TierDecisionSource;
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
    if (params.profileKey) q.set('profileKey', params.profileKey);
    if (params.modelKey) q.set('modelKey', params.modelKey);
    if (params.status) q.set('status', params.status);
    if (params.traceId) q.set('traceId', params.traceId);
    if (params.keyword) q.set('keyword', params.keyword);
    if (params.trafficLane && params.trafficLane !== 'all') q.set('trafficLane', params.trafficLane);
    if (params.tierDecisionSource) q.set('tierDecisionSource', params.tierDecisionSource);
    if (params.capabilityFamily) q.set('capabilityFamily', params.capabilityFamily);
    if (params.billingMode) q.set('billingMode', params.billingMode);
    if (params.parentBizKey) q.set('parentBizKey', params.parentBizKey);
    if (params.parentHoldId) q.set('parentHoldId', params.parentHoldId);
    return adminFetch<PagedResult<AdminInvocationSummaryDto> & { sessionSummary?: AdminSessionSummaryDto | null }>(
      `/api/v1/admin/model-gateway/invocations?${q.toString()}`,
    );
  },

  getInvocationDetail(id: string) {
    return adminFetch<AdminInvocationDetailDto>(`/api/v1/admin/model-gateway/invocations/${encodeURIComponent(id)}`);
  },

  getVendorCatalog() {
    return adminFetch<UnifiedVendorCatalogDto>('/api/v1/admin/model-gateway/vendors/catalog');
  },

  refreshOpenCatalog() {
    return adminFetch<{
      state: 'SYNCED' | 'DEGRADED';
      syncedAt?: string;
      modelCount: number;
      message?: string;
    }>('/api/v1/admin/model-gateway/open-catalog/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  listProviders() {
    return adminFetch<AdminModelProviderDto[]>('/api/v1/admin/model-gateway/providers');
  },

  probeProviderDraft(body: {
    preset: ModelProviderPreset;
    customProtocol?: ModelWireProtocol;
    customBaseUrl?: string;
    apiKey?: string;
    capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInputDto>>;
    probeDomain?: ModelType;
    customHeaders?: Record<string, string>;
    defaultTimeoutMs?: number;
  }) {
    return adminFetch<{ ok: boolean; latencyMs: number; errorReason?: string; domain?: ModelType | null }>(
      '/api/v1/admin/model-gateway/providers/probe-draft',
      { method: 'POST', body: JSON.stringify(body) },
    );
  },

  createProvider(body: {
    providerCode: string;
    displayName: string;
    preset: ModelProviderPreset;
    customProtocol?: ModelWireProtocol;
    customBaseUrl?: string;
    apiKey?: string;
    capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInputDto>>;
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
      customProtocol?: ModelWireProtocol;
      customBaseUrl?: string;
      apiKey?: string;
      capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInputDto>>;
      customHeaders?: Record<string, string>;
      defaultTimeoutMs?: number;
      status?: ModelEntityStatus;
      removeFromBackupChains?: boolean;
    },
  ) {
    return adminFetch<AdminModelProviderDto & { removedFromProfileKeys?: readonly string[] }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  },

  deleteProvider(id: string, options?: { removeFromBackupChains?: boolean }) {
    const suffix = options?.removeFromBackupChains ? '?removeFromBackupChains=true' : '';
    return adminFetch<{ deleted: boolean; removedFromProfileKeys?: readonly string[] }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}${suffix}`,
      { method: 'DELETE' },
    );
  },

  probeProvider(id: string, probeDomain?: ModelType) {
    return adminFetch<{ ok: boolean; latencyMs: number; errorReason?: string; domain?: ModelType | null }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/probe`,
      { method: 'POST', body: JSON.stringify(probeDomain ? { probeDomain } : {}) },
    );
  },

  discoverProviderModels(id: string, domain: ModelType | 'all' = 'all') {
    const suffix = domain && domain !== 'all' ? `?domain=${encodeURIComponent(domain)}` : '';
    return adminFetch<DiscoverUnifiedResultDto>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/discover${suffix}`,
    );
  },

  probeCapabilities(
    id: string,
    targets: ReadonlyArray<{
      providerModelId: string;
      modelAssetId?: string;
      protocolOverride?: ModelWireProtocol;
      capabilitiesToProbe?: readonly ProbeCapabilityItem[];
    }>,
  ) {
    return adminFetch<{ items: readonly ProbeCapabilitiesResultItemDto[] }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/probe-capabilities`,
      { method: 'POST', body: JSON.stringify({ targets }) },
    );
  },

  importDiscoveredModels(
    id: string,
    models: ReadonlyArray<{
      providerModelId: string;
      modelSlug?: string;
      displayName?: string;
      modelType: ModelType;
      protocolOverride?: ModelWireProtocol | null;
      capabilities: readonly ModelCapability[];
      thinkingMode?: ThinkingMode;
      capabilitySource?: CapabilitySource;
      configJson?: Record<string, unknown>;
      syncMetadataOnly?: boolean;
    }>,
  ) {
    return adminFetch<{
      importedCount: number;
      syncedCount: number;
      skippedCount: number;
      importedKeys: readonly string[];
      imported: readonly AdminModelAssetDto[];
      synced: readonly AdminModelAssetDto[];
      recommendedProfiles: readonly RecommendedProfileDto[];
    }>(`/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/models/import`, {
      method: 'POST',
      body: JSON.stringify({ models }),
    });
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
    protocolOverride?: ModelWireProtocol | null;
    capabilities: readonly ModelCapability[];
    thinkingMode?: ThinkingMode;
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
      protocolOverride?: ModelWireProtocol | null;
      capabilities?: readonly ModelCapability[];
      thinkingMode?: ThinkingMode;
      configJson?: Record<string, unknown>;
      unlockFields?: readonly ModelLockedField[];
      status?: ModelEntityStatus;
      removeFromBackupChains?: boolean;
    },
  ) {
    return adminFetch<AdminModelAssetDto & { removedFromProfileKeys?: readonly string[] }>(
      `/api/v1/admin/model-gateway/models/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(body),
      },
    );
  },

  deleteModel(id: string, options?: { removeFromBackupChains?: boolean }) {
    const suffix = options?.removeFromBackupChains ? '?removeFromBackupChains=true' : '';
    return adminFetch<{ deleted: boolean; removedFromProfileKeys?: readonly string[] }>(
      `/api/v1/admin/model-gateway/models/${encodeURIComponent(id)}${suffix}`,
      { method: 'DELETE' },
    );
  },

  listProfiles() {
    return adminFetch<AdminRoutingProfileDto[]>('/api/v1/admin/model-gateway/profiles');
  },

  createProfile(body: Record<string, unknown>) {
    return adminFetch<{
      profile: AdminRoutingProfileDto;
      effectiveCapabilities?: EffectiveProfileCapabilities;
      unpricedModelKeys?: readonly string[];
      warnings: readonly string[];
    }>('/api/v1/admin/model-gateway/profiles', { method: 'POST', body: JSON.stringify(body) });
  },

  updateProfile(profileKey: string, body: Record<string, unknown>) {
    return adminFetch<{
      profile: AdminRoutingProfileDto;
      effectiveCapabilities?: EffectiveProfileCapabilities;
      unpricedModelKeys?: readonly string[];
      warnings: readonly string[];
    }>(`/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    });
  },

  updateProfileStatus(profileKey: string, status: ModelEntityStatus) {
    return adminFetch<{
      profile: AdminRoutingProfileDto;
      unpricedModelKeys?: readonly string[];
    }>(`/api/v1/admin/model-gateway/profiles/${encodeURIComponent(profileKey)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
  },

  playgroundChat(body: {
    target: ModelTarget;
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxOutputTokens?: number;
    enableThinking?: boolean;
    reasoningEffort?: 'low' | 'medium' | 'high';
    attachments?: ReadonlyArray<{
      type: 'image' | 'audio' | 'video' | 'file';
      dataUrlOrUrl: string;
      mimeType: string;
      fileName?: string;
    }>;
  }) {
    return adminFetch<{
      text: string;
      reasoningText?: string;
      meta: PlaygroundCallMetaDto & { thinkingApplied?: 'on' | 'off' | 'inherit'; ttftMs?: number; costCnyMicros?: number };
      billingSummary?: PlaygroundBillingSummaryDto;
    }>('/api/v1/admin/model-gateway/playground/chat', {
      method: 'POST',
      body: JSON.stringify(body),
    });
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
    systemPrompt?: string;
    options?: ReadonlyArray<{ key: string; label: string; description?: string }>;
    criteria?: ReadonlyArray<{ key: string; label: string; description?: string }>;
  }) {
    return adminFetch<AdminJevPlaygroundResponse>('/api/v1/admin/model-gateway/playground/jev', {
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
