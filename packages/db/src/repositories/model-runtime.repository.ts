import { and, count, desc, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import {
  PLATFORM_TENANT_ID,
  type AgentTraceLink,
  type AutoTierRules,
  type CanaryConfig,
  type CapabilitySource,
  type JevEngineTier,
  type JsonRepairLevel,
  type ModalityPolicyJson,
  type ModelAssetId,
  type ModelAttemptTrace,
  type ModelBillingMode,
  type ModelCallMode,
  type ModelCapability,
  type ModelComplexityTier,
  type ModelConfigJson,
  type ModelDriftCheckStatus,
  type ModelDriftDetailsJson,
  type ModelDriftStatus,
  type ModelEntityStatus,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type ModelLockedField,
  type ModelProbeEvidenceJson,
  type ModelProviderId,
  type ModelProviderPreset,
  type ModelResourcePool,
  type ModelRoutingProfileId,
  type ModelTrafficLane,
  type ModelType,
  type ModelWireProtocol,
  type PlanConcurrencyMap,
  type ProviderCapabilityOverridesStored,
  type RoutingMode,
  type RoutingProfileType,
  type TenantId,
  type ThinkingMode,
  type ThinkingPolicy,
  type TierDecisionSource,
  type TraceId,
  type UserId,
} from '@lingshu/shared';
import type { AnyDbTx, PlatformTx, TenantTx } from '../client.js';
import {
  modelAssets,
  modelInvocationLogs,
  modelProviders,
  modelRoutingProfiles,
  type ModelAssetRow,
  type ModelInvocationLogRow,
  type ModelProviderRow,
  type ModelRoutingProfileRow,
} from '../schema/model-runtime.js';

/** 列表投影：严禁 SELECT redactedRequestBody / redactedResponseBody 大字段 */
export interface ModelInvocationLogSummaryRow {
  readonly id: string;
  readonly traceId: string;
  readonly idempotencyKey: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly callMode: ModelCallMode;
  readonly profileKey: string | null;
  readonly routingMode: RoutingMode | null;
  readonly resolvedTier: ModelComplexityTier | null;
  readonly tierDecisionSource: TierDecisionSource | null;
  readonly capabilityFamily: string;
  readonly resourcePool: ModelResourcePool;
  readonly providerId: string | null;
  readonly modelKey: string;
  readonly protocol: ModelWireProtocol;
  readonly fallbackTraceJson: ModelAttemptTrace[];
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
  readonly holdId: string | null;
  readonly ledgerId: string | null;
  readonly chargedPoints: number;
  readonly computedPoints: number | null;
  readonly parentBizKey: string | null;
  readonly parentHoldId: string | null;
  readonly asyncJobId: string | null;
  readonly billingMultiplierBps: number;
  readonly costCnyMicros: number;
  readonly costUnpriced: boolean;
  readonly jsonRepairLevel: JsonRepairLevel | null;
  readonly jevCalibrated: boolean | null;
  readonly jevEngineTier: JevEngineTier | null;
  readonly bodyPurgedAt: Date | null;
  readonly agentTraceJson: AgentTraceLink | null;
  readonly trafficLane: ModelTrafficLane;
  readonly stickyHit: boolean | null;
  readonly canaryFallback: boolean;
  readonly tierDecisionLatencyMs: number | null;
  readonly createdAt: Date;
}

export const modelProviderRepository = {
  async listPlatform(tx: PlatformTx): Promise<ModelProviderRow[]> {
    return tx
      .select()
      .from(modelProviders)
      .where(isNull(modelProviders.deletedAt))
      .orderBy(desc(modelProviders.createdAt));
  },

  async findByIdPlatform(
    tx: PlatformTx,
    id: ModelProviderId,
    options?: { readonly forUpdate: boolean },
  ): Promise<ModelProviderRow | null> {
    const query = tx
      .select()
      .from(modelProviders)
      .where(and(eq(modelProviders.id, id), isNull(modelProviders.deletedAt)))
      .limit(1);
    const rows = await (options?.forUpdate ? query.for('update') : query);
    return rows[0] ?? null;
  },

  async findByCodePlatform(tx: PlatformTx, providerCode: string): Promise<ModelProviderRow | null> {
    const rows = await tx
      .select()
      .from(modelProviders)
      .where(and(eq(modelProviders.providerCode, providerCode), isNull(modelProviders.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async createPlatform(
    tx: PlatformTx,
    input: {
      readonly id: ModelProviderId;
      readonly providerCode: string;
      readonly displayName: string;
      readonly preset: ModelProviderPreset;
      readonly customProtocol?: ModelWireProtocol | null;
      readonly customBaseUrl?: string | null;
      readonly capabilityOverridesJson?: ProviderCapabilityOverridesStored;
      readonly encryptedApiKey: string;
      readonly apiKeyMask: string;
      readonly customHeadersJson?: Record<string, string>;
      readonly defaultTimeoutMs?: number;
      readonly status?: ModelEntityStatus;
      /** 接入草稿探活通过后原子写入初始探活状态 */
      readonly lastProbeStatus?: 'OK' | 'FAILED';
      readonly lastProbeAt?: Date;
      readonly lastProbeLatencyMs?: number;
      readonly createdBy: UserId;
    },
  ): Promise<ModelProviderRow> {
    const rows = await tx
      .insert(modelProviders)
      .values({
        id: input.id,
        providerCode: input.providerCode,
        displayName: input.displayName,
        preset: input.preset,
        customProtocol: input.customProtocol ?? null,
        customBaseUrl: input.customBaseUrl ?? null,
        capabilityOverridesJson: input.capabilityOverridesJson ?? {},
        encryptedApiKey: input.encryptedApiKey,
        apiKeyMask: input.apiKeyMask,
        customHeadersJson: input.customHeadersJson ?? {},
        defaultTimeoutMs: input.defaultTimeoutMs ?? 60_000,
        status: input.status ?? 'ACTIVE',
        ...(input.lastProbeStatus !== undefined ? { lastProbeStatus: input.lastProbeStatus } : {}),
        ...(input.lastProbeAt !== undefined ? { lastProbeAt: input.lastProbeAt } : {}),
        ...(input.lastProbeLatencyMs !== undefined ? { lastProbeLatencyMs: input.lastProbeLatencyMs } : {}),
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      })
      .returning();
    return rows[0]!;
  },

  async updatePlatform(
    tx: PlatformTx,
    id: ModelProviderId,
    input: {
      readonly displayName?: string;
      readonly customProtocol?: ModelWireProtocol | null;
      readonly customBaseUrl?: string | null;
      readonly capabilityOverridesJson?: ProviderCapabilityOverridesStored;
      readonly encryptedApiKey?: string;
      readonly apiKeyMask?: string;
      readonly customHeadersJson?: Record<string, string>;
      readonly defaultTimeoutMs?: number;
      readonly status?: ModelEntityStatus;
      readonly updatedBy: UserId;
    },
  ): Promise<ModelProviderRow | null> {
    const rows = await tx
      .update(modelProviders)
      .set({
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.customProtocol !== undefined ? { customProtocol: input.customProtocol } : {}),
        ...(input.customBaseUrl !== undefined ? { customBaseUrl: input.customBaseUrl } : {}),
        ...(input.capabilityOverridesJson !== undefined
          ? { capabilityOverridesJson: input.capabilityOverridesJson }
          : {}),
        ...(input.encryptedApiKey !== undefined ? { encryptedApiKey: input.encryptedApiKey } : {}),
        ...(input.apiKeyMask !== undefined ? { apiKeyMask: input.apiKeyMask } : {}),
        ...(input.customHeadersJson !== undefined ? { customHeadersJson: input.customHeadersJson } : {}),
        ...(input.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: input.defaultTimeoutMs } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      })
      .where(and(eq(modelProviders.id, id), isNull(modelProviders.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async updateProbeResultPlatform(
    tx: PlatformTx,
    id: ModelProviderId,
    input: { readonly status: 'OK' | 'FAILED'; readonly latencyMs: number },
  ): Promise<void> {
    await tx
      .update(modelProviders)
      .set({
        lastProbeAt: new Date(),
        lastProbeStatus: input.status,
        lastProbeLatencyMs: input.latencyMs,
      })
      .where(and(eq(modelProviders.id, id), isNull(modelProviders.deletedAt)));
  },

  /** 955 更新渠道最近一次上游漂移巡检状态与跳过/失败说明 */
  async updateDriftCheckResultPlatform(
    tx: PlatformTx,
    id: ModelProviderId,
    input: {
      readonly status: ModelDriftCheckStatus;
      readonly message: string | null;
      readonly checkedAt: Date;
    },
  ): Promise<void> {
    await tx
      .update(modelProviders)
      .set({
        lastDriftCheckedAt: input.checkedAt,
        lastDriftCheckStatus: input.status,
        lastDriftCheckMessage: input.message,
      })
      .where(and(eq(modelProviders.id, id), isNull(modelProviders.deletedAt)));
  },

  async softDeletePlatform(tx: PlatformTx, id: ModelProviderId, updatedBy: UserId): Promise<boolean> {
    const rows = await tx
      .update(modelProviders)
      .set({ deletedAt: new Date(), updatedBy, updatedAt: new Date() })
      .where(and(eq(modelProviders.id, id), isNull(modelProviders.deletedAt)))
      .returning({ id: modelProviders.id });
    return rows.length > 0;
  },
};

export const modelAssetRepository = {
  async listPlatform(
    tx: PlatformTx,
    filter?: {
      readonly providerId?: ModelProviderId;
      readonly status?: ModelEntityStatus;
      readonly modelType?: ModelType;
    },
  ): Promise<ModelAssetRow[]> {
    const conditions = [isNull(modelAssets.deletedAt)];
    if (filter?.providerId) conditions.push(eq(modelAssets.providerId, filter.providerId));
    if (filter?.status) conditions.push(eq(modelAssets.status, filter.status));
    if (filter?.modelType) conditions.push(eq(modelAssets.modelType, filter.modelType));
    return tx
      .select()
      .from(modelAssets)
      .where(and(...conditions))
      .orderBy(desc(modelAssets.createdAt));
  },

  async findByIdPlatform(tx: PlatformTx, id: ModelAssetId): Promise<ModelAssetRow | null> {
    const rows = await tx
      .select()
      .from(modelAssets)
      .where(and(eq(modelAssets.id, id), isNull(modelAssets.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByModelKeyPlatform(tx: PlatformTx, modelKey: string): Promise<ModelAssetRow | null> {
    const rows = await tx
      .select()
      .from(modelAssets)
      .where(and(eq(modelAssets.modelKey, modelKey), isNull(modelAssets.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async findByModelKeysPlatform(tx: PlatformTx, modelKeys: readonly string[]): Promise<ModelAssetRow[]> {
    if (modelKeys.length === 0) return [];
    return tx
      .select()
      .from(modelAssets)
      .where(and(inArray(modelAssets.modelKey, [...modelKeys]), isNull(modelAssets.deletedAt)));
  },

  async findByProviderAndVendorIdPlatform(
    tx: PlatformTx,
    providerId: ModelProviderId,
    providerModelId: string,
  ): Promise<ModelAssetRow | null> {
    const rows = await tx
      .select()
      .from(modelAssets)
      .where(
        and(
          eq(modelAssets.providerId, providerId),
          eq(modelAssets.providerModelId, providerModelId),
          isNull(modelAssets.deletedAt),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  async listByProviderPlatform(tx: PlatformTx, providerId: ModelProviderId): Promise<ModelAssetRow[]> {
    return tx
      .select()
      .from(modelAssets)
      .where(and(eq(modelAssets.providerId, providerId), isNull(modelAssets.deletedAt)))
      .orderBy(desc(modelAssets.createdAt));
  },

  async createPlatform(
    tx: PlatformTx,
    input: {
      readonly id: ModelAssetId;
      readonly providerId: ModelProviderId;
      readonly modelKey: string;
      readonly providerModelId: string;
      readonly modelSlug: string;
      readonly displayName: string;
      readonly modelType: ModelType;
      readonly protocolOverride?: ModelWireProtocol | null;
      readonly capabilities: readonly ModelCapability[];
      readonly thinkingMode?: ThinkingMode;
      readonly capabilitySource?: CapabilitySource;
      readonly lockedFieldsJson?: readonly ModelLockedField[];
      readonly lastProbedAt?: Date | null;
      readonly probeEvidenceJson?: ModelProbeEvidenceJson | null;
      readonly configJson: ModelConfigJson;
      readonly status?: ModelEntityStatus;
      readonly createdBy: UserId;
    },
  ): Promise<ModelAssetRow> {
    const rows = await tx
      .insert(modelAssets)
      .values({
        id: input.id,
        providerId: input.providerId,
        modelKey: input.modelKey,
        providerModelId: input.providerModelId,
        modelSlug: input.modelSlug,
        displayName: input.displayName,
        modelType: input.modelType,
        protocolOverride: input.protocolOverride ?? null,
        capabilities: [...input.capabilities],
        thinkingMode: input.thinkingMode ?? 'none',
        capabilitySource: input.capabilitySource ?? 'heuristic',
        lockedFieldsJson: [...(input.lockedFieldsJson ?? [])],
        ...(input.lastProbedAt !== undefined ? { lastProbedAt: input.lastProbedAt } : {}),
        ...(input.probeEvidenceJson !== undefined ? { probeEvidenceJson: input.probeEvidenceJson } : {}),
        configJson: input.configJson,
        status: input.status ?? 'ACTIVE',
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      })
      .returning();
    return rows[0]!;
  },

  async updatePlatform(
    tx: PlatformTx,
    id: ModelAssetId,
    input: {
      readonly displayName?: string;
      readonly protocolOverride?: ModelWireProtocol | null;
      readonly capabilities?: readonly ModelCapability[];
      readonly thinkingMode?: ThinkingMode;
      readonly capabilitySource?: CapabilitySource;
      readonly lockedFieldsJson?: readonly ModelLockedField[];
      readonly lastProbedAt?: Date | null;
      readonly probeEvidenceJson?: ModelProbeEvidenceJson | null;
      readonly configJson?: ModelConfigJson;
      readonly status?: ModelEntityStatus;
      readonly updatedBy: UserId;
    },
  ): Promise<ModelAssetRow | null> {
    const rows = await tx
      .update(modelAssets)
      .set({
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.protocolOverride !== undefined ? { protocolOverride: input.protocolOverride } : {}),
        ...(input.capabilities !== undefined ? { capabilities: [...input.capabilities] } : {}),
        ...(input.thinkingMode !== undefined ? { thinkingMode: input.thinkingMode } : {}),
        ...(input.capabilitySource !== undefined ? { capabilitySource: input.capabilitySource } : {}),
        ...(input.lockedFieldsJson !== undefined ? { lockedFieldsJson: [...input.lockedFieldsJson] } : {}),
        ...(input.lastProbedAt !== undefined ? { lastProbedAt: input.lastProbedAt } : {}),
        ...(input.probeEvidenceJson !== undefined ? { probeEvidenceJson: input.probeEvidenceJson } : {}),
        ...(input.configJson !== undefined ? { configJson: input.configJson } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      })
      .where(and(eq(modelAssets.id, id), isNull(modelAssets.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async softDeletePlatform(tx: PlatformTx, id: ModelAssetId, updatedBy: UserId): Promise<boolean> {
    const rows = await tx
      .update(modelAssets)
      .set({ deletedAt: new Date(), status: 'DISABLED', updatedBy, updatedAt: new Date() })
      .where(and(eq(modelAssets.id, id), isNull(modelAssets.deletedAt)))
      .returning({ id: modelAssets.id });
    return rows.length > 0;
  },

  /** 955 漂移巡检写回模型漂移状态（恢复正常时自动清空旧忽略快照） */
  async updateDriftStatusPlatform(
    tx: PlatformTx,
    id: ModelAssetId,
    input: {
      readonly driftStatus: ModelDriftStatus;
      readonly driftFingerprint: string | null;
      readonly driftDetailsJson: ModelDriftDetailsJson | null;
      readonly driftDetectedAt: Date | null;
      readonly clearIgnore: boolean;
    },
  ): Promise<void> {
    await tx
      .update(modelAssets)
      .set({
        driftStatus: input.driftStatus,
        driftFingerprint: input.driftFingerprint,
        driftDetailsJson: input.driftDetailsJson,
        driftDetectedAt: input.driftDetectedAt,
        ...(input.clearIgnore
          ? { ignoredDriftFingerprint: null, ignoredDriftAt: null, ignoredDriftBy: null }
          : {}),
      })
      .where(and(eq(modelAssets.id, id), isNull(modelAssets.deletedAt)));
  },

  /** 955 运维忽略当前漂移指纹（BR-07） */
  async ignoreDriftPlatform(
    tx: PlatformTx,
    id: ModelAssetId,
    input: { readonly driftFingerprint: string; readonly ignoredBy: UserId },
  ): Promise<ModelAssetRow | null> {
    const rows = await tx
      .update(modelAssets)
      .set({
        ignoredDriftFingerprint: input.driftFingerprint,
        ignoredDriftAt: new Date(),
        ignoredDriftBy: input.ignoredBy,
        updatedBy: input.ignoredBy,
        updatedAt: new Date(),
      })
      .where(and(eq(modelAssets.id, id), isNull(modelAssets.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },
};

export const modelRoutingProfileRepository = {
  /** NFR-03：控制面配置写入事务级咨询锁（事务提交/回滚自动释放，零死锁消除并发编辑竞态） */
  async acquireConfigWriteLockPlatform(tx: PlatformTx): Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('lingshu:model_gateway_config'))`);
  },

  async listPlatform(tx: PlatformTx): Promise<ModelRoutingProfileRow[]> {
    return tx
      .select()
      .from(modelRoutingProfiles)
      .where(isNull(modelRoutingProfiles.deletedAt))
      .orderBy(modelRoutingProfiles.profileType, modelRoutingProfiles.profileKey);
  },

  async findByProfileKeyPlatform(tx: PlatformTx, profileKey: string): Promise<ModelRoutingProfileRow | null> {
    const rows = await tx
      .select()
      .from(modelRoutingProfiles)
      .where(and(eq(modelRoutingProfiles.profileKey, profileKey), isNull(modelRoutingProfiles.deletedAt)))
      .limit(1);
    return rows[0] ?? null;
  },

  async createPlatform(
    tx: PlatformTx,
    input: {
      readonly id: ModelRoutingProfileId;
      readonly profileKey: string;
      readonly displayName: string;
      readonly description?: string;
      readonly profileType: RoutingProfileType;
      readonly ownerModule?: string;
      readonly triggerDescription?: string;
      readonly requiredCapabilities: readonly ModelCapability[];
      readonly proRequiredCapabilities?: readonly ModelCapability[];
      readonly modalityPolicyJson?: ModalityPolicyJson | null;
      readonly thinkingPolicy?: ThinkingPolicy;
      readonly routingMode: RoutingMode;
      readonly fixedChainJson?: readonly string[];
      readonly fastChainJson?: readonly string[];
      readonly proChainJson?: readonly string[];
      readonly autoTierRulesJson?: AutoTierRules | null;
      readonly stickyTtlSeconds?: number;
      readonly canaryConfigJson?: CanaryConfig | null;
      readonly defaultMaxOutputTokens?: number;
      readonly attemptTimeoutMs?: number;
      readonly totalTimeoutMs?: number;
      readonly circuitFailureThreshold?: number;
      readonly circuitCooldownSeconds?: number;
      readonly poolOverride?: ModelResourcePool | null;
      readonly tenantMaxConcurrency?: number;
      readonly tenantRpmLimit?: number;
      readonly tenantTpmLimit?: number;
      readonly embeddingDimensions?: number | null;
      readonly allowCrossFamilyFallback?: boolean;
      readonly enableOutputModeration?: boolean;
      readonly allowVoiceFallback?: boolean;
      readonly planConcurrencyJson?: PlanConcurrencyMap | null;
      readonly status?: ModelEntityStatus;
      readonly createdBy: UserId;
    },
  ): Promise<ModelRoutingProfileRow> {
    const rows = await tx
      .insert(modelRoutingProfiles)
      .values({
        id: input.id,
        profileKey: input.profileKey,
        displayName: input.displayName,
        description: input.description ?? '',
        profileType: input.profileType,
        ownerModule: input.ownerModule ?? 'custom',
        triggerDescription: input.triggerDescription ?? '',
        requiredCapabilities: [...input.requiredCapabilities],
        proRequiredCapabilities: [...(input.proRequiredCapabilities ?? [])],
        modalityPolicyJson: input.modalityPolicyJson ?? null,
        thinkingPolicy: input.thinkingPolicy ?? 'off',
        routingMode: input.routingMode,
        fixedChainJson: [...(input.fixedChainJson ?? [])],
        fastChainJson: [...(input.fastChainJson ?? [])],
        proChainJson: [...(input.proChainJson ?? [])],
        autoTierRulesJson: input.autoTierRulesJson ?? null,
        stickyTtlSeconds: input.stickyTtlSeconds ?? 900,
        canaryConfigJson: input.canaryConfigJson ?? null,
        defaultMaxOutputTokens: input.defaultMaxOutputTokens ?? 4_096,
        attemptTimeoutMs: input.attemptTimeoutMs ?? 45_000,
        totalTimeoutMs: input.totalTimeoutMs ?? 90_000,
        circuitFailureThreshold: input.circuitFailureThreshold ?? 5,
        circuitCooldownSeconds: input.circuitCooldownSeconds ?? 60,
        poolOverride: input.poolOverride ?? null,
        tenantMaxConcurrency: input.tenantMaxConcurrency ?? 5,
        tenantRpmLimit: input.tenantRpmLimit ?? 60,
        tenantTpmLimit: input.tenantTpmLimit ?? 200_000,
        embeddingDimensions: input.embeddingDimensions ?? null,
        allowCrossFamilyFallback: input.allowCrossFamilyFallback ?? false,
        enableOutputModeration: input.enableOutputModeration ?? false,
        allowVoiceFallback: input.allowVoiceFallback ?? false,
        planConcurrencyJson: input.planConcurrencyJson ?? null,
        status: input.status ?? 'ACTIVE',
        createdBy: input.createdBy,
        updatedBy: input.createdBy,
      })
      .returning();
    return rows[0]!;
  },

  async updateByProfileKeyPlatform(
    tx: PlatformTx,
    profileKey: string,
    input: {
      readonly displayName?: string;
      readonly description?: string;
      readonly triggerDescription?: string;
      readonly requiredCapabilities?: readonly ModelCapability[];
      readonly proRequiredCapabilities?: readonly ModelCapability[];
      readonly modalityPolicyJson?: ModalityPolicyJson | null;
      readonly thinkingPolicy?: ThinkingPolicy;
      readonly routingMode?: RoutingMode;
      readonly fixedChainJson?: readonly string[];
      readonly fastChainJson?: readonly string[];
      readonly proChainJson?: readonly string[];
      readonly autoTierRulesJson?: AutoTierRules | null;
      readonly stickyTtlSeconds?: number;
      readonly canaryConfigJson?: CanaryConfig | null;
      readonly defaultMaxOutputTokens?: number;
      readonly attemptTimeoutMs?: number;
      readonly totalTimeoutMs?: number;
      readonly circuitFailureThreshold?: number;
      readonly circuitCooldownSeconds?: number;
      readonly poolOverride?: ModelResourcePool | null;
      readonly tenantMaxConcurrency?: number;
      readonly tenantRpmLimit?: number;
      readonly tenantTpmLimit?: number;
      readonly embeddingDimensions?: number | null;
      readonly allowCrossFamilyFallback?: boolean;
      readonly enableOutputModeration?: boolean;
      readonly allowVoiceFallback?: boolean;
      readonly planConcurrencyJson?: PlanConcurrencyMap | null;
      readonly status?: ModelEntityStatus;
      readonly updatedBy: UserId;
    },
  ): Promise<ModelRoutingProfileRow | null> {
    const rows = await tx
      .update(modelRoutingProfiles)
      .set({
        ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.triggerDescription !== undefined ? { triggerDescription: input.triggerDescription } : {}),
        ...(input.requiredCapabilities !== undefined ? { requiredCapabilities: [...input.requiredCapabilities] } : {}),
        ...(input.proRequiredCapabilities !== undefined
          ? { proRequiredCapabilities: [...input.proRequiredCapabilities] }
          : {}),
        ...(input.modalityPolicyJson !== undefined ? { modalityPolicyJson: input.modalityPolicyJson } : {}),
        ...(input.thinkingPolicy !== undefined ? { thinkingPolicy: input.thinkingPolicy } : {}),
        ...(input.routingMode !== undefined ? { routingMode: input.routingMode } : {}),
        ...(input.fixedChainJson !== undefined ? { fixedChainJson: [...input.fixedChainJson] } : {}),
        ...(input.fastChainJson !== undefined ? { fastChainJson: [...input.fastChainJson] } : {}),
        ...(input.proChainJson !== undefined ? { proChainJson: [...input.proChainJson] } : {}),
        ...(input.autoTierRulesJson !== undefined ? { autoTierRulesJson: input.autoTierRulesJson } : {}),
        ...(input.stickyTtlSeconds !== undefined ? { stickyTtlSeconds: input.stickyTtlSeconds } : {}),
        ...(input.canaryConfigJson !== undefined ? { canaryConfigJson: input.canaryConfigJson } : {}),
        ...(input.defaultMaxOutputTokens !== undefined ? { defaultMaxOutputTokens: input.defaultMaxOutputTokens } : {}),
        ...(input.attemptTimeoutMs !== undefined ? { attemptTimeoutMs: input.attemptTimeoutMs } : {}),
        ...(input.totalTimeoutMs !== undefined ? { totalTimeoutMs: input.totalTimeoutMs } : {}),
        ...(input.circuitFailureThreshold !== undefined ? { circuitFailureThreshold: input.circuitFailureThreshold } : {}),
        ...(input.circuitCooldownSeconds !== undefined ? { circuitCooldownSeconds: input.circuitCooldownSeconds } : {}),
        ...(input.poolOverride !== undefined ? { poolOverride: input.poolOverride } : {}),
        ...(input.tenantMaxConcurrency !== undefined ? { tenantMaxConcurrency: input.tenantMaxConcurrency } : {}),
        ...(input.tenantRpmLimit !== undefined ? { tenantRpmLimit: input.tenantRpmLimit } : {}),
        ...(input.tenantTpmLimit !== undefined ? { tenantTpmLimit: input.tenantTpmLimit } : {}),
        ...(input.embeddingDimensions !== undefined ? { embeddingDimensions: input.embeddingDimensions } : {}),
        ...(input.allowCrossFamilyFallback !== undefined ? { allowCrossFamilyFallback: input.allowCrossFamilyFallback } : {}),
        ...(input.enableOutputModeration !== undefined ? { enableOutputModeration: input.enableOutputModeration } : {}),
        ...(input.allowVoiceFallback !== undefined ? { allowVoiceFallback: input.allowVoiceFallback } : {}),
        ...(input.planConcurrencyJson !== undefined ? { planConcurrencyJson: input.planConcurrencyJson } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        updatedBy: input.updatedBy,
        updatedAt: new Date(),
      })
      .where(and(eq(modelRoutingProfiles.profileKey, profileKey), isNull(modelRoutingProfiles.deletedAt)))
      .returning();
    return rows[0] ?? null;
  },

  async softDeleteByProfileKeyPlatform(
    tx: PlatformTx,
    profileKey: string,
    updatedBy: UserId,
  ): Promise<boolean> {
    const rows = await tx
      .update(modelRoutingProfiles)
      .set({ deletedAt: new Date(), updatedBy, updatedAt: new Date() })
      .where(
        and(
          eq(modelRoutingProfiles.profileKey, profileKey),
          eq(modelRoutingProfiles.profileType, 'custom'),
          isNull(modelRoutingProfiles.deletedAt),
        ),
      )
      .returning({ id: modelRoutingProfiles.id });
    return rows.length > 0;
  },
};

export interface InsertModelInvocationLogInput {
  readonly id: ModelInvocationLogId;
  readonly traceId: TraceId;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly userId: UserId;
  readonly callMode: ModelCallMode;
  readonly profileKey?: string | null;
  readonly routingMode?: RoutingMode | null;
  readonly resolvedTier?: ModelComplexityTier | null;
  readonly tierDecisionSource?: TierDecisionSource | null;
  readonly capabilityFamily: string;
  readonly resourcePool: ModelResourcePool;
  readonly providerId?: string | null;
  readonly modelKey: string;
  readonly protocol: ModelWireProtocol;
  readonly fallbackTraceJson: readonly ModelAttemptTrace[];
  readonly inputUncachedTokens: number;
  readonly inputCachedTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly ttftMs?: number | null;
  readonly totalLatencyMs: number;
  readonly status: ModelInvocationStatus;
  readonly errorCode?: string | null;
  readonly billingMode: ModelBillingMode;
  readonly holdId?: string | null;
  readonly ledgerId?: string | null;
  readonly chargedPoints: number;
  readonly computedPoints?: number | null;
  readonly parentBizKey?: string | null;
  readonly parentHoldId?: string | null;
  readonly asyncJobId?: string | null;
  readonly billingMultiplierBps?: number;
  readonly costCnyMicros: number;
  readonly costUnpriced: boolean;
  readonly jsonRepairLevel?: JsonRepairLevel | null;
  readonly jevCalibrated?: boolean | null;
  readonly jevEngineTier?: JevEngineTier | null;
  readonly redactedRequestBody?: string | null;
  readonly redactedResponseBody?: string | null;
  readonly requestPayloadJson?: Record<string, unknown> | null;
  readonly responsePayloadJson?: Record<string, unknown> | null;
  readonly agentTraceJson?: AgentTraceLink | null;
  readonly trafficLane?: ModelTrafficLane;
  readonly stickyHit?: boolean | null;
  readonly canaryFallback?: boolean;
  readonly tierDecisionLatencyMs?: number | null;
}

const SUMMARY_COLUMNS = {
  id: modelInvocationLogs.id,
  traceId: modelInvocationLogs.traceId,
  idempotencyKey: modelInvocationLogs.idempotencyKey,
  tenantId: modelInvocationLogs.tenantId,
  userId: modelInvocationLogs.userId,
  callMode: modelInvocationLogs.callMode,
  profileKey: modelInvocationLogs.profileKey,
  routingMode: modelInvocationLogs.routingMode,
  resolvedTier: modelInvocationLogs.resolvedTier,
  tierDecisionSource: modelInvocationLogs.tierDecisionSource,
  capabilityFamily: modelInvocationLogs.capabilityFamily,
  resourcePool: modelInvocationLogs.resourcePool,
  providerId: modelInvocationLogs.providerId,
  modelKey: modelInvocationLogs.modelKey,
  protocol: modelInvocationLogs.protocol,
  fallbackTraceJson: modelInvocationLogs.fallbackTraceJson,
  inputUncachedTokens: modelInvocationLogs.inputUncachedTokens,
  inputCachedTokens: modelInvocationLogs.inputCachedTokens,
  cacheWriteTokens: modelInvocationLogs.cacheWriteTokens,
  outputTokens: modelInvocationLogs.outputTokens,
  reasoningTokens: modelInvocationLogs.reasoningTokens,
  ttftMs: modelInvocationLogs.ttftMs,
  totalLatencyMs: modelInvocationLogs.totalLatencyMs,
  status: modelInvocationLogs.status,
  errorCode: modelInvocationLogs.errorCode,
  billingMode: modelInvocationLogs.billingMode,
  holdId: modelInvocationLogs.holdId,
  ledgerId: modelInvocationLogs.ledgerId,
  chargedPoints: modelInvocationLogs.chargedPoints,
  computedPoints: modelInvocationLogs.computedPoints,
  parentBizKey: modelInvocationLogs.parentBizKey,
  parentHoldId: modelInvocationLogs.parentHoldId,
  asyncJobId: modelInvocationLogs.asyncJobId,
  billingMultiplierBps: modelInvocationLogs.billingMultiplierBps,
  costCnyMicros: modelInvocationLogs.costCnyMicros,
  costUnpriced: modelInvocationLogs.costUnpriced,
  jsonRepairLevel: modelInvocationLogs.jsonRepairLevel,
  jevCalibrated: modelInvocationLogs.jevCalibrated,
  jevEngineTier: modelInvocationLogs.jevEngineTier,
  bodyPurgedAt: modelInvocationLogs.bodyPurgedAt,
  agentTraceJson: modelInvocationLogs.agentTraceJson,
  trafficLane: modelInvocationLogs.trafficLane,
  stickyHit: modelInvocationLogs.stickyHit,
  canaryFallback: modelInvocationLogs.canaryFallback,
  tierDecisionLatencyMs: modelInvocationLogs.tierDecisionLatencyMs,
  createdAt: modelInvocationLogs.createdAt,
};

export const modelInvocationLogRepository = {
  async insert(tx: AnyDbTx, input: InsertModelInvocationLogInput): Promise<void> {
    await tx.insert(modelInvocationLogs).values({
      id: input.id,
      traceId: input.traceId,
      idempotencyKey: input.idempotencyKey,
      tenantId: input.tenantId,
      userId: input.userId,
      callMode: input.callMode,
      profileKey: input.profileKey ?? null,
      routingMode: input.routingMode ?? null,
      resolvedTier: input.resolvedTier ?? null,
      tierDecisionSource: input.tierDecisionSource ?? null,
      capabilityFamily: input.capabilityFamily,
      resourcePool: input.resourcePool,
      providerId: input.providerId ?? null,
      modelKey: input.modelKey,
      protocol: input.protocol,
      fallbackTraceJson: [...input.fallbackTraceJson],
      inputUncachedTokens: input.inputUncachedTokens,
      inputCachedTokens: input.inputCachedTokens,
      cacheWriteTokens: input.cacheWriteTokens,
      outputTokens: input.outputTokens,
      reasoningTokens: input.reasoningTokens,
      ttftMs: input.ttftMs ?? null,
      totalLatencyMs: input.totalLatencyMs,
      status: input.status,
      errorCode: input.errorCode ?? null,
      billingMode: input.billingMode,
      holdId: input.holdId ?? null,
      ledgerId: input.ledgerId ?? null,
      chargedPoints: input.chargedPoints,
      computedPoints: input.computedPoints ?? null,
      parentBizKey: input.parentBizKey ?? null,
      parentHoldId: input.parentHoldId ?? null,
      asyncJobId: input.asyncJobId ?? null,
      billingMultiplierBps: input.billingMultiplierBps ?? 10_000,
      costCnyMicros: input.costCnyMicros,
      costUnpriced: input.costUnpriced,
      jsonRepairLevel: input.jsonRepairLevel ?? null,
      jevCalibrated: input.jevCalibrated ?? null,
      jevEngineTier: input.jevEngineTier ?? null,
      redactedRequestBody: input.redactedRequestBody ?? null,
      redactedResponseBody: input.redactedResponseBody ?? null,
      requestPayloadJson: input.requestPayloadJson ?? null,
      responsePayloadJson: input.responsePayloadJson ?? null,
      agentTraceJson: input.agentTraceJson ?? null,
      trafficLane: input.trafficLane ?? 'primary',
      stickyHit: input.stickyHit ?? null,
      canaryFallback: input.canaryFallback ?? false,
      tierDecisionLatencyMs: input.tierDecisionLatencyMs ?? null,
    });
  },

  /**
   * 租户侧按幂等键查询最近一次模型调用明文存证（D7 / P0-1 / P2-4）：
   * 命中 idx_minv_tenant_idem (tenant_id, idempotency_key)，优先返回 SUCCEEDED 记录并按 created_at DESC 排序。
   */
  async findLatestByIdempotencyKey(
    tx: TenantTx,
    tenantId: TenantId,
    idempotencyKey: string,
  ): Promise<ModelInvocationLogRow | null> {
    const rows = await tx
      .select()
      .from(modelInvocationLogs)
      .where(
        and(
          eq(modelInvocationLogs.tenantId, tenantId),
          eq(modelInvocationLogs.idempotencyKey, idempotencyKey),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${modelInvocationLogs.status} = 'SUCCEEDED' THEN 0 ELSE 1 END ASC`,
        desc(modelInvocationLogs.createdAt),
      )
      .limit(1);
    return rows[0] ?? null;
  },

  /** 租户侧查询：强制显式传入必填 tenantId 并在 SQL WHERE 显式过滤 */
  async listByTenant(
    tx: TenantTx,
    tenantId: TenantId,
    filter: { readonly page: number; readonly pageSize: number },
  ): Promise<{ items: ModelInvocationLogSummaryRow[]; total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const whereClause = eq(modelInvocationLogs.tenantId, tenantId);
    const items = await tx
      .select(SUMMARY_COLUMNS)
      .from(modelInvocationLogs)
      .where(whereClause)
      .orderBy(desc(modelInvocationLogs.createdAt))
      .limit(filter.pageSize)
      .offset(offset);
    const totalRows = await tx.select({ value: count() }).from(modelInvocationLogs).where(whereClause);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  },

  /** 管理端跨租户分页查询（严禁 SELECT 正文大字段） */
  async listPlatform(
    tx: PlatformTx,
    filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly since?: Date;
      readonly trafficSource?: 'all' | 'merchant' | 'platform';
      readonly profileKey?: string;
      readonly modelKey?: string;
      readonly status?: ModelInvocationStatus;
      readonly traceId?: string;
      /** 955 统一标识精确检索（匹配 traceId / sessionId / turnId） */
      readonly keyword?: string;
      /** 955 流量泳道与异常筛选 */
      readonly trafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
      readonly tierDecisionSource?: TierDecisionSource;
      readonly capabilityFamily?: string;
      readonly billingMode?: ModelBillingMode;
      readonly parentBizKey?: string;
      readonly parentHoldId?: string;
    },
  ): Promise<{ items: ModelInvocationLogSummaryRow[]; total: number }> {
    const offset = Math.max(0, (filter.page - 1) * filter.pageSize);
    const conditions = [];
    if (filter.since) conditions.push(gte(modelInvocationLogs.createdAt, filter.since));
    if (filter.trafficSource === 'platform') {
      conditions.push(eq(modelInvocationLogs.tenantId, PLATFORM_TENANT_ID));
    } else if (filter.trafficSource === 'merchant') {
      conditions.push(ne(modelInvocationLogs.tenantId, PLATFORM_TENANT_ID));
    }
    if (filter.profileKey) conditions.push(eq(modelInvocationLogs.profileKey, filter.profileKey));
    if (filter.modelKey) conditions.push(eq(modelInvocationLogs.modelKey, filter.modelKey));
    if (filter.status) conditions.push(eq(modelInvocationLogs.status, filter.status));
    if (filter.keyword?.trim()) {
      const kw = filter.keyword.trim();
      conditions.push(
        sql`(${modelInvocationLogs.traceId} = ${kw} OR ${modelInvocationLogs.agentTraceJson}->>'sessionId' = ${kw} OR ${modelInvocationLogs.agentTraceJson}->>'turnId' = ${kw})`,
      );
    } else if (filter.traceId) {
      conditions.push(eq(modelInvocationLogs.traceId, filter.traceId));
    }
    if (filter.trafficLane === 'primary') {
      conditions.push(eq(modelInvocationLogs.trafficLane, 'primary'));
    } else if (filter.trafficLane === 'canary') {
      conditions.push(eq(modelInvocationLogs.trafficLane, 'canary'));
    } else if (filter.trafficLane === 'canary_fallback') {
      conditions.push(eq(modelInvocationLogs.canaryFallback, true));
    } else if (filter.trafficLane === 'jev_fallback') {
      conditions.push(eq(modelInvocationLogs.tierDecisionSource, 'custom_router_fallback'));
    }
    if (filter.tierDecisionSource) {
      conditions.push(eq(modelInvocationLogs.tierDecisionSource, filter.tierDecisionSource));
    }
    if (filter.capabilityFamily) conditions.push(eq(modelInvocationLogs.capabilityFamily, filter.capabilityFamily));
    if (filter.billingMode) conditions.push(eq(modelInvocationLogs.billingMode, filter.billingMode));
    if (filter.parentBizKey) conditions.push(eq(modelInvocationLogs.parentBizKey, filter.parentBizKey));
    if (filter.parentHoldId) conditions.push(eq(modelInvocationLogs.parentHoldId, filter.parentHoldId));

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const items = await tx
      .select(SUMMARY_COLUMNS)
      .from(modelInvocationLogs)
      .where(whereClause)
      .orderBy(desc(modelInvocationLogs.createdAt))
      .limit(filter.pageSize)
      .offset(offset);
    const totalRows = await tx.select({ value: count() }).from(modelInvocationLogs).where(whereClause);
    return { items, total: Number(totalRows[0]?.value ?? 0) };
  },

  /** 管理端单条详情（含脱敏正文摘要） */
  async findByIdPlatform(tx: PlatformTx, id: ModelInvocationLogId): Promise<ModelInvocationLogRow | null> {
    const rows = await tx
      .select()
      .from(modelInvocationLogs)
      .where(eq(modelInvocationLogs.id, id))
      .limit(1);
    return rows[0] ?? null;
  },

  /** 981 守护任务：分批置空超过 30 天的脱敏请求/响应正文大字段 */
  async purgeExpiredBodiesPlatform(
    tx: PlatformTx,
    cutoffDate: Date,
    batchSize = 1000,
  ): Promise<number> {
    const targetIds = await tx
      .select({ id: modelInvocationLogs.id })
      .from(modelInvocationLogs)
      .where(
        and(
          lt(modelInvocationLogs.createdAt, cutoffDate),
          isNull(modelInvocationLogs.bodyPurgedAt),
        ),
      )
      .limit(batchSize);

    if (targetIds.length === 0) return 0;
    const ids = targetIds.map((r) => r.id);
    const updated = await tx
      .update(modelInvocationLogs)
      .set({
        redactedRequestBody: null,
        redactedResponseBody: null,
        requestPayloadJson: null,
        responsePayloadJson: null,
        bodyPurgedAt: new Date(),
      })
      .where(inArray(modelInvocationLogs.id, ids))
      .returning({ id: modelInvocationLogs.id });
    return updated.length;
  },

  /** 981 守护任务：分批物理清理超过 180 天的结构化调用记录 */
  async deleteExpiredLogsPlatform(
    tx: PlatformTx,
    cutoffDate: Date,
    batchSize = 1000,
  ): Promise<number> {
    const targetIds = await tx
      .select({ id: modelInvocationLogs.id })
      .from(modelInvocationLogs)
      .where(lt(modelInvocationLogs.createdAt, cutoffDate))
      .limit(batchSize);

    if (targetIds.length === 0) return 0;
    const ids = targetIds.map((r) => r.id);
    const deleted = await tx
      .delete(modelInvocationLogs)
      .where(inArray(modelInvocationLogs.id, ids))
      .returning({ id: modelInvocationLogs.id });
    return deleted.length;
  },

  /** 管理端运行纵览大盘：在指定时间窗与流量来源内拉取结构化统计行（不读正文大字段） */
  async listMetricsWindowPlatform(
    tx: PlatformTx,
    input: { readonly since: Date; readonly trafficSource: 'all' | 'merchant' | 'platform' },
  ): Promise<
    Array<{
      readonly status: ModelInvocationStatus;
      readonly capabilityFamily: string;
      readonly modelKey: string;
      readonly profileKey: string | null;
      readonly fallbackCount: number;
      readonly totalLatencyMs: number;
      readonly chargedPoints: number;
      readonly computedPoints: number | null;
      readonly costCnyMicros: number;
      readonly inputUncachedTokens: number;
      readonly inputCachedTokens: number;
      readonly outputTokens: number;
      readonly createdAt: Date;
    }>
  > {
    const conditions = [gte(modelInvocationLogs.createdAt, input.since)];
    if (input.trafficSource === 'platform') {
      conditions.push(eq(modelInvocationLogs.tenantId, PLATFORM_TENANT_ID));
    } else if (input.trafficSource === 'merchant') {
      conditions.push(ne(modelInvocationLogs.tenantId, PLATFORM_TENANT_ID));
    }
    const rows = await tx
      .select({
        status: modelInvocationLogs.status,
        capabilityFamily: modelInvocationLogs.capabilityFamily,
        modelKey: modelInvocationLogs.modelKey,
        profileKey: modelInvocationLogs.profileKey,
        fallbackTraceJson: modelInvocationLogs.fallbackTraceJson,
        totalLatencyMs: modelInvocationLogs.totalLatencyMs,
        chargedPoints: modelInvocationLogs.chargedPoints,
        computedPoints: modelInvocationLogs.computedPoints,
        costCnyMicros: modelInvocationLogs.costCnyMicros,
        inputUncachedTokens: modelInvocationLogs.inputUncachedTokens,
        inputCachedTokens: modelInvocationLogs.inputCachedTokens,
        outputTokens: modelInvocationLogs.outputTokens,
        createdAt: modelInvocationLogs.createdAt,
      })
      .from(modelInvocationLogs)
      .where(and(...conditions))
      .orderBy(desc(modelInvocationLogs.createdAt))
      .limit(10_000);

    return rows.map((r) => ({
      status: r.status,
      capabilityFamily: r.capabilityFamily,
      modelKey: r.modelKey,
      profileKey: r.profileKey,
      fallbackCount: Math.max(0, (r.fallbackTraceJson?.length ?? 1) - 1),
      totalLatencyMs: r.totalLatencyMs,
      chargedPoints: r.chargedPoints,
      computedPoints: r.computedPoints ?? null,
      costCnyMicros: Number(r.costCnyMicros ?? 0),
      inputUncachedTokens: r.inputUncachedTokens,
      inputCachedTokens: r.inputCachedTokens,
      outputTokens: r.outputTokens,
      createdAt: r.createdAt,
    }));
  },
};
