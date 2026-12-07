import type {
  AutoTierRules,
  ModelAttemptTrace,
  ModelCapability,
  ModelEntityStatus,
  ModelInvocationStatus,
  ModelProviderPreset,
  ModelTarget,
  ModelWireProtocol,
  PagedResult,
  RoutingMode,
  RoutingProfileType,
} from '@lingshu/shared';
import { adminFetch } from '../api-client';

export interface AdminProviderPresetDto {
  readonly preset: ModelProviderPreset;
  readonly displayName: string;
  readonly defaultProtocol: ModelWireProtocol;
  readonly defaultBaseUrl: string;
  readonly defaultProviderCode: string;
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
  readonly capabilities: readonly ModelCapability[];
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
  readonly status: ModelEntityStatus;
  readonly meterStatus: 'ACTIVE' | 'DRAFT' | 'DISABLED' | 'UNPRICED';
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
  readonly tenantMaxConcurrency: number;
  readonly tenantRpmLimit: number;
  readonly tenantTpmLimit: number;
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
    readonly fallbackRateBps: number;
  };
  readonly modelDistribution: ReadonlyArray<{
    readonly modelKey: string;
    readonly calls: number;
    readonly costMicros: number;
    readonly tokens: number;
  }>;
  readonly profileRanking: ReadonlyArray<{
    readonly profileKey: string;
    readonly calls: number;
    readonly costMicros: number;
    readonly points: number;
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
  readonly callMode: 'profile' | 'model';
  readonly profileKey: string | null;
  readonly resolvedTier: 'fast' | 'pro' | null;
  readonly capabilityFamily: string;
  readonly modelKey: string;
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
  readonly billingMode: 'CREDIT_HOLD_COMMIT' | 'COST_ONLY';
  readonly chargedPoints: number;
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
  readonly inferredCapabilities: readonly ModelCapability[];
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
  readonly alreadyImported: boolean;
}

export const adminModelGatewayApi = {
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
  }) {
    const q = new URLSearchParams();
    q.set('page', String(params.page));
    q.set('pageSize', String(params.pageSize));
    if (params.window) q.set('window', params.window);
    if (params.trafficSource) q.set('trafficSource', params.trafficSource);
    if (params.status) q.set('status', params.status);
    if (params.traceId) q.set('traceId', params.traceId);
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

  createProvider(body: {
    providerCode: string;
    displayName: string;
    preset: ModelProviderPreset;
    protocol: ModelWireProtocol;
    baseUrl: string;
    apiKey: string;
    defaultTimeoutMs?: number;
  }) {
    return adminFetch<AdminModelProviderDto>('/api/v1/admin/model-gateway/providers', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  updateProvider(
    id: string,
    body: { displayName?: string; protocol?: ModelWireProtocol; baseUrl?: string; apiKey?: string; status?: ModelEntityStatus },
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
      capabilities: readonly ModelCapability[];
    }>,
  ) {
    return adminFetch<{ importedCount: number; skippedCount: number; importedKeys: readonly string[] }>(
      `/api/v1/admin/model-gateway/providers/${encodeURIComponent(id)}/import-models`,
      { method: 'POST', body: JSON.stringify({ models }) },
    );
  },

  listModels(params?: { providerId?: string; status?: ModelEntityStatus }) {
    const q = new URLSearchParams();
    if (params?.providerId) q.set('providerId', params.providerId);
    if (params?.status) q.set('status', params.status);
    const suffix = q.toString() ? `?${q.toString()}` : '';
    return adminFetch<AdminModelAssetDto[]>(`/api/v1/admin/model-gateway/models${suffix}`);
  },

  createModel(body: {
    providerId: string;
    providerModelId: string;
    modelSlug?: string;
    displayName: string;
    capabilities: readonly ModelCapability[];
    contextWindowTokens?: number;
    maxOutputTokens?: number;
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
      contextWindowTokens?: number;
      maxOutputTokens?: number;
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
    }>('/api/v1/admin/model-gateway/playground/jev', {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
};
