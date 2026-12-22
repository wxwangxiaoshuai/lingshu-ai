import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  AgentTraceLink,
  AutoTierRules,
  CanaryConfig,
  CapabilitySource,
  ExternalOperationSettlement,
  JevEngineTier,
  JsonRepairLevel,
  ModalityPolicyJson,
  ModelAsyncCapabilityFamily,
  ModelAsyncJobStatus,
  ModelAttemptTrace,
  ModelBillingMode,
  ModelCallMode,
  ModelCapability,
  ModelComplexityTier,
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
  ModelTrafficLane,
  ModelType,
  ModelWireProtocol,
  PlanCode,
  PlanConcurrencyMap,
  ProviderCapabilityOverridesStored,
  RoutingMode,
  RoutingProfileType,
  ThinkingMode,
  ThinkingPolicy,
  TierDecisionSource,
  UserRole,
} from '@lingshu/shared';

/**
 * 1. 模型渠道配置表（model_providers）
 * 平台级配置表（withPlatformAdminTransaction）；零物理外键；API Key 以 AES-256-GCM 加密存储。
 */
export const modelProviders = pgTable(
  'model_providers',
  {
    id: text('id').primaryKey(),
    providerCode: text('provider_code').notNull(),
    displayName: text('display_name').notNull(),
    preset: text('preset').$type<ModelProviderPreset>().notNull().default('custom'),
    customProtocol: text('custom_protocol').$type<ModelWireProtocol | null>(),
    customBaseUrl: text('custom_base_url'),
    capabilityOverridesJson: jsonb('capability_overrides_json')
      .$type<ProviderCapabilityOverridesStored>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    apiKeyMask: text('api_key_mask').notNull(),
    customHeadersJson: jsonb('custom_headers_json').$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    defaultTimeoutMs: integer('default_timeout_ms').notNull().default(60_000),
    status: text('status').$type<ModelEntityStatus>().notNull().default('ACTIVE'),
    lastProbeAt: timestamp('last_probe_at', { withTimezone: true }),
    lastProbeStatus: text('last_probe_status'),
    lastProbeLatencyMs: integer('last_probe_latency_ms'),
    /** 955 上游模型漂移最近一次巡检时间、状态与原因 */
    lastDriftCheckedAt: timestamp('last_drift_checked_at', { withTimezone: true }),
    lastDriftCheckStatus: text('last_drift_check_status').$type<ModelDriftCheckStatus | null>(),
    lastDriftCheckMessage: text('last_drift_check_message'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_mprv_provider_code')
      .on(t.providerCode)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_mprv_status').on(t.status),
  ],
);

/**
 * 2. 模型资产目录表（model_assets）
 * 1:1 对齐 985 pricing_meters.meter_key（model_key 创建后只读锁定）；零物理外键。
 */
export const modelAssets = pgTable(
  'model_assets',
  {
    id: text('id').primaryKey(),
    providerId: text('provider_id').notNull(),
    modelKey: text('model_key').notNull(),
    providerModelId: text('provider_model_id').notNull(),
    modelSlug: text('model_slug').notNull(),
    displayName: text('display_name').notNull(),
    modelType: text('model_type').$type<ModelType>().notNull().default('llm'),
    protocolOverride: text('protocol_override').$type<ModelWireProtocol | null>(),
    capabilities: jsonb('capabilities').$type<ModelCapability[]>().notNull().default(sql`'["chat"]'::jsonb`),
    thinkingMode: text('thinking_mode').$type<ThinkingMode>().notNull().default('none'),
    capabilitySource: text('capability_source').$type<CapabilitySource>().notNull().default('heuristic'),
    lockedFieldsJson: jsonb('locked_fields_json').$type<ModelLockedField[]>().notNull().default(sql`'[]'::jsonb`),
    lastProbedAt: timestamp('last_probed_at', { withTimezone: true }),
    probeEvidenceJson: jsonb('probe_evidence_json').$type<ModelProbeEvidenceJson | null>(),
    configJson: jsonb('config_json').$type<ModelConfigJson>().notNull().default(sql`'{}'::jsonb`),
    /** 955 上游漂移状态、确定性指纹、差异详情与忽略降噪快照 */
    driftStatus: text('drift_status').$type<ModelDriftStatus>().notNull().default('NORMAL'),
    driftFingerprint: text('drift_fingerprint'),
    driftDetailsJson: jsonb('drift_details_json').$type<ModelDriftDetailsJson | null>(),
    driftDetectedAt: timestamp('drift_detected_at', { withTimezone: true }),
    ignoredDriftFingerprint: text('ignored_drift_fingerprint'),
    ignoredDriftAt: timestamp('ignored_drift_at', { withTimezone: true }),
    ignoredDriftBy: text('ignored_drift_by'),
    status: text('status').$type<ModelEntityStatus>().notNull().default('ACTIVE'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_mmod_model_key')
      .on(t.modelKey)
      .where(sql`${t.deletedAt} IS NULL`),
    uniqueIndex('uq_mmod_provider_model')
      .on(t.providerId, t.providerModelId)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_mmod_provider').on(t.providerId),
    index('idx_mmod_status').on(t.status),
    index('idx_mmod_type_status').on(t.modelType, t.status),
  ],
);

/**
 * 3. 模型路由策略表（model_routing_profiles）
 * 支持系统内置（system，禁止删除）与自定义策略（custom），支持 fixed 固定主备与 auto_tier 2 档智能分级。
 */
export const modelRoutingProfiles = pgTable(
  'model_routing_profiles',
  {
    id: text('id').primaryKey(),
    profileKey: text('profile_key').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description').notNull().default(''),
    profileType: text('profile_type').$type<RoutingProfileType>().notNull().default('custom'),
    ownerModule: text('owner_module').notNull().default('custom'),
    triggerDescription: text('trigger_description').notNull().default(''),
    requiredCapabilities: jsonb('required_capabilities').$type<ModelCapability[]>().notNull().default(sql`'["chat"]'::jsonb`),
    proRequiredCapabilities: jsonb('pro_required_capabilities').$type<ModelCapability[]>().notNull().default(sql`'[]'::jsonb`),
    modalityPolicyJson: jsonb('modality_policy_json').$type<ModalityPolicyJson | null>(),
    thinkingPolicy: text('thinking_policy').$type<ThinkingPolicy>().notNull().default('off'),
    routingMode: text('routing_mode').$type<RoutingMode>().notNull().default('fixed'),
    fixedChainJson: jsonb('fixed_chain_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    fastChainJson: jsonb('fast_chain_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    proChainJson: jsonb('pro_chain_json').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    autoTierRulesJson: jsonb('auto_tier_rules_json').$type<AutoTierRules | null>(),
    /** 955 会话粘滞滑动热窗秒数（0 关闭，默认 900s）与策略级轻量灰度配置 */
    stickyTtlSeconds: integer('sticky_ttl_seconds').notNull().default(900),
    canaryConfigJson: jsonb('canary_config_json').$type<CanaryConfig | null>(),
    defaultMaxOutputTokens: integer('default_max_output_tokens').notNull().default(4_096),
    attemptTimeoutMs: integer('attempt_timeout_ms').notNull().default(45_000),
    totalTimeoutMs: integer('total_timeout_ms').notNull().default(90_000),
    circuitFailureThreshold: integer('circuit_failure_threshold').notNull().default(5),
    circuitCooldownSeconds: integer('circuit_cooldown_seconds').notNull().default(60),
    poolOverride: text('pool_override').$type<ModelResourcePool | null>(),
    tenantMaxConcurrency: integer('tenant_max_concurrency').notNull().default(5),
    tenantRpmLimit: integer('tenant_rpm_limit').notNull().default(60),
    tenantTpmLimit: integer('tenant_tpm_limit').notNull().default(200_000),
    embeddingDimensions: integer('embedding_dimensions'),
    allowCrossFamilyFallback: boolean('allow_cross_family_fallback').notNull().default(false),
    enableOutputModeration: boolean('enable_output_moderation').notNull().default(false),
    allowVoiceFallback: boolean('allow_voice_fallback').notNull().default(false),
    planConcurrencyJson: jsonb('plan_concurrency_json').$type<PlanConcurrencyMap | null>(),
    status: text('status').$type<ModelEntityStatus>().notNull().default('ACTIVE'),
    createdBy: text('created_by').notNull(),
    updatedBy: text('updated_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('uq_mprf_profile_key')
      .on(t.profileKey)
      .where(sql`${t.deletedAt} IS NULL`),
    index('idx_mprf_type_status').on(t.profileType, t.status),
  ],
);

/**
 * 4. 模型调用脱敏观测日志表（model_invocation_logs）
 * 多租户业务观测表：商家侧强制 tenantId 显式过滤，管理端走 *Platform，PG FORCE RLS 作纵深防线。
 * 正文大字段 30 天定时置空，结构化指标保留 180 天。
 */
export const modelInvocationLogs = pgTable(
  'model_invocation_logs',
  {
    id: text('id').primaryKey(),
    traceId: text('trace_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    callMode: text('call_mode').$type<ModelCallMode>().notNull(),
    profileKey: text('profile_key'),
    routingMode: text('routing_mode').$type<RoutingMode | null>(),
    resolvedTier: text('resolved_tier').$type<ModelComplexityTier | null>(),
    tierDecisionSource: text('tier_decision_source').$type<TierDecisionSource | null>(),
    capabilityFamily: text('capability_family').notNull(),
    resourcePool: text('resource_pool').$type<ModelResourcePool>().notNull(),
    providerId: text('provider_id'),
    modelKey: text('model_key').notNull(),
    protocol: text('protocol').$type<ModelWireProtocol>().notNull(),
    fallbackTraceJson: jsonb('fallback_trace_json').$type<ModelAttemptTrace[]>().notNull().default(sql`'[]'::jsonb`),
    inputUncachedTokens: integer('input_uncached_tokens').notNull().default(0),
    inputCachedTokens: integer('input_cached_tokens').notNull().default(0),
    cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    reasoningTokens: integer('reasoning_tokens').notNull().default(0),
    ttftMs: integer('ttft_ms'),
    totalLatencyMs: integer('total_latency_ms').notNull().default(0),
    status: text('status').$type<ModelInvocationStatus>().notNull(),
    errorCode: text('error_code'),
    billingMode: text('billing_mode').$type<ModelBillingMode>().notNull(),
    holdId: text('hold_id'),
    ledgerId: text('ledger_id'),
    chargedPoints: integer('charged_points').notNull().default(0),
    computedPoints: integer('computed_points'),
    parentBizKey: text('parent_biz_key'),
    parentHoldId: text('parent_hold_id'),
    asyncJobId: text('async_job_id'),
    billingMultiplierBps: integer('billing_multiplier_bps').notNull().default(10_000),
    costCnyMicros: bigint('cost_cny_micros', { mode: 'number' }).notNull().default(0),
    costUnpriced: boolean('cost_unpriced').notNull().default(false),
    jsonRepairLevel: text('json_repair_level').$type<JsonRepairLevel | null>(),
    jevCalibrated: boolean('jev_calibrated'),
    jevEngineTier: text('jev_engine_tier').$type<JevEngineTier | null>(),
    redactedRequestBody: text('redacted_request_body'),
    redactedResponseBody: text('redacted_response_body'),
    requestPayloadJson: jsonb('request_payload_json').$type<Record<string, unknown> | null>(),
    responsePayloadJson: jsonb('response_payload_json').$type<Record<string, unknown> | null>(),
    bodyEncryptionKeyId: text('body_encryption_key_id'),
    bodyPurgedAt: timestamp('body_purged_at', { withTimezone: true }),
    agentTraceJson: jsonb('agent_trace_json').$type<AgentTraceLink | null>(),
    /** 955 流量泳道、粘滞命中、灰度回退与 JEV 语义路由裁决耗时 */
    trafficLane: text('traffic_lane').$type<ModelTrafficLane>().notNull().default('primary'),
    stickyHit: boolean('sticky_hit'),
    canaryFallback: boolean('canary_fallback').notNull().default(false),
    tierDecisionLatencyMs: integer('tier_decision_latency_ms'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_minv_created_at').on(t.createdAt),
    index('idx_minv_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_minv_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_minv_model_created').on(t.modelKey, t.createdAt),
    index('idx_minv_profile_created').on(t.profileKey, t.createdAt),
    index('idx_minv_trace_id').on(t.traceId),
    index('idx_minv_billing_mode_created').on(t.billingMode, t.createdAt),
    index('idx_minv_async_job_id')
      .on(t.asyncJobId)
      .where(sql`${t.asyncJobId} IS NOT NULL`),
  ],
);

/**
 * 5. 范式 B 异步模型作业表（model_async_jobs）
 * 多租户异步长耗时 AIGC 媒资与语音作业主表：租户侧强制显式 tenantId + createTenantScope，PG FORCE RLS 作纵深防线；零物理外键。
 */
export const modelAsyncJobs = pgTable(
  'model_async_jobs',
  {
    id: text('id').primaryKey(),
    tenantId: text('tenant_id').notNull(),
    userId: text('user_id').notNull(),
    originStoreId:text('origin_store_id'),
    actorRole: text('actor_role').$type<UserRole>().notNull(),
    planCode: text('plan_code').$type<PlanCode | null>(),
    traceId: text('trace_id').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    capabilityFamily: text('capability_family').$type<ModelAsyncCapabilityFamily>().notNull(),
    status: text('status').$type<ModelAsyncJobStatus>().notNull().default('PENDING'),
    callMode: text('call_mode').$type<ModelCallMode>().notNull(),
    profileKey: text('profile_key'),
    providerId: text('provider_id'),
    modelKey: text('model_key'),
    protocol: text('protocol').$type<ModelWireProtocol | null>(),
    vendorTaskId: text('vendor_task_id'),
    billingMode: text('billing_mode').$type<ModelBillingMode>().notNull(),
    holdId: text('hold_id'),
    parentBizKey: text('parent_biz_key'),
    parentHoldId: text('parent_hold_id'),
    freeOnFailure: boolean('free_on_failure').notNull().default(true),
    enableOutputModeration: boolean('enable_output_moderation').notNull().default(false),
    billingMultiplierBps: integer('billing_multiplier_bps').notNull().default(10_000),
    callbackTokenHash: text('callback_token_hash').notNull(),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    bizType: text('biz_type'),
    bizRefId: text('biz_ref_id'),
    retriedFromJobId: text('retried_from_job_id'),
    inputSummaryJson: jsonb('input_summary_json').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    dispatchState: jsonb('dispatch_state').$type<ModelAsyncDispatchState>(),
    workerPayloadJson: jsonb('worker_payload_json').$type<Record<string, unknown> | null>(),
    outputFilesJson: jsonb('output_files_json').$type<Array<Record<string, unknown>>>().notNull().default(sql`'[]'::jsonb`),
    resultJson: jsonb('result_json').$type<Record<string, unknown> | null>(),
    usageJson: jsonb('usage_json').$type<Record<string, unknown> | null>(),
    billingSummaryJson: jsonb('billing_summary_json').$type<Record<string, unknown> | null>(),
    fallbackTraceJson: jsonb('fallback_trace_json').$type<ModelAttemptTrace[]>().notNull().default(sql`'[]'::jsonb`),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    pollCount: integer('poll_count').notNull().default(0),
    transferAttempts: integer('transfer_attempts').notNull().default(0),
    nextPollAt: timestamp('next_poll_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_majob_origin_store').on(t.tenantId,t.originStoreId),
    uniqueIndex('uq_majob_tenant_idem').on(t.tenantId, t.idempotencyKey),
    index('idx_majob_poll_scan')
      .on(t.status, t.nextPollAt)
      .where(sql`${t.status} IN ('QUEUED', 'RUNNING', 'TRANSFERRING')`),
    index('idx_majob_expires_scan')
      .on(t.status, t.expiresAt)
      .where(sql`${t.status} IN ('PENDING', 'QUEUED', 'RUNNING', 'TRANSFERRING')`),
    index('idx_majob_tenant_created').on(t.tenantId, t.createdAt),
    index('idx_majob_status_cap_created').on(t.status, t.capabilityFamily, t.createdAt),
    index('idx_majob_retried_from')
      .on(t.retriedFromJobId)
      .where(sql`${t.retriedFromJobId} IS NOT NULL`),
  ],
);

/** 937：异步模型结算状态扩展（通用结算字段 + 模型成本明细） */
export interface ModelAsyncSettlementState extends ExternalOperationSettlement {
  readonly computedPoints?: number | null;
  readonly costCnyMicros?: number;
  readonly costUnpriced?: boolean;
}

/** 937：异步模型派发状态（JSONB，向后兼容 940 存量行） */
export interface ModelAsyncDispatchState {
  phase: 'READY' | 'SENDING' | 'REJECTED' | 'ACCEPTED' | 'UNKNOWN' | 'COMPLETED';
  attempt: number;
  claimId: string;
  claimedAt: string;
  receiptRef: string | null;
  completedSteps: string[];
  /** 独立结算进度，与作业终态解耦，防止结算成功后写 SUCCEEDED 失败造成双扣 */
  settlement?: ModelAsyncSettlementState;
  /** TIMEOUT 后观测到的上游迟到终态证据（不逆转 TIMEOUT 终态） */
  lateOutcome?: {
    observedAt: string;
    upstreamStatus: 'SUCCEEDED' | 'FAILED';
    vendorTaskId: string | null;
    rawUnits?: number;
    errorCode?: string;
  };
  /** 平台管理员对 UNKNOWN / 迟到成功的人工带证据裁决记录 */
  manualResolution?: {
    action: 'ATTACH_RECEIPT' | 'CONFIRM_NOT_ACCEPTED' | 'MANUAL_CLOSE';
    actorUserId: string;
    evidenceRef: string;
    reason: string;
    resolvedAt: string;
    releaseHold?: boolean;
  };
}

export type ModelProviderRow = typeof modelProviders.$inferSelect;
export type ModelAssetRow = typeof modelAssets.$inferSelect;
export type ModelRoutingProfileRow = typeof modelRoutingProfiles.$inferSelect;
export type ModelInvocationLogRow = typeof modelInvocationLogs.$inferSelect;
export type ModelAsyncJobRow = typeof modelAsyncJobs.$inferSelect;
