import {
  AppError,
  CAPABILITY_SOURCES,
  IdFactory,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  PLATFORM_TENANT_ID,
  buildModelKey,
  computeEffectiveProfileCapabilities,
  createLogger,
  evaluateAssetChangeImpact,
  evaluateRoutingProfileContract,
  normalizeLlmCapabilitiesWithThinking,
  parseModelConfigByType,
  resolveBuiltInModerationConfig,
  sanitizeModelSlug,
  validateCanaryBusinessRules,
  type AutoTierRules,
  type CanaryConfig,
  type CapabilitySource,
  type ModalityPolicyJson,
  type ModelAssetId,
  type ModelCapability,
  type ModelConfigJson,
  type ModelEntityStatus,
  type ModelLockedField,
  type ModelProbeEvidenceJson,
  type ModelProviderId,
  type ModelProviderPreset,
  type ModelResourcePool,
  type ModelType,
  type ModelWireProtocol,
  type PlanConcurrencyMap,
  type PolicyContractAssetRef,
  type PolicyContractProfileRef,
  type PricingMeterEntity,
  type ProviderCapabilityOverridesStored,
  type ProviderDomainOverrideStored,
  type RoutingMode,
  type TenantContext,
  type ThinkingMode,
  type ThinkingPolicy,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAssetRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAssetRow,
  type ModelProviderRow,
  type ModelRoutingProfileRow,
} from '@lingshu/db';
import {
  PROBE_MAX_MODELS_PER_REQUEST,
  UNIFIED_VENDOR_CATALOG,
  encryptApiKey,
  maskApiKey,
  parseAcs3Credential,
  resolveEffectiveProviderEndpoint,
  toProbeEvidence,
  type DecryptedProviderAccount,
  type DecryptedProviderDomainOverride,
  type ModelCircuitBreaker,
  type ModelConfigCache,
  type ModelRuntimeClient,
  type ProbeItem,
} from '@lingshu/model-runtime';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  collectProfileDriftedModels,
  computeGatewayReadiness,
  decryptProviderRowToAccount,
  isAssetDriftIgnored,
  resolveAssetEffectiveProtocol,
  toSafeProviderDto,
} from './model-gateway-bff.helpers.js';
import {
  computeUnpricedModelKeysForProfile,
  executeModelRemovalInTx,
  recommendProfilesForAssets,
  toPolicyAssetRef,
  toPolicyProfileRef,
  validateEmbeddingProfileConstraints,
} from './model-gateway-contract.helpers.js';
import { createModelGatewayObservabilityOps } from './model-gateway-observability.helpers.js';

const logger = createLogger('model-gateway-service');

export interface ModelGatewayServiceDeps {
  readonly db: LingShuDb;
  readonly credentialSecret: string;
  readonly pricingService: PricingService;
  readonly runtimeClient: ModelRuntimeClient;
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
  readonly fileQueryPort?: FileQueryPort;
}

export type ModelGatewayService = ReturnType<typeof createModelGatewayService>;

export interface ProviderDomainOverrideInput {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly clearCredential?: boolean;
  readonly customHeaders?: Record<string, string>;
}

/** 构造 985 计价状态摘要（原位配价展示用，同时兼容 LLM_TOKEN 与 FLAT_UNIT） */
function summarizeMeter(meter: PricingMeterEntity | null) {
  if (!meter) {
    return {
      meterStatus: 'UNPRICED' as const,
      meterMode: null,
      unitName: null,
      unitCostMicros: null,
      pointsPerUnit: null,
      inputUncachedPricePerMillionMicros: null,
      inputCachedPricePerMillionMicros: null,
      cacheWritePricePerMillionMicros: null,
      outputPricePerMillionMicros: null,
    };
  }
  const llmCost = meter.costConfig.mode === 'LLM_TOKEN' ? meter.costConfig : null;
  const flatCost = meter.costConfig.mode === 'FLAT_UNIT' ? meter.costConfig : null;
  const fixedCharge = meter.chargeConfig.strategy === 'FIXED_POINTS' ? meter.chargeConfig : null;
  return {
    meterStatus: meter.status,
    meterMode: meter.mode,
    unitName: flatCost?.unitName ?? null,
    unitCostMicros: flatCost?.unitCostMicros ?? null,
    pointsPerUnit: fixedCharge?.pointsPerUnit ?? null,
    inputUncachedPricePerMillionMicros: llmCost?.inputUncachedPricePerMillionMicros ?? null,
    inputCachedPricePerMillionMicros: llmCost?.inputCachedPricePerMillionMicros ?? null,
    cacheWritePricePerMillionMicros: llmCost?.cacheWritePricePerMillionMicros ?? null,
    outputPricePerMillionMicros: llmCost?.outputPricePerMillionMicros ?? null,
  };
}

function higherPrioritySource(a: CapabilitySource, b: CapabilitySource): CapabilitySource {
  return CAPABILITY_SOURCES.indexOf(a) <= CAPABILITY_SOURCES.indexOf(b) ? a : b;
}

function toModelAssetDto(
  a: ModelAssetRow,
  prov: ModelProviderRow | undefined,
  meter: PricingMeterEntity | null,
) {
  const effectiveProtocol = resolveAssetEffectiveProtocol(prov, a);
  const meterSummary = summarizeMeter(meter);
  return {
    id: a.id,
    providerId: a.providerId,
    providerCode: prov?.providerCode ?? '',
    providerName: prov?.displayName ?? '未知厂商',
    preset: prov?.preset ?? 'custom',
    protocol: effectiveProtocol,
    protocolOverride: a.protocolOverride ?? null,
    modelKey: a.modelKey,
    providerModelId: a.providerModelId,
    modelSlug: a.modelSlug,
    displayName: a.displayName,
    modelType: a.modelType,
    capabilities: a.capabilities,
    thinkingMode: a.thinkingMode,
    capabilitySource: a.capabilitySource,
    lockedFields: a.lockedFieldsJson ?? [],
    lastProbedAt: a.lastProbedAt?.toISOString() ?? null,
    probeEvidence: a.probeEvidenceJson ?? null,
    configJson: resolveBuiltInModerationConfig(effectiveProtocol, a.providerModelId) ?? a.configJson,
    driftStatus: a.driftStatus,
    driftFingerprint: a.driftFingerprint ?? null,
    driftDetailsJson: a.driftDetailsJson ?? null,
    driftDetectedAt: a.driftDetectedAt?.toISOString() ?? null,
    ignoredDriftFingerprint: a.ignoredDriftFingerprint ?? null,
    ignoredDriftAt: a.ignoredDriftAt?.toISOString() ?? null,
    isDriftIgnored: isAssetDriftIgnored(a),
    status: a.status,
    ...meterSummary,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

function assertProviderSupportsModelType(
  provider: ModelProviderRow,
  modelType: ModelType,
  protocolOverride?: ModelWireProtocol | null,
): ModelWireProtocol {
  if (provider.preset === 'custom') {
    const protocol = protocolOverride ?? provider.customProtocol;
    if (!protocol) {
      throw AppError.validation({ customProtocol: ['自定义渠道缺少通信协议配置'] });
    }
    const spec = MODEL_PROTOCOL_MANIFEST[protocol];
    if (!spec.allowedModelTypes.includes(modelType)) {
      throw AppError.validation({
        modelType: [`自定义渠道协议「${spec.label}」不支持「${MODEL_TYPE_LABELS[modelType]}」模型`],
      });
    }
    return protocol;
  }

  const vendorSpec = UNIFIED_VENDOR_CATALOG[provider.preset];
  const domainSpec = vendorSpec.domains[modelType];
  const domainOv = provider.capabilityOverridesJson?.[modelType];
  const effectiveProtocol = protocolOverride ?? domainOv?.protocol ?? domainSpec?.defaultProtocol;
  if (!effectiveProtocol) {
    throw AppError.validation({
      modelType: [`厂商「${provider.displayName}」未声明「${MODEL_TYPE_LABELS[modelType]}」能力域，可先在厂商能力域覆写中补充`],
    });
  }
  const spec = MODEL_PROTOCOL_MANIFEST[effectiveProtocol];
  if (!spec.allowedModelTypes.includes(modelType)) {
    throw AppError.validation({
      protocolOverride: [`协议「${spec.label}」不适用于「${MODEL_TYPE_LABELS[modelType]}」模型`],
    });
  }
  return effectiveProtocol;
}

/** BR-03：始终开启深度思考的 LLM 模型禁止勾选轻量裁决（jev）能力 */
function assertLlmJevThinkingCompatibility(
  modelType: ModelType,
  thinkingMode: ThinkingMode,
  capabilities: readonly ModelCapability[],
): void {
  if (modelType === 'llm' && thinkingMode === 'always_on' && capabilities.includes('jev')) {
    throw AppError.validation({
      capabilities: ['始终开启深度思考的模型不可勾选轻量裁决（jev）能力'],
    });
  }
}

export function createModelGatewayService(deps: ModelGatewayServiceDeps) {
  async function loadAllModelMetersMap(): Promise<Map<string, PricingMeterEntity>> {
    const res = await deps.pricingService.listMetersAdmin({ page: 1, pageSize: 500 });
    if (res.pagination.total > res.items.length) {
      logger.warn({ total: res.pagination.total, loaded: res.items.length }, '计价规则总数超过 500 上限');
    }
    return new Map(res.items.map((m) => [m.meterKey, m]));
  }

  const observabilityOps = createModelGatewayObservabilityOps({
    db: deps.db,
    runtimeClient: deps.runtimeClient,
    configCache: deps.configCache,
    loadAllModelMetersMap,
    fileQueryPort: deps.fileQueryPort,
  });

  async function writeAudit(
    ctx: TenantContext,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ) {
    await withPlatformAdminTransaction(deps.db, async (tx) => {
      await auditRepository.append(tx, {
        tenantId: PLATFORM_TENANT_ID,
        actorUserId: ctx.userId,
        action,
        targetType,
        targetId,
        traceId: ctx.traceId,
        afterSnapshot: metadata,
      });
    });
  }

  function buildStoredOverrides(
    preset: ModelProviderPreset,
    rawOverrides: Partial<Record<ModelType, ProviderDomainOverrideInput>> | undefined,
    existingStored: ProviderCapabilityOverridesStored = {},
  ): {
    readonly stored: ProviderCapabilityOverridesStored;
    readonly clearedIndependentCredDomains: ModelType[];
  } {
    if (preset === 'custom') return { stored: {}, clearedIndependentCredDomains: [] };
    const next: Record<string, ProviderDomainOverrideStored> = { ...existingStored };
    const clearedIndependentCredDomains: ModelType[] = [];
    if (!rawOverrides) return { stored: next as ProviderCapabilityOverridesStored, clearedIndependentCredDomains };

    for (const [domainKey, input] of Object.entries(rawOverrides)) {
      if (!input) continue;
      const domain = domainKey as ModelType;
      const prev = existingStored[domain] ?? {};
      const domainSpec = UNIFIED_VENDOR_CATALOG[preset].domains[domain];
      const protocol = input.protocol ?? prev.protocol ?? domainSpec?.defaultProtocol;

      let encryptedApiKey = prev.encryptedApiKey;
      let apiKeyMask = prev.apiKeyMask;
      if (input.clearCredential) {
        if (prev.encryptedApiKey && domainSpec?.credentialMode === 'aliyun_ak_sk') {
          clearedIndependentCredDomains.push(domain);
        }
        encryptedApiKey = undefined;
        apiKeyMask = undefined;
      } else if (input.apiKey !== undefined && input.apiKey.trim().length > 0) {
        const trimmed = input.apiKey.trim();
        if (protocol === 'moderation_aliyun') {
          parseAcs3Credential(trimmed);
        }
        encryptedApiKey = encryptApiKey(trimmed, deps.credentialSecret);
        apiKeyMask = maskApiKey(trimmed);
      }

      const nextBaseUrl = input.baseUrl !== undefined ? (input.baseUrl.trim() || undefined) : prev.baseUrl;
      const nextProtocol = input.protocol !== undefined ? input.protocol : prev.protocol;
      const nextHeaders = input.customHeaders !== undefined ? input.customHeaders : prev.customHeaders;

      const entry: ProviderDomainOverrideStored = {
        ...(nextProtocol ? { protocol: nextProtocol } : {}),
        ...(nextBaseUrl ? { baseUrl: nextBaseUrl } : {}),
        ...(encryptedApiKey ? { encryptedApiKey } : {}),
        ...(apiKeyMask ? { apiKeyMask } : {}),
        ...(nextHeaders && Object.keys(nextHeaders).length > 0 ? { customHeaders: nextHeaders } : {}),
      };
      if (Object.keys(entry).length === 0) {
        delete next[domain];
      } else {
        next[domain] = entry;
      }
    }

    return { stored: next as ProviderCapabilityOverridesStored, clearedIndependentCredDomains };
  }

  return {
    ...observabilityOps,

    /** 0. 网关就绪度聚合与统一厂商草稿探活（无 reuseCredentialFromProviderId 历史包袱） */
    async getReadiness() {
      const metersMap = await loadAllModelMetersMap();
      return computeGatewayReadiness(deps, metersMap);
    },

    async probeProviderDraft(
      ctx: TenantContext,
      input: {
        readonly preset: ModelProviderPreset;
        readonly customProtocol?: ModelWireProtocol;
        readonly customBaseUrl?: string;
        readonly apiKey?: string;
        readonly customHeaders?: Record<string, string>;
        readonly capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInput>>;
        readonly probeDomain?: ModelType;
        readonly defaultTimeoutMs?: number;
      },
    ) {
      const overrides: Partial<Record<ModelType, DecryptedProviderDomainOverride>> = {};
      for (const [k, v] of Object.entries(input.capabilityOverrides ?? {})) {
        if (!v) continue;
        overrides[k as ModelType] = {
          ...(v.protocol ? { protocol: v.protocol } : {}),
          ...(v.baseUrl ? { baseUrl: v.baseUrl } : {}),
          ...(v.apiKey ? { apiKey: v.apiKey.trim() } : {}),
          ...(v.customHeaders ? { customHeaders: v.customHeaders } : {}),
        };
      }
      const draftAccount: DecryptedProviderAccount = {
        id: IdFactory.modelProvider(),
        providerCode: 'draft_probe',
        displayName: '草稿探活',
        preset: input.preset,
        customProtocol: input.preset === 'custom' ? (input.customProtocol ?? null) : null,
        customBaseUrl: input.preset === 'custom' ? (input.customBaseUrl ?? null) : null,
        apiKey: (input.apiKey ?? '').trim(),
        customHeaders: input.customHeaders ?? {},
        capabilityOverrides: overrides,
        defaultTimeoutMs: input.defaultTimeoutMs ?? 30_000,
      };
      const res = await deps.runtimeClient.adminOps.probeUnifiedProvider(draftAccount, input.probeDomain);
      await writeAudit(ctx, 'model_gateway.provider.probe_draft', 'model_provider', 'draft', {
        preset: input.preset,
        probeDomain: res.domain,
        ok: res.ok,
        latencyMs: res.latencyMs,
      });
      return res;
    },

    /** 1. 统一厂商渠道 CRUD */
    async listProviders() {
      const [[providers, assets], metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          Promise.all([modelProviderRepository.listPlatform(tx), modelAssetRepository.listPlatform(tx)]),
        ),
        loadAllModelMetersMap(),
      ]);
      const assetsByProvider = new Map<string, ModelAssetRow[]>();
      for (const a of assets) {
        const list = assetsByProvider.get(a.providerId) ?? [];
        list.push(a);
        assetsByProvider.set(a.providerId, list);
      }
      return providers.map((p) => toSafeProviderDto(p, assetsByProvider.get(p.id) ?? [], metersMap));
    },

    async createProvider(
      ctx: TenantContext,
      input: {
        readonly providerCode: string;
        readonly displayName: string;
        readonly preset: ModelProviderPreset;
        readonly customProtocol?: ModelWireProtocol;
        readonly customBaseUrl?: string;
        readonly apiKey?: string;
        readonly capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInput>>;
        readonly verifiedProbeLatencyMs?: number;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
      },
    ) {
      const plainApiKey = (input.apiKey ?? '').trim();
      if (input.preset === 'custom') {
        if (!input.customProtocol || !input.customBaseUrl) {
          throw AppError.validation({
            customProtocol: ['自定义渠道必须填写通信协议与基础接口地址'],
          });
        }
        if (!MODEL_PROTOCOL_MANIFEST[input.customProtocol].allowEmptyApiKey && plainApiKey.length < 4) {
          throw AppError.validation({ apiKey: ['API Key 不能为空且不少于 4 位'] });
        }
        if (input.customProtocol === 'moderation_aliyun') {
          parseAcs3Credential(plainApiKey);
        }
      } else if (plainApiKey.length < 4) {
        throw AppError.validation({ apiKey: ['厂商主 API Key 不能为空且不少于 4 位'] });
      }

      const { stored } = buildStoredOverrides(input.preset, input.capabilityOverrides);
      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const dup = await modelProviderRepository.findByCodePlatform(tx, input.providerCode);
        if (dup) throw AppError.conflict(`渠道编码 ${input.providerCode} 已存在`);

        return modelProviderRepository.createPlatform(tx, {
          id: IdFactory.modelProvider(),
          providerCode: input.providerCode,
          displayName: input.displayName,
          preset: input.preset,
          customProtocol: input.preset === 'custom' ? (input.customProtocol ?? null) : null,
          customBaseUrl: input.preset === 'custom' ? (input.customBaseUrl ?? null) : null,
          capabilityOverridesJson: stored,
          encryptedApiKey: plainApiKey ? encryptApiKey(plainApiKey, deps.credentialSecret) : '',
          apiKeyMask: plainApiKey.length === 0 ? '无鉴权' : maskApiKey(plainApiKey),
          customHeadersJson: input.customHeaders ?? {},
          defaultTimeoutMs: input.defaultTimeoutMs ?? 60_000,
          ...(input.verifiedProbeLatencyMs !== undefined
            ? {
                lastProbeStatus: 'OK' as const,
                lastProbeAt: new Date(),
                lastProbeLatencyMs: input.verifiedProbeLatencyMs,
              }
            : {}),
          createdBy: ctx.userId,
        });
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.provider.create', 'model_provider', created.id, {
        providerCode: created.providerCode,
        preset: created.preset,
      });
      return toSafeProviderDto(created, [], new Map());
    },

    async updateProvider(
      ctx: TenantContext,
      id: ModelProviderId,
      input: {
        readonly displayName?: string;
        readonly customProtocol?: ModelWireProtocol;
        readonly customBaseUrl?: string;
        readonly apiKey?: string;
        readonly capabilityOverrides?: Partial<Record<ModelType, ProviderDomainOverrideInput>>;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
        readonly status?: ModelEntityStatus;
        readonly removeFromBackupChains?: boolean;
      },
    ) {
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const current = await modelProviderRepository.findByIdPlatform(tx, id, { forUpdate: true });
        if (!current) throw AppError.notFound('统一厂商渠道不存在');

        const providerAssets = await modelAssetRepository.listByProviderPlatform(tx, id);
        if (current.preset === 'custom' && input.customProtocol && input.customProtocol !== current.customProtocol) {
          const spec = MODEL_PROTOCOL_MANIFEST[input.customProtocol];
          const bad = providerAssets.find((a) => !spec.allowedModelTypes.includes(a.modelType));
          if (bad) {
            throw AppError.conflict(
              `自定义协议「${spec.label}」不支持已挂载的「${MODEL_TYPE_LABELS[bad.modelType]}」模型（${bad.displayName}）`,
            );
          }
          if (input.customProtocol === 'moderation_aliyun') {
            parseAcs3Credential(input.apiKey ?? '');
          }
        }

        const { stored, clearedIndependentCredDomains } = buildStoredOverrides(
          current.preset,
          input.capabilityOverrides,
          current.capabilityOverridesJson ?? {},
        );

        const disablingProvider = input.status === 'DISABLED' && current.status === 'ACTIVE';
        const affectedAssets = disablingProvider
          ? providerAssets.filter((a) => a.status === 'ACTIVE')
          : clearedIndependentCredDomains.length > 0
            ? providerAssets.filter(
                (a) => a.status === 'ACTIVE' && clearedIndependentCredDomains.includes(a.modelType),
              )
            : [];

        const applyProviderUpdate = async () => {
          const updatedRow = await modelProviderRepository.updatePlatform(tx, id, {
            displayName: input.displayName,
            ...(current.preset === 'custom'
              ? {
                  ...(input.customProtocol !== undefined ? { customProtocol: input.customProtocol } : {}),
                  ...(input.customBaseUrl !== undefined ? { customBaseUrl: input.customBaseUrl } : {}),
                }
              : { capabilityOverridesJson: stored }),
            ...(input.apiKey !== undefined && input.apiKey.trim().length > 0
              ? {
                  encryptedApiKey: encryptApiKey(input.apiKey.trim(), deps.credentialSecret),
                  apiKeyMask: maskApiKey(input.apiKey.trim()),
                }
              : {}),
            customHeadersJson: input.customHeaders,
            defaultTimeoutMs: input.defaultTimeoutMs,
            status: input.status,
            updatedBy: ctx.userId,
          });
          if (!updatedRow) throw AppError.notFound('统一厂商渠道不存在');
          return updatedRow;
        };

        if (affectedAssets.length > 0) {
          let updatedRow: ModelProviderRow | null = null;
          const removal = await executeModelRemovalInTx(tx, ctx, {
            removedModelKeys: affectedAssets.map((a) => a.modelKey),
            removeFromBackupChains: Boolean(input.removeFromBackupChains),
            applyTargetChange: async () => {
              // 停用厂商或清空异构域凭证时，均将受影响活跃模型同步切为 DISABLED，杜绝停用厂商下残留可绑定 ACTIVE 模型
              for (const a of affectedAssets) {
                await modelAssetRepository.updatePlatform(tx, a.id as ModelAssetId, {
                  status: 'DISABLED',
                  updatedBy: ctx.userId,
                });
              }
              updatedRow = await applyProviderUpdate();
            },
            targetAudit: {
              action: disablingProvider
                ? 'model_gateway.provider.disable'
                : 'model_gateway.provider.clear_domain_credential',
              targetType: 'model_provider',
              targetId: id,
            },
          });
          return { updated: updatedRow!, removedFromProfileKeys: removal.removedFromProfileKeys };
        }

        const updatedRow = await applyProviderUpdate();
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.provider.update',
          targetType: 'model_provider',
          targetId: id,
          traceId: ctx.traceId,
          afterSnapshot: { status: updatedRow.status },
        });
        return { updated: updatedRow, removedFromProfileKeys: [] as string[] };
      });

      await deps.configCache.invalidateAllInstances();
      const [currentAssets, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) => modelAssetRepository.listByProviderPlatform(tx, id)),
        loadAllModelMetersMap(),
      ]);
      return {
        ...toSafeProviderDto(result.updated, currentAssets, metersMap),
        removedFromProfileKeys: result.removedFromProfileKeys,
      };
    },

    async deleteProvider(ctx: TenantContext, id: ModelProviderId, removeFromBackupChains = false) {
      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
        // 与 updateProvider/saveProfile 保持一致的锁序：先取全局配置写咨询锁，再取行锁，避免并发死锁
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const current = await modelProviderRepository.findByIdPlatform(tx, id, { forUpdate: true });
        if (!current) throw AppError.notFound('统一厂商渠道不存在');
        const assets = await modelAssetRepository.listByProviderPlatform(tx, id);

        return executeModelRemovalInTx(tx, ctx, {
          removedModelKeys: assets.map((a) => a.modelKey),
          removeFromBackupChains,
          applyTargetChange: async () => {
            for (const a of assets) {
              await modelAssetRepository.softDeletePlatform(tx, a.id as ModelAssetId, ctx.userId);
            }
            await modelProviderRepository.softDeletePlatform(tx, id, ctx.userId);
          },
          targetAudit: {
            action: 'model_gateway.provider.delete',
            targetType: 'model_provider',
            targetId: id,
          },
        });
      });

      await deps.configCache.invalidateAllInstances();
      return { deleted: true, removedFromProfileKeys: res.removedFromProfileKeys };
    },

    async probeProvider(ctx: TenantContext, id: ModelProviderId, probeDomain?: ModelType) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('统一厂商渠道不存在');

      const account = decryptProviderRowToAccount(row, deps.credentialSecret);
      const res = await deps.runtimeClient.adminOps.probeUnifiedProvider(account, probeDomain);

      if (!probeDomain) {
        await withPlatformAdminTransaction(deps.db, (tx) =>
          modelProviderRepository.updateProbeResultPlatform(tx, id, {
            status: res.ok ? 'OK' : 'FAILED',
            latencyMs: res.latencyMs,
          }),
        );
      }
      await writeAudit(ctx, 'model_gateway.provider.probe', 'model_provider', id, {
        probeDomain: res.domain,
        ok: res.ok,
        latencyMs: res.latencyMs,
      });
      return res;
    },

    /** 1.5 四层自动发现、开放字典刷新与 L3 按需微探针 */
    async refreshOpenCatalog(ctx: TenantContext) {
      const res = await deps.runtimeClient.adminOps.refreshOpenCatalog();
      await writeAudit(ctx, 'model_gateway.open_catalog.refresh', 'open_catalog', 'models_dev', {
        state: res.state,
        modelCount: res.modelCount,
      });
      return res;
    },

    async discoverProviderModels(id: ModelProviderId, domain?: ModelType | 'all') {
      const [row, existingAssets] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([
          modelProviderRepository.findByIdPlatform(tx, id),
          modelAssetRepository.listByProviderPlatform(tx, id),
        ]),
      );
      if (!row) throw AppError.notFound('统一厂商渠道不存在');

      const account = decryptProviderRowToAccount(row, deps.credentialSecret);
      const discovered = await deps.runtimeClient.adminOps.discoverUnifiedProvider(account, { domain });
      const existingByVendorId = new Map(existingAssets.map((a) => [a.providerModelId, a]));

      const models = discovered.models.map((m) => {
        const mounted = existingByVendorId.get(m.providerModelId);
        if (!mounted) {
          return {
            ...m,
            alreadyMounted: false,
            mountedModelId: null as string | null,
            mountedModelKey: null as string | null,
            lockedFields: [] as ModelLockedField[],
            lastProbedAt: null as string | null,
            probeEvidence: null as ModelProbeEvidenceJson | null,
          };
        }
        const locks = mounted.lockedFieldsJson ?? [];
        const keepCaps = locks.includes('capabilities') || mounted.capabilitySource === 'probed';
        const keepThinking = locks.includes('thinkingMode') || mounted.capabilitySource === 'probed';
        const mergedThinking = keepThinking ? mounted.thinkingMode : m.thinkingMode;
        const rawCaps = keepCaps ? mounted.capabilities : m.capabilities;
        const mergedCaps =
          m.modelType === 'llm' ? normalizeLlmCapabilitiesWithThinking(rawCaps, mergedThinking) : rawCaps;
        const finalSource: CapabilitySource =
          locks.length > 0 ? 'manual' : higherPrioritySource(mounted.capabilitySource, m.capabilitySource);

        return {
          ...m,
          effectiveProtocol: mounted.protocolOverride ?? m.effectiveProtocol,
          capabilities: mergedCaps,
          thinkingMode: mergedThinking,
          capabilitySource: finalSource,
          defaultConfigJson: locks.includes('configJson') ? mounted.configJson : m.defaultConfigJson,
          alreadyMounted: true,
          mountedModelId: mounted.id,
          mountedModelKey: mounted.modelKey,
          lockedFields: locks,
          lastProbedAt: mounted.lastProbedAt?.toISOString() ?? null,
          probeEvidence: mounted.probeEvidenceJson ?? null,
        };
      });

      return {
        catalogStatus: discovered.catalogStatus,
        domains: discovered.domains,
        models,
      };
    },

    async probeProviderModelCapabilities(
      ctx: TenantContext,
      providerId: ModelProviderId,
      targets: ReadonlyArray<{
        readonly providerModelId: string;
        readonly modelAssetId?: ModelAssetId;
        readonly protocolOverride?: ModelWireProtocol;
        readonly capabilitiesToProbe?: ReadonlyArray<ProbeItem>;
      }>,
    ) {
      if (targets.length === 0 || targets.length > PROBE_MAX_MODELS_PER_REQUEST) {
        throw AppError.validation({
          targets: [`单次能力实测请求需包含 1 ~ ${PROBE_MAX_MODELS_PER_REQUEST} 个模型（超出请分批调用）`],
        });
      }
      const [row, existingAssets] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([
          modelProviderRepository.findByIdPlatform(tx, providerId),
          modelAssetRepository.listByProviderPlatform(tx, providerId),
        ]),
      );
      if (!row) throw AppError.notFound('统一厂商渠道不存在');

      const account = decryptProviderRowToAccount(row, deps.credentialSecret);
      const existingByVendorId = new Map(existingAssets.map((a) => [a.providerModelId, a]));
      const existingById = new Map(existingAssets.map((a) => [a.id, a]));

      const probeTargets = targets.map((t) => {
        const mounted = (t.modelAssetId ? existingById.get(t.modelAssetId) : undefined) ?? existingByVendorId.get(t.providerModelId);
        if (mounted && mounted.modelType !== 'llm') {
          throw AppError.validation({ targets: [`L3 能力微探针仅支持对话与多模态（llm）模型：${t.providerModelId}`] });
        }
        const provider = resolveEffectiveProviderEndpoint(
          account,
          'llm',
          t.protocolOverride ?? mounted?.protocolOverride,
        );
        const slug = sanitizeModelSlug(t.providerModelId) || 'probe';
        const modelKeyForLog = mounted?.modelKey ?? buildModelKey(row.providerCode, slug, 'llm');
        return {
          provider,
          providerModelId: t.providerModelId,
          modelKeyForLog,
          items: t.capabilitiesToProbe,
          mounted,
        };
      });

      const rawResults = await deps.runtimeClient.adminOps.probeCapabilities(
        { userId: ctx.userId, traceId: ctx.traceId },
        probeTargets,
      );
      const now = new Date();
      let anyDbUpdated = false;

      const enriched = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const [allAssets, allProfiles] = await Promise.all([
          modelAssetRepository.listPlatform(tx),
          modelRoutingProfileRepository.listPlatform(tx),
        ]);
        const assetsMap = new Map(allAssets.map((a) => [a.modelKey, toPolicyAssetRef(a)]));
        const profilesMap = new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));

        const out = [];
        for (let idx = 0; idx < rawResults.length; idx++) {
          const probeRes = rawResults[idx]!;
          const targetInfo = probeTargets[idx]!;
          const mounted = targetInfo.mounted;
          const freshEvidence = toProbeEvidence(probeRes, now);
          const hasDeterministicOutcome = Object.values(probeRes.results).some(
            (r) => r && r.status !== 'error',
          );

          if (!mounted) {
            out.push({
              providerModelId: probeRes.providerModelId,
              modelAssetId: null,
              results: probeRes.results,
              updatedAsset: false,
            });
            continue;
          }

          const latestRow = allAssets.find((a) => a.id === mounted.id) ?? mounted;
          const locks = latestRow.lockedFieldsJson ?? [];
          const mergedEvidence: ModelProbeEvidenceJson = {
            ...(latestRow.probeEvidenceJson ?? {}),
            ...freshEvidence,
          };

          let nextThinking: ThinkingMode = latestRow.thinkingMode;
          const thinkingOutcome = probeRes.results.thinking_toggle;
          if (
            !locks.includes('thinkingMode') &&
            thinkingOutcome &&
            thinkingOutcome.status !== 'error' &&
            thinkingOutcome.thinkingModeDetected
          ) {
            nextThinking = thinkingOutcome.thinkingModeDetected;
          }

          let nextCaps: ModelCapability[] = [...latestRow.capabilities];
          if (!locks.includes('capabilities')) {
            const capSet = new Set<ModelCapability>(nextCaps);
            for (const item of ['tool_use', 'structured', 'vision', 'audio_in'] as const) {
              const r = probeRes.results[item];
              if (!r || r.status === 'error') continue;
              if (r.status === 'supported') capSet.add(item);
              else capSet.delete(item);
            }
            nextCaps = normalizeLlmCapabilitiesWithThinking([...capSet], nextThinking);
          } else {
            nextCaps = normalizeLlmCapabilitiesWithThinking(nextCaps, nextThinking);
          }

          if (!hasDeterministicOutcome) {
            // AC-04：全部为限流/超时/网络异常时，严禁改写原标签或标已实测，仅记录错误证据供重试
            await modelAssetRepository.updatePlatform(tx, latestRow.id as ModelAssetId, {
              lastProbedAt: now,
              probeEvidenceJson: mergedEvidence,
              updatedBy: ctx.userId,
            });
            out.push({
              providerModelId: probeRes.providerModelId,
              modelAssetId: latestRow.id,
              results: probeRes.results,
              updatedAsset: false,
            });
            continue;
          }

          const candidateRef = toPolicyAssetRef({
            ...latestRow,
            capabilities: nextCaps,
            thinkingMode: nextThinking,
          });
          const impact = evaluateAssetChangeImpact({
            kind: 'edit_model',
            updatedModel: candidateRef,
            allAssetsByKey: assetsMap,
            allProfilesByKey: profilesMap,
          });

          if (impact.verdict === 'BLOCKED') {
            await modelAssetRepository.updatePlatform(tx, latestRow.id as ModelAssetId, {
              lastProbedAt: now,
              probeEvidenceJson: mergedEvidence,
              updatedBy: ctx.userId,
            });
            out.push({
              providerModelId: probeRes.providerModelId,
              modelAssetId: latestRow.id,
              results: probeRes.results,
              updatedAsset: false,
              writebackBlockedByProfiles: impact.impacts,
            });
            continue;
          }

          const nextSource: CapabilitySource = locks.length > 0 ? 'manual' : 'probed';
          await modelAssetRepository.updatePlatform(tx, latestRow.id as ModelAssetId, {
            capabilities: nextCaps,
            thinkingMode: nextThinking,
            capabilitySource: nextSource,
            lastProbedAt: now,
            probeEvidenceJson: mergedEvidence,
            updatedBy: ctx.userId,
          });
          assetsMap.set(latestRow.modelKey, candidateRef);
          anyDbUpdated = true;
          out.push({
            providerModelId: probeRes.providerModelId,
            modelAssetId: latestRow.id,
            results: probeRes.results,
            updatedAsset: true,
            capabilities: nextCaps,
            thinkingMode: nextThinking,
            capabilitySource: nextSource,
          });
        }
        return out;
      });

      if (anyDbUpdated) {
        await deps.configCache.invalidateAllInstances();
      }
      await writeAudit(ctx, 'model_gateway.models.probe_capabilities', 'model_provider', providerId, {
        probedCount: targets.length,
        anyDbUpdated,
      });
      return { items: enriched };
    },

    async importDiscoveredModels(
      ctx: TenantContext,
      providerId: ModelProviderId,
      items: ReadonlyArray<{
        readonly providerModelId: string;
        readonly modelSlug?: string;
        readonly displayName?: string;
        readonly modelType: ModelType;
        readonly protocolOverride?: ModelWireProtocol | null;
        readonly capabilities: readonly ModelCapability[];
        readonly thinkingMode?: ThinkingMode;
        readonly capabilitySource?: CapabilitySource;
        readonly configJson?: unknown;
        readonly syncMetadataOnly?: boolean;
      }>,
    ) {
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const provider = await modelProviderRepository.findByIdPlatform(tx, providerId);
        if (!provider) throw AppError.notFound('统一厂商渠道不存在');

        const importedRows: ModelAssetRow[] = [];
        const syncedRows: ModelAssetRow[] = [];
        let skippedCount = 0;
        // 懒加载并复用全量资产/策略快照，避免 syncMetadataOnly 循环内重复全表查询
        let assetRefsByKey: Map<string, PolicyContractAssetRef> | null = null;
        let profileRefsByKey: Map<string, PolicyContractProfileRef> | null = null;

        for (const item of items) {
          const effectiveProtocol = assertProviderSupportsModelType(
            provider,
            item.modelType,
            item.protocolOverride,
          );
          const existing = await modelAssetRepository.findByProviderAndVendorIdPlatform(
            tx,
            providerId,
            item.providerModelId,
          );

          if (existing) {
            if (!item.syncMetadataOnly) {
              skippedCount += 1;
              continue;
            }
            const locks = existing.lockedFieldsJson ?? [];
            const nextThinking =
              item.modelType === 'llm' && !locks.includes('thinkingMode')
                ? (item.thinkingMode ?? existing.thinkingMode)
                : existing.thinkingMode;
            const rawCaps = !locks.includes('capabilities') ? item.capabilities : existing.capabilities;
            const nextCaps =
              item.modelType === 'llm'
                ? normalizeLlmCapabilitiesWithThinking(rawCaps, nextThinking)
                : [...rawCaps];
            assertLlmJevThinkingCompatibility(item.modelType, nextThinking, nextCaps);
            const nextConfig = !locks.includes('configJson') && item.configJson !== undefined
              ? parseModelConfigByType(item.modelType, item.configJson)
              : existing.configJson;
            const nextSource: CapabilitySource =
              locks.length > 0
                ? 'manual'
                : existing.capabilitySource === 'probed'
                  ? 'probed'
                  : (item.capabilitySource ?? existing.capabilitySource);

            if (assetRefsByKey === null || profileRefsByKey === null) {
              const [allAssets, allProfiles] = await Promise.all([
                modelAssetRepository.listPlatform(tx),
                modelRoutingProfileRepository.listPlatform(tx),
              ]);
              assetRefsByKey = new Map(allAssets.map((a) => [a.modelKey, toPolicyAssetRef(a)]));
              profileRefsByKey = new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));
            }
            const impact = evaluateAssetChangeImpact({
              kind: 'edit_model',
              updatedModel: toPolicyAssetRef({
                ...existing,
                capabilities: nextCaps,
                thinkingMode: nextThinking,
              }),
              allAssetsByKey: assetRefsByKey,
              allProfilesByKey: profileRefsByKey,
            });
            if (impact.verdict === 'BLOCKED') {
              skippedCount += 1;
              continue;
            }

            const updated = await modelAssetRepository.updatePlatform(tx, existing.id as ModelAssetId, {
              capabilities: nextCaps,
              thinkingMode: nextThinking,
              capabilitySource: nextSource,
              configJson: nextConfig,
              updatedBy: ctx.userId,
            });
            if (updated) {
              syncedRows.push(updated);
              assetRefsByKey.set(updated.modelKey, toPolicyAssetRef(updated));
            }
            continue;
          }

          const slug = sanitizeModelSlug(item.modelSlug || item.providerModelId) || 'model';
          const modelKey = buildModelKey(provider.providerCode, slug, item.modelType);
          const dupKey = await modelAssetRepository.findByModelKeyPlatform(tx, modelKey);
          if (dupKey) {
            skippedCount += 1;
            continue;
          }

          const thinkingMode: ThinkingMode = item.modelType === 'llm' ? (item.thinkingMode ?? 'none') : 'none';
          const rawCaps = item.capabilities.length > 0 ? item.capabilities : ['chat' as const];
          const normalizedCaps =
            item.modelType === 'llm'
              ? normalizeLlmCapabilitiesWithThinking(rawCaps, thinkingMode)
              : [...rawCaps];
          assertLlmJevThinkingCompatibility(item.modelType, thinkingMode, normalizedCaps);
          const validatedConfig =
            resolveBuiltInModerationConfig(effectiveProtocol, item.providerModelId) ??
            parseModelConfigByType(item.modelType, item.configJson);

          const created = await modelAssetRepository.createPlatform(tx, {
            id: IdFactory.modelAsset(),
            providerId,
            modelKey,
            providerModelId: item.providerModelId,
            modelSlug: slug,
            displayName: item.displayName?.trim() || item.providerModelId,
            modelType: item.modelType,
            protocolOverride: item.protocolOverride ?? null,
            capabilities: normalizedCaps,
            thinkingMode,
            capabilitySource: item.capabilitySource ?? 'heuristic',
            configJson: validatedConfig,
            createdBy: ctx.userId,
          });
          importedRows.push(created);
        }

        const allProfiles = await modelRoutingProfileRepository.listPlatform(tx);
        const recommendedProfiles = recommendProfilesForAssets(
          [...importedRows, ...syncedRows],
          allProfiles,
        );
        return { provider, importedRows, syncedRows, skippedCount, recommendedProfiles };
      });

      await deps.configCache.invalidateAllInstances();
      const metersMap = await loadAllModelMetersMap();
      await writeAudit(ctx, 'model_gateway.models.import', 'model_provider', providerId, {
        importedCount: result.importedRows.length,
        syncedCount: result.syncedRows.length,
        skippedCount: result.skippedCount,
        importedKeys: result.importedRows.map((r) => r.modelKey),
      });

      return {
        importedCount: result.importedRows.length,
        syncedCount: result.syncedRows.length,
        skippedCount: result.skippedCount,
        importedKeys: result.importedRows.map((r) => r.modelKey),
        imported: result.importedRows.map((a) => toModelAssetDto(a, result.provider, metersMap.get(a.modelKey) ?? null)),
        synced: result.syncedRows.map((a) => toModelAssetDto(a, result.provider, metersMap.get(a.modelKey) ?? null)),
        recommendedProfiles: result.recommendedProfiles,
      };
    },

    /** 2. 模型资产管理（联查 985 计价状态，支持人工锁、反向保护与软删除） */
    async listModels(filter?: {
      readonly providerId?: ModelProviderId;
      readonly status?: ModelEntityStatus;
      readonly modelType?: ModelType;
      readonly capability?: ModelCapability;
    }) {
      const [assets, providers, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          modelAssetRepository.listPlatform(tx, {
            providerId: filter?.providerId,
            status: filter?.status,
            modelType: filter?.modelType,
          }),
        ),
        withPlatformAdminTransaction(deps.db, (tx) => modelProviderRepository.listPlatform(tx)),
        loadAllModelMetersMap(),
      ]);
      const filteredAssets = filter?.capability
        ? assets.filter((a) => a.capabilities.includes(filter.capability!))
        : assets;
      const providerMap = new Map(providers.map((p) => [p.id, p]));
      return filteredAssets.map((a) => toModelAssetDto(a, providerMap.get(a.providerId), metersMap.get(a.modelKey) ?? null));
    },

    async createModel(
      ctx: TenantContext,
      input: {
        readonly providerId: ModelProviderId;
        readonly providerModelId: string;
        readonly modelSlug?: string;
        readonly displayName: string;
        readonly modelType: ModelType;
        readonly protocolOverride?: ModelWireProtocol | null;
        readonly capabilities: readonly ModelCapability[];
        readonly thinkingMode?: ThinkingMode;
        readonly configJson?: unknown;
      },
    ) {
      const provider = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, input.providerId),
      );
      if (!provider) throw AppError.notFound('所属统一厂商渠道不存在');

      const effectiveProtocol = assertProviderSupportsModelType(provider, input.modelType, input.protocolOverride);
      const slug = sanitizeModelSlug(input.modelSlug || input.providerModelId);
      if (!slug) throw AppError.validation({ modelSlug: ['模型标识片段无效'] });

      let modelKey: string;
      try {
        modelKey = buildModelKey(provider.providerCode, slug, input.modelType);
      } catch (err) {
        throw AppError.validation({ modelSlug: [err instanceof Error ? err.message : 'modelKey 格式不合法'] });
      }

      let validatedConfig: ModelConfigJson;
      try {
        validatedConfig =
          resolveBuiltInModerationConfig(effectiveProtocol, input.providerModelId.trim()) ??
          parseModelConfigByType(input.modelType, input.configJson);
      } catch (err) {
        throw AppError.validation({ configJson: [err instanceof Error ? err.message : '模型配置参数校验失败'] });
      }

      const thinkingMode: ThinkingMode = input.modelType === 'llm' ? (input.thinkingMode ?? 'none') : 'none';
      const normalizedCaps =
        input.modelType === 'llm'
          ? normalizeLlmCapabilitiesWithThinking(input.capabilities, thinkingMode)
          : [...input.capabilities];
      assertLlmJevThinkingCompatibility(input.modelType, thinkingMode, normalizedCaps);

      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const dup = await modelAssetRepository.findByModelKeyPlatform(tx, modelKey);
        if (dup) throw AppError.conflict(`模型标识 ${modelKey} 已存在`);
        const dupVendor = await modelAssetRepository.findByProviderAndVendorIdPlatform(
          tx,
          input.providerId,
          input.providerModelId.trim(),
        );
        if (dupVendor) throw AppError.conflict(`该厂商下已挂载模型 ${input.providerModelId.trim()}`);

        return modelAssetRepository.createPlatform(tx, {
          id: IdFactory.modelAsset(),
          providerId: input.providerId,
          modelKey,
          providerModelId: input.providerModelId.trim(),
          modelSlug: slug,
          displayName: input.displayName.trim(),
          modelType: input.modelType,
          protocolOverride: input.protocolOverride ?? null,
          capabilities: normalizedCaps,
          thinkingMode,
          capabilitySource: 'manual',
          lockedFieldsJson: ['capabilities', ...(input.modelType === 'llm' ? (['thinkingMode'] as const) : [])],
          configJson: validatedConfig,
          createdBy: ctx.userId,
        });
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.model.create', 'model_asset', created.id, {
        modelKey,
        modelType: input.modelType,
      });
      const metersMap = await loadAllModelMetersMap();
      return toModelAssetDto(created, provider, metersMap.get(created.modelKey) ?? null);
    },

    async updateModel(
      ctx: TenantContext,
      id: ModelAssetId,
      input: {
        readonly displayName?: string;
        readonly protocolOverride?: ModelWireProtocol | null;
        readonly capabilities?: readonly ModelCapability[];
        readonly thinkingMode?: ThinkingMode;
        readonly configJson?: unknown;
        readonly unlockFields?: readonly ModelLockedField[];
        readonly status?: ModelEntityStatus;
        readonly removeFromBackupChains?: boolean;
      },
    ) {
      const result = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const existing = await modelAssetRepository.findByIdPlatform(tx, id);
        if (!existing) throw AppError.notFound('模型资产不存在');

        const provider = await modelProviderRepository.findByIdPlatform(tx, existing.providerId as ModelProviderId);
        if (input.protocolOverride !== undefined && provider) {
          assertProviderSupportsModelType(provider, existing.modelType, input.protocolOverride);
        }

        let validatedConfig: ModelConfigJson | undefined;
        if (input.configJson !== undefined) {
          try {
            validatedConfig = parseModelConfigByType(existing.modelType, input.configJson);
          } catch (err) {
            throw AppError.validation({ configJson: [err instanceof Error ? err.message : '模型配置参数校验失败'] });
          }
        }

        const lockSet = new Set<ModelLockedField>(existing.lockedFieldsJson ?? []);
        for (const f of input.unlockFields ?? []) lockSet.delete(f);
        if (input.capabilities !== undefined) lockSet.add('capabilities');
        if (input.thinkingMode !== undefined && existing.modelType === 'llm') lockSet.add('thinkingMode');
        if (validatedConfig !== undefined) lockSet.add('configJson');
        const nextLocks = [...lockSet];

        const nextThinking: ThinkingMode =
          existing.modelType === 'llm' ? (input.thinkingMode ?? existing.thinkingMode) : 'none';
        const rawCaps = input.capabilities ?? existing.capabilities;
        const nextCaps =
          existing.modelType === 'llm'
            ? normalizeLlmCapabilitiesWithThinking(rawCaps, nextThinking)
            : [...rawCaps];
        assertLlmJevThinkingCompatibility(existing.modelType, nextThinking, nextCaps);

        const nextSource: CapabilitySource =
          nextLocks.length > 0
            ? 'manual'
            : existing.capabilitySource === 'manual'
              ? (existing.probeEvidenceJson ? 'probed' : 'heuristic')
              : existing.capabilitySource;

        const disabling = input.status === 'DISABLED' && existing.status === 'ACTIVE';
        if (disabling) {
          let updatedRow: ModelAssetRow | null = null;
          const removal = await executeModelRemovalInTx(tx, ctx, {
            removedModelKeys: [existing.modelKey],
            removeFromBackupChains: Boolean(input.removeFromBackupChains),
            applyTargetChange: async () => {
              updatedRow = await modelAssetRepository.updatePlatform(tx, id, {
                displayName: input.displayName,
                ...(input.protocolOverride !== undefined ? { protocolOverride: input.protocolOverride } : {}),
                capabilities: nextCaps,
                thinkingMode: nextThinking,
                capabilitySource: nextSource,
                lockedFieldsJson: nextLocks,
                ...(validatedConfig !== undefined ? { configJson: validatedConfig } : {}),
                status: 'DISABLED',
                updatedBy: ctx.userId,
              });
            },
            targetAudit: {
              action: 'model_gateway.model.disable',
              targetType: 'model_asset',
              targetId: id,
            },
          });
          return { updated: updatedRow!, provider, removedFromProfileKeys: removal.removedFromProfileKeys };
        }

        const candidateRow: ModelAssetRow = {
          ...existing,
          capabilities: nextCaps,
          thinkingMode: nextThinking,
          configJson: validatedConfig ?? existing.configJson,
          status: input.status ?? existing.status,
        };

        const [allAssets, allProfiles] = await Promise.all([
          modelAssetRepository.listPlatform(tx),
          modelRoutingProfileRepository.listPlatform(tx),
        ]);
        const impact = evaluateAssetChangeImpact({
          kind: 'edit_model',
          updatedModel: toPolicyAssetRef(candidateRow),
          allAssetsByKey: new Map(allAssets.map((a) => [a.modelKey, toPolicyAssetRef(a)])),
          allProfilesByKey: new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)])),
        });
        if (impact.verdict === 'BLOCKED') {
          throw AppError.of({
            code: 'MODEL_POLICY_IMPACT_BLOCKED',
            httpStatus: 409,
            message: '修改能力或思考模式会破坏以下启用中的路由策略，请先调整策略后再操作',
            meta: { impacts: impact.impacts },
          });
        }

        // 向量维度回归校验
        if (existing.modelType === 'embedding' && validatedConfig !== undefined) {
          const assetMap = new Map(allAssets.map((a) => [a.modelKey, a]));
          assetMap.set(existing.modelKey, candidateRow);
          for (const p of allProfiles) {
            if (p.status !== 'ACTIVE' || !p.requiredCapabilities.includes('embedding')) continue;
            if (!p.fixedChainJson.includes(existing.modelKey)) continue;
            validateEmbeddingProfileConstraints({
              requiredCapabilities: p.requiredCapabilities,
              embeddingDimensions: p.embeddingDimensions,
              allowCrossFamilyFallback: p.allowCrossFamilyFallback,
              orderedChainKeys: p.fixedChainJson,
              assetMap,
            });
          }
        }

        const updatedRow = await modelAssetRepository.updatePlatform(tx, id, {
          displayName: input.displayName,
          ...(input.protocolOverride !== undefined ? { protocolOverride: input.protocolOverride } : {}),
          capabilities: nextCaps,
          thinkingMode: nextThinking,
          capabilitySource: nextSource,
          lockedFieldsJson: nextLocks,
          ...(validatedConfig !== undefined ? { configJson: validatedConfig } : {}),
          status: input.status,
          updatedBy: ctx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.model.update',
          targetType: 'model_asset',
          targetId: id,
          traceId: ctx.traceId,
          afterSnapshot: {
            status: updatedRow?.status,
            thinkingMode: updatedRow?.thinkingMode,
            lockedFields: nextLocks,
          },
        });
        return { updated: updatedRow!, provider, removedFromProfileKeys: [] as string[] };
      });

      await deps.configCache.invalidateAllInstances();
      const metersMap = await loadAllModelMetersMap();
      return {
        ...toModelAssetDto(result.updated, result.provider ?? undefined, metersMap.get(result.updated.modelKey) ?? null),
        removedFromProfileKeys: result.removedFromProfileKeys,
      };
    },

    async deleteModel(ctx: TenantContext, id: ModelAssetId, removeFromBackupChains = false) {
      const res = await withPlatformAdminTransaction(deps.db, async (tx) => {
        // 统一在事务首行获取全局配置写咨询锁，杜绝与并行写事务的锁序反转
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const existing = await modelAssetRepository.findByIdPlatform(tx, id);
        if (!existing) throw AppError.notFound('模型资产不存在');

        return executeModelRemovalInTx(tx, ctx, {
          removedModelKeys: [existing.modelKey],
          removeFromBackupChains,
          applyTargetChange: async () => {
            // BR-11：仅软删除模型资产，绝不级联删除 pricing_meters 历史计价规则版本
            await modelAssetRepository.softDeletePlatform(tx, id, ctx.userId);
          },
          targetAudit: {
            action: 'model_gateway.model.delete',
            targetType: 'model_asset',
            targetId: id,
          },
        });
      });

      await deps.configCache.invalidateAllInstances();
      return { deleted: true, removedFromProfileKeys: res.removedFromProfileKeys };
    },

    /** 3. 路由策略管理（强一致契约校验 + BR-11 待配价非阻塞预警 + 桥接反向保护） */
    async listProfiles() {
      const [[profiles, assets], metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          Promise.all([modelRoutingProfileRepository.listPlatform(tx), modelAssetRepository.listPlatform(tx)]),
        ),
        loadAllModelMetersMap(),
      ]);
      const assetsByKey = new Map(assets.map((a) => [a.modelKey, a]));
      const profileRefsByKey = new Map(profiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));

      return Promise.all(
        profiles.map(async (p) => {
          const allKeys = [...new Set([...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson])];
          const circuitStates: Record<string, string> = {};
          for (const k of allKeys) {
            const snap = await deps.circuitBreaker.getState(k, p.circuitCooldownSeconds);
            circuitStates[k] = snap.state;
          }
          const ref = profileRefsByKey.get(p.profileKey)!;
          const effectiveCapabilities = computeEffectiveProfileCapabilities(ref, profileRefsByKey);
          const unpricedModelKeys = computeUnpricedModelKeysForProfile(
            ref,
            profileRefsByKey,
            assetsByKey,
            metersMap,
          );
          const driftedModels = collectProfileDriftedModels(p, assetsByKey);
          return {
            ...p,
            proRequiredCapabilities: p.proRequiredCapabilities ?? [],
            modalityPolicyJson: p.modalityPolicyJson ?? null,
            thinkingPolicy: p.thinkingPolicy ?? 'off',
            stickyTtlSeconds: p.stickyTtlSeconds,
            canaryConfigJson: p.canaryConfigJson ?? null,
            driftedModels,
            effectiveCapabilities,
            unpricedModelKeys,
            circuitStates,
            createdAt: p.createdAt.toISOString(),
            updatedAt: p.updatedAt.toISOString(),
          };
        }),
      );
    },

    async saveProfile(
      ctx: TenantContext,
      mode: 'create' | 'update',
      input: {
        readonly profileKey: string;
        readonly displayName: string;
        readonly description?: string;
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
      },
    ) {
      const isConversational = input.requiredCapabilities.some(
        (c) => c === 'chat' || c === 'vision' || c === 'reasoning',
      );
      if (isConversational && input.defaultMaxOutputTokens !== undefined && input.defaultMaxOutputTokens < 64) {
        throw AppError.validation({
          defaultMaxOutputTokens: ['对话策略的默认最大输出 Token 不能小于 64'],
        });
      }

      // 同一路由链内禁止配置重复模型
      const chainsToCheck: Array<{ label: string; field: string; list: readonly string[] }> =
        input.routingMode === 'fixed'
          ? [{ label: '固定主备链', field: 'fixedChainJson', list: input.fixedChainJson ?? [] }]
          : [
              { label: '极速省钱档', field: 'fastChainJson', list: input.fastChainJson ?? [] },
              { label: '旗舰强推理档', field: 'proChainJson', list: input.proChainJson ?? [] },
            ];
      for (const c of chainsToCheck) {
        if (new Set(c.list).size !== c.list.length) {
          throw AppError.validation({
            [c.field]: [`${c.label}中不可配置相同的模型，请为备选故障切换选择不同模型`],
          });
        }
      }

      const metersMap = await loadAllModelMetersMap();
      const txRes = await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);

        const [allProviders, allAssets, allProfiles] = await Promise.all([
          modelProviderRepository.listPlatform(tx),
          modelAssetRepository.listPlatform(tx),
          modelRoutingProfileRepository.listPlatform(tx),
        ]);
        const activeProviderIds = new Set(allProviders.filter((p) => p.status === 'ACTIVE').map((p) => p.id));
        const assetsByKey = new Map(allAssets.map((a) => [a.modelKey, a]));
        const assetRefsByKey = new Map(
          allAssets.map((a) => [
            a.modelKey,
            toPolicyAssetRef(activeProviderIds.has(a.providerId) ? a : { ...a, status: 'DISABLED' }),
          ]),
        );
        const profileRefsByKey = new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)]));

        const existing = allProfiles.find((p) => p.profileKey === input.profileKey);
        if (mode === 'create' && existing) {
          throw AppError.conflict(`路由策略标识 ${input.profileKey} 已存在`);
        }
        if (mode === 'update' && !existing) {
          throw AppError.notFound(`路由策略 ${input.profileKey} 不存在`);
        }

        const targetStatus: ModelEntityStatus = input.status ?? existing?.status ?? 'ACTIVE';
        const nextFixedChain = input.fixedChainJson ?? existing?.fixedChainJson ?? [];
        const nextFastChain = input.fastChainJson ?? existing?.fastChainJson ?? [];
        const nextProChain = input.proChainJson ?? existing?.proChainJson ?? [];

        // 955 FR-02 / BR-03 / BR-04：灰度业务校验 + 自动维护 startedAt 隔离本轮数据
        let resolvedCanaryConfig: CanaryConfig | null =
          input.canaryConfigJson !== undefined
            ? input.canaryConfigJson
            : (existing?.canaryConfigJson ?? null);
        if (resolvedCanaryConfig) {
          const pricedModelKeys = new Set<string>();
          for (const [k, m] of metersMap.entries()) {
            if (m.status === 'ACTIVE') pricedModelKeys.add(k);
          }
          const canaryErr = validateCanaryBusinessRules({
            routingMode: input.routingMode,
            fixedChain: nextFixedChain,
            fastChain: nextFastChain,
            proChain: nextProChain,
            canaryConfig: resolvedCanaryConfig,
            pricedModelKeys,
          });
          if (canaryErr) {
            throw AppError.validation({ canaryConfigJson: [canaryErr] });
          }

          const prevCanary = existing?.canaryConfigJson ?? null;
          const justEnabled = resolvedCanaryConfig.enabled && !prevCanary?.enabled;
          const targetChanged =
            resolvedCanaryConfig.enabled &&
            ((resolvedCanaryConfig.fixedModelKey ?? null) !== (prevCanary?.fixedModelKey ?? null) ||
              (resolvedCanaryConfig.fastModelKey ?? null) !== (prevCanary?.fastModelKey ?? null) ||
              (resolvedCanaryConfig.proModelKey ?? null) !== (prevCanary?.proModelKey ?? null));
          resolvedCanaryConfig = {
            ...resolvedCanaryConfig,
            startedAt: !resolvedCanaryConfig.enabled
              ? null
              : justEnabled || targetChanged || !prevCanary?.startedAt
                ? new Date().toISOString()
                : prevCanary.startedAt,
          };
        }

        const candidateRef = {
          profileKey: input.profileKey,
          displayName: input.displayName,
          profileType: existing?.profileType ?? ('custom' as const),
          requiredCapabilities: input.requiredCapabilities,
          proRequiredCapabilities: input.proRequiredCapabilities ?? existing?.proRequiredCapabilities ?? [],
          modalityPolicyJson:
            input.modalityPolicyJson !== undefined
              ? input.modalityPolicyJson
              : (existing?.modalityPolicyJson ?? null),
          thinkingPolicy: input.thinkingPolicy ?? existing?.thinkingPolicy ?? 'off',
          routingMode: input.routingMode,
          fixedChainJson: nextFixedChain,
          fastChainJson: nextFastChain,
          proChainJson: nextProChain,
          canaryConfigJson: resolvedCanaryConfig,
          status: targetStatus,
        };

        // 若从 ACTIVE 切为 DISABLED，检查是否被其他 ACTIVE 策略 BRIDGE 引用
        if (targetStatus === 'DISABLED' && existing?.status === 'ACTIVE') {
          const disableImpact = evaluateAssetChangeImpact({
            kind: 'disable_or_delete_profile',
            targetProfileKey: input.profileKey,
            allAssetsByKey: assetRefsByKey,
            allProfilesByKey: profileRefsByKey,
          });
          if (disableImpact.verdict === 'BLOCKED') {
            throw AppError.of({
              code: 'MODEL_POLICY_BRIDGE_REFERENCED',
              httpStatus: 409,
              message: '该策略正被其他启用中的对话策略作为模态桥接辅助策略绑定，请先解除上游绑定后再停用',
              meta: { impacts: disableImpact.impacts },
            });
          }
        }

        const nextProfilesMap = new Map(profileRefsByKey);
        nextProfilesMap.set(input.profileKey, candidateRef);

        // ACTIVE 状态强制执行契约校验（不传 allowEmptySystemColdStart：人工保存 ACTIVE 策略必须绑满合规模型）
        if (targetStatus === 'ACTIVE') {
          const contractRes = evaluateRoutingProfileContract(candidateRef, assetRefsByKey, nextProfilesMap);
          if (!contractRes.valid) {
            throw AppError.of({
              code: 'MODEL_POLICY_CONTRACT_VIOLATION',
              httpStatus: 422,
              message: contractRes.violations.map((v) => v.message).join('；'),
              meta: { violations: contractRes.violations },
            });
          }

          // 同时复核是否有上游策略把当前策略作为 BRIDGE 绑定，避免修改 requiredCapabilities 破坏上游桥接
          for (const other of nextProfilesMap.values()) {
            if (other.profileKey === input.profileKey || other.status !== 'ACTIVE' || !other.modalityPolicyJson) {
              continue;
            }
            const usedAsBridge = (['image', 'audio', 'document'] as const).some(
              (mod) =>
                other.modalityPolicyJson![mod].mode === 'BRIDGE' &&
                other.modalityPolicyJson![mod].bridgeProfileKey === input.profileKey,
            );
            if (!usedAsBridge) continue;
            const upstreamCheck = evaluateRoutingProfileContract(other, assetRefsByKey, nextProfilesMap);
            if (!upstreamCheck.valid) {
              throw AppError.of({
                code: 'MODEL_POLICY_BRIDGE_REFERENCED',
                httpStatus: 409,
                message: `修改后将导致绑定该策略的上游策略「${other.displayName}」桥接契约失效`,
                meta: { violations: upstreamCheck.violations },
              });
            }
          }

          const uniqueKeys = [
            ...new Set([
              ...candidateRef.fixedChainJson,
              ...candidateRef.fastChainJson,
              ...candidateRef.proChainJson,
            ]),
          ];
          validateEmbeddingProfileConstraints({
            requiredCapabilities: candidateRef.requiredCapabilities,
            embeddingDimensions: input.embeddingDimensions ?? existing?.embeddingDimensions,
            allowCrossFamilyFallback: input.allowCrossFamilyFallback ?? existing?.allowCrossFamilyFallback,
            orderedChainKeys: candidateRef.routingMode === 'fixed' ? candidateRef.fixedChainJson : uniqueKeys,
            assetMap: assetsByKey,
          });
        }

        const saved: ModelRoutingProfileRow =
          mode === 'create'
            ? await modelRoutingProfileRepository.createPlatform(tx, {
                id: IdFactory.modelRoutingProfile(),
                ...input,
                proRequiredCapabilities: candidateRef.proRequiredCapabilities,
                modalityPolicyJson: candidateRef.modalityPolicyJson,
                thinkingPolicy: candidateRef.thinkingPolicy,
                stickyTtlSeconds: input.stickyTtlSeconds ?? 900,
                canaryConfigJson: resolvedCanaryConfig,
                status: targetStatus,
                profileType: 'custom',
                ownerModule: 'custom',
                createdBy: ctx.userId,
              })
            : (await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, input.profileKey, {
                ...input,
                proRequiredCapabilities: candidateRef.proRequiredCapabilities,
                modalityPolicyJson: candidateRef.modalityPolicyJson,
                thinkingPolicy: candidateRef.thinkingPolicy,
                ...(input.stickyTtlSeconds !== undefined ? { stickyTtlSeconds: input.stickyTtlSeconds } : {}),
                canaryConfigJson: resolvedCanaryConfig,
                status: targetStatus,
                updatedBy: ctx.userId,
              }))!;

        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: `model_gateway.profile.${mode}`,
          targetType: 'model_routing_profile',
          targetId: saved.id,
          traceId: ctx.traceId,
          afterSnapshot: {
            profileKey: saved.profileKey,
            routingMode: saved.routingMode,
            thinkingPolicy: saved.thinkingPolicy,
            status: saved.status,
          },
        });

        const effectiveCapabilities = computeEffectiveProfileCapabilities(candidateRef, nextProfilesMap);
        const unpricedModelKeys = computeUnpricedModelKeysForProfile(
          candidateRef,
          nextProfilesMap,
          assetsByKey,
          metersMap,
        );
        return { saved, effectiveCapabilities, unpricedModelKeys };
      });

      await deps.configCache.invalidateAllInstances();
      return {
        profile: {
          ...txRes.saved,
          effectiveCapabilities: txRes.effectiveCapabilities,
          unpricedModelKeys: txRes.unpricedModelKeys,
        },
        effectiveCapabilities: txRes.effectiveCapabilities,
        unpricedModelKeys: txRes.unpricedModelKeys,
        warnings: [] as string[],
      };
    },

    async updateProfileStatus(ctx: TenantContext, profileKey: string, status: ModelEntityStatus) {
      const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey),
      );
      if (!existing) throw AppError.notFound(`路由策略 ${profileKey} 不存在`);
      return this.saveProfile(ctx, 'update', {
        profileKey: existing.profileKey,
        displayName: existing.displayName,
        description: existing.description,
        triggerDescription: existing.triggerDescription,
        requiredCapabilities: existing.requiredCapabilities,
        proRequiredCapabilities: existing.proRequiredCapabilities,
        modalityPolicyJson: existing.modalityPolicyJson,
        thinkingPolicy: existing.thinkingPolicy,
        routingMode: existing.routingMode,
        fixedChainJson: existing.fixedChainJson,
        fastChainJson: existing.fastChainJson,
        proChainJson: existing.proChainJson,
        autoTierRulesJson: existing.autoTierRulesJson,
        defaultMaxOutputTokens: existing.defaultMaxOutputTokens,
        attemptTimeoutMs: existing.attemptTimeoutMs,
        totalTimeoutMs: existing.totalTimeoutMs,
        circuitFailureThreshold: existing.circuitFailureThreshold,
        circuitCooldownSeconds: existing.circuitCooldownSeconds,
        poolOverride: existing.poolOverride,
        tenantMaxConcurrency: existing.tenantMaxConcurrency,
        tenantRpmLimit: existing.tenantRpmLimit,
        tenantTpmLimit: existing.tenantTpmLimit,
        embeddingDimensions: existing.embeddingDimensions,
        allowCrossFamilyFallback: existing.allowCrossFamilyFallback,
        enableOutputModeration: existing.enableOutputModeration,
        allowVoiceFallback: existing.allowVoiceFallback,
        planConcurrencyJson: existing.planConcurrencyJson,
        status,
      });
    },

    async deleteProfile(ctx: TenantContext, profileKey: string) {
      await withPlatformAdminTransaction(deps.db, async (tx) => {
        await modelRoutingProfileRepository.acquireConfigWriteLockPlatform(tx);
        const existing = await modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey);
        if (!existing) throw AppError.notFound('路由策略不存在');
        if (existing.profileType === 'system') {
          throw AppError.forbidden('系统内置路由策略与代码绑定，禁止删除');
        }

        const [allAssets, allProfiles] = await Promise.all([
          modelAssetRepository.listPlatform(tx),
          modelRoutingProfileRepository.listPlatform(tx),
        ]);
        const impact = evaluateAssetChangeImpact({
          kind: 'disable_or_delete_profile',
          targetProfileKey: profileKey,
          allAssetsByKey: new Map(allAssets.map((a) => [a.modelKey, toPolicyAssetRef(a)])),
          allProfilesByKey: new Map(allProfiles.map((p) => [p.profileKey, toPolicyProfileRef(p)])),
        });
        if (impact.verdict === 'BLOCKED') {
          throw AppError.of({
            code: 'MODEL_POLICY_BRIDGE_REFERENCED',
            httpStatus: 409,
            message: '该策略正被其他启用中的对话策略作为模态桥接辅助策略绑定，禁止删除',
            meta: { impacts: impact.impacts },
          });
        }

        await modelRoutingProfileRepository.softDeleteByProfileKeyPlatform(tx, profileKey, ctx.userId);
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.profile.delete',
          targetType: 'model_routing_profile',
          targetId: existing.id,
          traceId: ctx.traceId,
          afterSnapshot: { profileKey },
        });
      });

      await deps.configCache.invalidateAllInstances();
      return { deleted: true };
    },

    async resetProfileCircuit(ctx: TenantContext, profileKey: string) {
      const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey),
      );
      if (!existing) throw AppError.notFound('路由策略不存在');
      const keys = [...new Set([...existing.fixedChainJson, ...existing.fastChainJson, ...existing.proChainJson])];
      await deps.circuitBreaker.resetModels(keys);
      await writeAudit(ctx, 'model_gateway.profile.reset_circuit', 'model_routing_profile', existing.id, {
        profileKey,
        resetModelKeys: keys,
      });
      return { resetModelKeys: keys };
    },

    /** 955 FR-03：薄封装调用共享漂移巡检执行器（零重复编排） */
    async sweepModelDrifts(ctx: TenantContext, input?: { readonly providerId?: string }) {
      const result = await deps.runtimeClient.adminOps.sweepModelDrifts(
        input?.providerId ? { providerId: input.providerId } : undefined,
      );
      await writeAudit(ctx, 'model_gateway.drift.sweep', 'model_gateway', input?.providerId ?? 'all', {
        ...result,
      });
      return result;
    },

    /** 955 FR-07 / BR-07：忽略当前漂移指纹降噪 */
    async ignoreModelDrift(ctx: TenantContext, id: ModelAssetId) {
      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const existing = await modelAssetRepository.findByIdPlatform(tx, id);
        if (!existing) throw AppError.notFound('模型资产不存在');
        if (existing.driftStatus === 'NORMAL' || !existing.driftFingerprint) {
          throw AppError.validation({ id: ['该模型当前无漂移告警，无需忽略'] });
        }
        const row = await modelAssetRepository.ignoreDriftPlatform(tx, id, {
          driftFingerprint: existing.driftFingerprint,
          ignoredBy: ctx.userId,
        });
        await auditRepository.append(tx, {
          tenantId: PLATFORM_TENANT_ID,
          actorUserId: ctx.userId,
          action: 'model_gateway.model.ignore_drift',
          targetType: 'model_asset',
          targetId: id,
          traceId: ctx.traceId,
          afterSnapshot: {
            modelKey: existing.modelKey,
            driftStatus: existing.driftStatus,
            ignoredDriftFingerprint: existing.driftFingerprint,
          },
        });
        return row!;
      });
      const [provider, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          modelProviderRepository.findByIdPlatform(tx, updated.providerId as ModelProviderId),
        ),
        loadAllModelMetersMap(),
      ]);
      return toModelAssetDto(updated, provider ?? undefined, metersMap.get(updated.modelKey) ?? null);
    },
  };
}
