import {
  AppError,
  IdFactory,
  MODEL_CAPABILITY_LABELS,
  MODEL_PROTOCOL_MANIFEST,
  MODEL_TYPE_LABELS,
  PLATFORM_TENANT_ID,
  buildModelKey,
  createLogger,
  parseModelConfigByType,
  resolveBuiltInModerationConfig,
  sanitizeModelSlug,
  type AutoTierRules,
  type EmbeddingModelConfig,
  type FileId,
  type ModelAssetId,
  type ModelAsyncCapabilityFamily,
  type ModelAsyncJobId,
  type ModelAsyncJobStatus,
  type ModelBillingMode,
  type ModelCapability,
  type ModelConfigJson,
  type ModelEntityStatus,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type ModelProviderId,
  type ModelProviderPreset,
  type ModelResourcePool,
  type ModelType,
  type ModelWireProtocol,
  type PlanConcurrencyMap,
  type PricingMeterEntity,
  type RoutingMode,
  type TenantContext,
  type TenantId,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAssetRepository,
  modelAsyncJobRepository,
  modelInvocationLogRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAssetRow,
  type ModelProviderRow,
} from '@lingshu/db';
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
  parseAcs3Credential,
  toAsyncJobSnapshot,
  type ModelCircuitBreaker,
  type ModelConfigCache,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
import type { PricingService } from '@lingshu/core-domains/catalog-pricing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  DIRECT_MODEL_PROFILE_LABEL,
  computeGatewayReadiness,
  loadReadableNameResolver,
  resolveProviderCredential,
} from './model-gateway-bff.helpers.js';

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

function toSafeProviderDto(row: ModelProviderRow, modelCount: number, unpricedModelCount = 0) {
  return {
    id: row.id,
    providerCode: row.providerCode,
    displayName: row.displayName,
    preset: row.preset,
    protocol: row.protocol,
    baseUrl: row.baseUrl,
    apiKeyMask: row.apiKeyMask,
    customHeaders: row.customHeadersJson ?? {},
    defaultTimeoutMs: row.defaultTimeoutMs,
    status: row.status,
    lastProbeAt: row.lastProbeAt?.toISOString() ?? null,
    lastProbeStatus: row.lastProbeStatus ?? null,
    lastProbeLatencyMs: row.lastProbeLatencyMs ?? null,
    modelCount,
    unpricedModelCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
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

/** 978 BR-03 / COPY-03 / COPY-04：向量策略固定维度与跨族容灾红线校验 */
function validateEmbeddingProfileConstraints(input: {
  readonly requiredCapabilities: readonly ModelCapability[];
  readonly embeddingDimensions?: number | null;
  readonly allowCrossFamilyFallback?: boolean;
  readonly orderedChainKeys: readonly string[];
  readonly assetMap: ReadonlyMap<string, ModelAssetRow>;
}): void {
  if (!input.requiredCapabilities.includes('embedding')) return;

  if (!input.embeddingDimensions || input.embeddingDimensions <= 0) {
    throw AppError.validation({
      embeddingDimensions: ['向量检索策略必须设置固定输出维度（如 1024 或 1536）'],
    });
  }

  let baselineFamily: string | null = null;
  for (const mk of input.orderedChainKeys) {
    const asset = input.assetMap.get(mk);
    if (!asset) continue;
    const cfg = asset.configJson as Partial<EmbeddingModelConfig> | undefined;
    const supported = cfg?.supportedDimensions ?? (cfg?.defaultDimensions ? [cfg.defaultDimensions] : []);
    if (!supported.includes(input.embeddingDimensions)) {
      throw AppError.validation({
        fixedChainJson: [
          `模型「${asset.displayName}」不支持 ${input.embeddingDimensions} 维输出，请更换模型或调整策略固定维度。`,
        ],
      });
    }

    const family = (cfg?.embeddingFamily?.trim() || asset.providerModelId).toLowerCase();
    if (baselineFamily === null) {
      baselineFamily = family;
    } else if (family !== baselineFamily && !input.allowCrossFamilyFallback) {
      throw AppError.validation({
        fixedChainJson: [
          '不同向量模型的向量空间不可混用，请仅为同一模型配置多渠道主备，避免污染知识库索引。',
        ],
      });
    }
  }
}

export function createModelGatewayService(deps: ModelGatewayServiceDeps) {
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

  async function findReferencingActiveProfiles(modelKeys: readonly string[]): Promise<string[]> {
    if (modelKeys.length === 0) return [];
    const keySet = new Set(modelKeys);
    const profiles = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelRoutingProfileRepository.listPlatform(tx),
    );
    const refs: string[] = [];
    for (const p of profiles) {
      if (p.status !== 'ACTIVE') continue;
      const allKeys = [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson];
      if (allKeys.some((k) => keySet.has(k))) {
        refs.push(p.displayName || p.profileKey);
      }
    }
    return refs;
  }

  async function loadAllModelMetersMap(): Promise<Map<string, PricingMeterEntity>> {
    const res = await deps.pricingService.listMetersAdmin({ page: 1, pageSize: 500 });
    if (res.pagination.total > res.items.length) {
      logger.warn(
        { total: res.pagination.total, loaded: res.items.length },
        '计价规则总数超过单次拉取上限 500，后续需升级分页聚合',
      );
    }
    return new Map(res.items.map((m) => [m.meterKey, m]));
  }

  return {
    /** 0. 网关就绪度聚合与无落库草稿探活 */
    async getReadiness() {
      const metersMap = await loadAllModelMetersMap();
      return computeGatewayReadiness(deps, metersMap);
    },

    async probeProviderDraft(
      ctx: TenantContext,
      input: {
        readonly preset: ModelProviderPreset;
        readonly protocol: ModelWireProtocol;
        readonly baseUrl: string;
        readonly apiKey?: string;
        readonly reuseCredentialFromProviderId?: ModelProviderId;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
      },
    ) {
      const { plainApiKey, reusedFromId } = await resolveProviderCredential(deps, input);
      const res = await deps.runtimeClient.adminOps.probeProvider({
        id: IdFactory.modelProvider(),
        providerCode: 'draft_probe',
        displayName: '草稿探活',
        preset: input.preset,
        protocol: input.protocol,
        baseUrl: input.baseUrl,
        apiKey: plainApiKey,
        customHeaders: input.customHeaders ?? {},
        defaultTimeoutMs: input.defaultTimeoutMs ?? 30_000,
      });
      await writeAudit(ctx, 'model_gateway.provider.probe_draft', 'model_provider', reusedFromId ?? 'draft', {
        preset: input.preset,
        protocol: input.protocol,
        reusedCredential: Boolean(reusedFromId),
        ok: res.ok,
        latencyMs: res.latencyMs,
      });
      return res;
    },

    /** 1. 渠道管理 */
    async listProviders() {
      const [[providers, assets], metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          Promise.all([modelProviderRepository.listPlatform(tx), modelAssetRepository.listPlatform(tx)]),
        ),
        loadAllModelMetersMap(),
      ]);
      const countMap = new Map<string, number>();
      const unpricedMap = new Map<string, number>();
      for (const a of assets) {
        countMap.set(a.providerId, (countMap.get(a.providerId) ?? 0) + 1);
        if (a.status === 'ACTIVE' && a.modelType !== 'realtime_voice') {
          const meter = metersMap.get(a.modelKey);
          if (!meter || meter.status !== 'ACTIVE') {
            unpricedMap.set(a.providerId, (unpricedMap.get(a.providerId) ?? 0) + 1);
          }
        }
      }
      return providers.map((p) =>
        toSafeProviderDto(p, countMap.get(p.id) ?? 0, unpricedMap.get(p.id) ?? 0),
      );
    },

    async createProvider(
      ctx: TenantContext,
      input: {
        readonly providerCode: string;
        readonly displayName: string;
        readonly preset: ModelProviderPreset;
        readonly protocol: ModelWireProtocol;
        readonly baseUrl: string;
        readonly apiKey?: string;
        readonly reuseCredentialFromProviderId?: ModelProviderId;
        readonly verifiedProbeLatencyMs?: number;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
      },
    ) {
      const { plainApiKey, reusedFromId } = await resolveProviderCredential(deps, input);
      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const dup = await modelProviderRepository.findByCodePlatform(tx, input.providerCode);
        if (dup) {
          throw AppError.conflict(`渠道编码 ${input.providerCode} 已存在`);
        }
        return modelProviderRepository.createPlatform(tx, {
          id: IdFactory.modelProvider(),
          providerCode: input.providerCode,
          displayName: input.displayName,
          preset: input.preset,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          encryptedApiKey: encryptApiKey(plainApiKey, deps.credentialSecret),
          apiKeyMask: plainApiKey.trim().length === 0 ? '无鉴权' : maskApiKey(plainApiKey),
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
        protocol: created.protocol,
        reusedCredential: Boolean(reusedFromId),
      });
      return toSafeProviderDto(created, 0, 0);
    },

    async updateProvider(
      ctx: TenantContext,
      id: ModelProviderId,
      input: {
        readonly displayName?: string;
        readonly protocol?: ModelWireProtocol;
        readonly baseUrl?: string;
        readonly apiKey?: string;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
        readonly status?: ModelEntityStatus;
      },
    ) {
      if (input.protocol !== undefined || input.status === 'DISABLED') {
        const assets = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAssetRepository.listPlatform(tx, { providerId: id }),
        );
        if (input.status === 'DISABLED') {
          const refs = await findReferencingActiveProfiles(assets.map((a) => a.modelKey));
          if (refs.length > 0) {
            throw AppError.conflict(`该渠道下模型正被生效路由策略引用（${refs.join('、')}），请先从策略中移除后再停用`);
          }
        }
        if (input.protocol !== undefined) {
          const spec = MODEL_PROTOCOL_MANIFEST[input.protocol];
          const incompatible = assets.filter((a) => !spec.allowedModelTypes.includes(a.modelType));
          if (incompatible.length > 0) {
            throw AppError.conflict(
              `渠道协议「${spec.label}」不支持已挂载的「${MODEL_TYPE_LABELS[incompatible[0]!.modelType]}」模型（${incompatible[0]!.displayName}），请先调整或新建对应协议渠道`,
            );
          }
        }
      }

      const updated = await withPlatformAdminTransaction(deps.db, async (tx) => {
        if (input.apiKey !== undefined || input.protocol !== undefined) {
          // 串行校验凭证与协议，避免两次并发编辑保存出不匹配的组合。
          const current = await modelProviderRepository.findByIdPlatform(tx, id, { forUpdate: true });
          if (!current) throw AppError.notFound('模型渠道不存在');
          const nextProtocol = input.protocol ?? current.protocol;
          if (nextProtocol === 'moderation_aliyun' && (input.apiKey !== undefined || nextProtocol !== current.protocol)) {
            parseAcs3Credential(input.apiKey ?? '');
          }
          if (nextProtocol !== current.protocol && current.protocol === 'moderation_aliyun' && input.apiKey === undefined) {
            throw AppError.validation({ apiKey: ['切换审核协议时，请提交新协议的凭证配置'] });
          }
        }
        return modelProviderRepository.updatePlatform(tx, id, {
          displayName: input.displayName,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          ...(input.apiKey !== undefined
            ? {
                encryptedApiKey: encryptApiKey(input.apiKey, deps.credentialSecret),
                apiKeyMask: input.apiKey.trim().length === 0 ? '无鉴权' : maskApiKey(input.apiKey),
              }
            : {}),
          customHeadersJson: input.customHeaders,
          defaultTimeoutMs: input.defaultTimeoutMs,
          status: input.status,
          updatedBy: ctx.userId,
        });
      });
      if (!updated) throw AppError.notFound('模型渠道不存在');

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.provider.update', 'model_provider', id, {
        status: updated.status,
        protocol: updated.protocol,
      });
      const [currentAssets, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) =>
          modelAssetRepository.listPlatform(tx, { providerId: id }),
        ),
        loadAllModelMetersMap(),
      ]);
      const unpricedCount = currentAssets.filter((a) => {
        if (a.status !== 'ACTIVE' || a.modelType === 'realtime_voice') return false;
        const meter = metersMap.get(a.modelKey);
        return !meter || meter.status !== 'ACTIVE';
      }).length;
      return toSafeProviderDto(updated, currentAssets.length, unpricedCount);
    },

    async deleteProvider(ctx: TenantContext, id: ModelProviderId) {
      const assets = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.listPlatform(tx, { providerId: id }),
      );
      const refs = await findReferencingActiveProfiles(assets.map((a) => a.modelKey));
      if (refs.length > 0) {
        throw AppError.conflict(`该渠道下模型正被生效路由策略引用（${refs.join('、')}），禁止删除`);
      }

      const deleted = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.softDeletePlatform(tx, id, ctx.userId),
      );
      if (!deleted) throw AppError.notFound('模型渠道不存在');

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.provider.delete', 'model_provider', id, {});
      return { deleted: true };
    },

    async probeProvider(ctx: TenantContext, id: ModelProviderId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('模型渠道不存在');

      const res = await deps.runtimeClient.adminOps.probeProvider({
        id: row.id as ModelProviderId,
        providerCode: row.providerCode,
        displayName: row.displayName,
        preset: row.preset,
        protocol: row.protocol,
        baseUrl: row.baseUrl,
        apiKey: decryptApiKey(row.encryptedApiKey, deps.credentialSecret),
        customHeaders: row.customHeadersJson ?? {},
        defaultTimeoutMs: row.defaultTimeoutMs,
      });

      await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.updateProbeResultPlatform(tx, id, {
          status: res.ok ? 'OK' : 'FAILED',
          latencyMs: res.latencyMs,
        }),
      );
      await writeAudit(ctx, 'model_gateway.provider.probe', 'model_provider', id, {
        ok: res.ok,
        latencyMs: res.latencyMs,
      });
      return res;
    },

    async discoverVendorModels(id: ModelProviderId) {
      const [row, existingAssets] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([
          modelProviderRepository.findByIdPlatform(tx, id),
          modelAssetRepository.listPlatform(tx, { providerId: id }),
        ]),
      );
      if (!row) throw AppError.notFound('模型渠道不存在');

      const existingIds = new Set(existingAssets.map((a) => a.providerModelId));
      const discovered = await deps.runtimeClient.adminOps.discoverVendorModels({
        id: row.id as ModelProviderId,
        providerCode: row.providerCode,
        displayName: row.displayName,
        preset: row.preset,
        protocol: row.protocol,
        baseUrl: row.baseUrl,
        apiKey: decryptApiKey(row.encryptedApiKey, deps.credentialSecret),
        customHeaders: row.customHeadersJson ?? {},
        defaultTimeoutMs: row.defaultTimeoutMs,
      });

      return {
        ...discovered,
        models: discovered.models.map((m) => ({
          ...m,
          alreadyImported: existingIds.has(m.providerModelId),
        })),
      };
    },

    async importVendorModels(
      ctx: TenantContext,
      providerId: ModelProviderId,
      items: ReadonlyArray<{
        readonly providerModelId: string;
        readonly modelSlug?: string;
        readonly displayName?: string;
        readonly modelType: ModelType;
        readonly capabilities: readonly ModelCapability[];
        readonly configJson?: unknown;
      }>,
    ) {
      const provider = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, providerId),
      );
      if (!provider) throw AppError.notFound('模型渠道不存在');

      const protocolSpec = MODEL_PROTOCOL_MANIFEST[provider.protocol];
      for (const item of items) {
        if (!protocolSpec.allowedModelTypes.includes(item.modelType)) {
          throw AppError.validation({
            modelType: [
              `渠道协议「${protocolSpec.label}」仅允许挂载${protocolSpec.allowedModelTypes.map((t) => MODEL_TYPE_LABELS[t]).join(' / ')}模型`,
            ],
          });
        }
      }
      let importedCount = 0;
      let skippedCount = 0;
      const importedKeys: string[] = [];

      await withPlatformAdminTransaction(deps.db, async (tx) => {
        for (const item of items) {
          const exists = await modelAssetRepository.findByProviderAndVendorIdPlatform(
            tx,
            providerId,
            item.providerModelId,
          );
          if (exists) {
            skippedCount += 1;
            continue;
          }
          const slug = sanitizeModelSlug(item.modelSlug || item.providerModelId) || 'model';
          const modelKey = buildModelKey(provider.providerCode, slug, item.modelType);
          const dupKey = await modelAssetRepository.findByModelKeyPlatform(tx, modelKey);
          if (dupKey) {
            skippedCount += 1;
            continue;
          }
          const validatedConfig = resolveBuiltInModerationConfig(provider.protocol, item.providerModelId)
            ?? parseModelConfigByType(item.modelType, item.configJson);
          await modelAssetRepository.createPlatform(tx, {
            id: IdFactory.modelAsset(),
            providerId,
            modelKey,
            providerModelId: item.providerModelId,
            modelSlug: slug,
            displayName: item.displayName?.trim() || item.providerModelId,
            modelType: item.modelType,
            capabilities: item.capabilities.length > 0 ? item.capabilities : ['chat'],
            configJson: validatedConfig,
            createdBy: ctx.userId,
          });
          importedCount += 1;
          importedKeys.push(modelKey);
        }
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.models.import', 'model_provider', providerId, {
        importedCount,
        skippedCount,
        importedKeys,
      });
      return { importedCount, skippedCount, importedKeys };
    },

    /** 2. 模型资产管理（联查 985 计价状态，支持按 modelType / capability 筛选） */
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
      return filteredAssets.map((a) => {
        const prov = providerMap.get(a.providerId);
        const meterSummary = summarizeMeter(metersMap.get(a.modelKey) ?? null);
        return {
          id: a.id,
          providerId: a.providerId,
          providerCode: prov?.providerCode ?? '',
          providerName: prov?.displayName ?? '未知渠道',
          protocol: prov?.protocol ?? 'openai_chat',
          modelKey: a.modelKey,
          providerModelId: a.providerModelId,
          modelSlug: a.modelSlug,
          displayName: a.displayName,
          modelType: a.modelType,
          capabilities: a.capabilities,
          configJson: resolveBuiltInModerationConfig(prov?.protocol, a.providerModelId) ?? a.configJson,
          status: a.status,
          ...meterSummary,
          createdAt: a.createdAt.toISOString(),
          updatedAt: a.updatedAt.toISOString(),
        };
      });
    },

    async createModel(
      ctx: TenantContext,
      input: {
        readonly providerId: ModelProviderId;
        readonly providerModelId: string;
        readonly modelSlug?: string;
        readonly displayName: string;
        readonly modelType: ModelType;
        readonly capabilities: readonly ModelCapability[];
        readonly configJson?: unknown;
      },
    ) {
      const provider = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, input.providerId),
      );
      if (!provider) throw AppError.notFound('所属模型渠道不存在');

      const protocolSpec = MODEL_PROTOCOL_MANIFEST[provider.protocol];
      if (!protocolSpec.allowedModelTypes.includes(input.modelType)) {
        throw AppError.validation({
          modelType: [
            `渠道协议「${protocolSpec.label}」不支持「${MODEL_TYPE_LABELS[input.modelType]}」模型，请更换渠道或新建对应协议渠道`,
          ],
        });
      }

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
        validatedConfig = resolveBuiltInModerationConfig(provider.protocol, input.providerModelId.trim())
          ?? parseModelConfigByType(input.modelType, input.configJson);
      } catch (err) {
        throw AppError.validation({ configJson: [err instanceof Error ? err.message : '模型配置参数校验失败'] });
      }

      const created = await withPlatformAdminTransaction(deps.db, async (tx) => {
        const dup = await modelAssetRepository.findByModelKeyPlatform(tx, modelKey);
        if (dup) throw AppError.conflict(`模型标识 ${modelKey} 已存在`);
        return modelAssetRepository.createPlatform(tx, {
          id: IdFactory.modelAsset(),
          providerId: input.providerId,
          modelKey,
          providerModelId: input.providerModelId.trim(),
          modelSlug: slug,
          displayName: input.displayName.trim(),
          modelType: input.modelType,
          capabilities: input.capabilities,
          configJson: validatedConfig,
          createdBy: ctx.userId,
        });
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.model.create', 'model_asset', created.id, {
        modelKey,
        modelType: input.modelType,
      });
      return created;
    },

    async updateModel(
      ctx: TenantContext,
      id: ModelAssetId,
      input: {
        readonly displayName?: string;
        readonly capabilities?: readonly ModelCapability[];
        readonly configJson?: unknown;
        readonly status?: ModelEntityStatus;
      },
    ) {
      const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.findByIdPlatform(tx, id),
      );
      if (!existing) throw AppError.notFound('模型资产不存在');

      let validatedConfig: ModelConfigJson | undefined;
      if (input.configJson !== undefined) {
        try {
          validatedConfig = parseModelConfigByType(existing.modelType, input.configJson);
        } catch (err) {
          throw AppError.validation({ configJson: [err instanceof Error ? err.message : '模型配置参数校验失败'] });
        }
      }

      if (input.status === 'DISABLED') {
        const refs = await findReferencingActiveProfiles([existing.modelKey]);
        if (refs.length > 0) {
          throw AppError.conflict(`模型 ${existing.modelKey} 正被生效路由策略引用（${refs.join('、')}），禁止停用`);
        }
      }

      // 978 P1-3：修改 capabilities 或 configJson 时，复检所有引用该模型的 ACTIVE 策略不变量
      if (input.capabilities !== undefined || validatedConfig !== undefined) {
        const nextAsset: ModelAssetRow = {
          ...existing,
          capabilities: input.capabilities ? [...input.capabilities] : existing.capabilities,
          configJson: validatedConfig ?? existing.configJson,
        };
        const profiles = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelRoutingProfileRepository.listPlatform(tx),
        );
        const activeReferencing = profiles.filter(
          (p) =>
            p.status === 'ACTIVE' &&
            [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson].includes(existing.modelKey),
        );
        for (const p of activeReferencing) {
          for (const reqCap of p.requiredCapabilities) {
            if (reqCap !== 'logprobs' && !nextAsset.capabilities.includes(reqCap)) {
              const capLabel = MODEL_CAPABILITY_LABELS[reqCap] ?? reqCap;
              throw AppError.conflict(
                `模型正被生效策略「${p.displayName}」引用，不可移除必需能力「${capLabel}」`,
              );
            }
          }
          if (p.requiredCapabilities.includes('embedding')) {
            const chainAssets = await withPlatformAdminTransaction(deps.db, (tx) =>
              modelAssetRepository.findByModelKeysPlatform(tx, p.fixedChainJson),
            );
            const map = new Map(chainAssets.map((a) => [a.modelKey, a]));
            map.set(existing.modelKey, nextAsset);
            validateEmbeddingProfileConstraints({
              requiredCapabilities: p.requiredCapabilities,
              embeddingDimensions: p.embeddingDimensions,
              allowCrossFamilyFallback: p.allowCrossFamilyFallback,
              orderedChainKeys: p.fixedChainJson,
              assetMap: map,
            });
          }
        }
      }

      const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.updatePlatform(tx, id, {
          displayName: input.displayName,
          capabilities: input.capabilities,
          configJson: validatedConfig,
          status: input.status,
          updatedBy: ctx.userId,
        }),
      );
      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.model.update', 'model_asset', id, { status: updated?.status });
      return updated;
    },

    /** 3. 路由策略管理（含 985 ACTIVE 校验、能力校验与实时熔断状态） */
    async listProfiles() {
      const profiles = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.listPlatform(tx),
      );
      return Promise.all(
        profiles.map(async (p) => {
          const allKeys = [...new Set([...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson])];
          const circuitStates: Record<string, string> = {};
          for (const k of allKeys) {
            const snap = await deps.circuitBreaker.getState(k, p.circuitCooldownSeconds);
            circuitStates[k] = snap.state;
          }
          return {
            ...p,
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
        readonly routingMode: RoutingMode;
        readonly fixedChainJson?: readonly string[];
        readonly fastChainJson?: readonly string[];
        readonly proChainJson?: readonly string[];
        readonly autoTierRulesJson?: AutoTierRules | null;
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
          defaultMaxOutputTokens: ['对话/视觉/推理策略的默认最大输出 Token 不能小于 64'],
        });
      }
      const chainKeys =
        input.routingMode === 'fixed'
          ? (input.fixedChainJson ?? [])
          : [...(input.fastChainJson ?? []), ...(input.proChainJson ?? [])];

      if (input.routingMode === 'fixed' && (input.fixedChainJson?.length ?? 0) === 0) {
        throw AppError.validation({ fixedChainJson: ['固定主备模式至少需要配置 1 个主模型'] });
      }
      if (
        input.routingMode === 'auto_tier' &&
        ((input.fastChainJson?.length ?? 0) === 0 || (input.proChainJson?.length ?? 0) === 0)
      ) {
        throw AppError.validation({ fastChainJson: ['2 档智能分级模式下极速省钱档与旗舰强推理档均需至少配置 1 个模型'] });
      }

      // 校验同一路由链内严禁配置重复模型（如主备相同无切换意义）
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
            [c.field]: [`${c.label}中不可配置相同的模型，请为备选故障切换选择不同模型或留空`],
          });
        }
      }

      // 校验候选模型存在、已配 ACTIVE 985 计价（非 platform 专属池）与能力匹配
      const uniqueKeys = [...new Set(chainKeys)];
      const [assets, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) => modelAssetRepository.findByModelKeysPlatform(tx, uniqueKeys)),
        loadAllModelMetersMap(),
      ]);
      const assetMap = new Map(assets.map((a) => [a.modelKey, a]));
      const warnings: string[] = [];
      const isPlatformOnly = input.poolOverride === 'platform';

      for (const mk of uniqueKeys) {
        const asset = assetMap.get(mk);
        if (!asset || asset.status !== 'ACTIVE') {
          throw AppError.validation({ chain: [`模型 ${mk} 不存在或已停用`] });
        }
        if (!isPlatformOnly) {
          const meter = metersMap.get(mk);
          if (!meter || meter.status !== 'ACTIVE') {
            throw AppError.of({
              code: 'MODEL_METER_INACTIVE',
              httpStatus: 422,
              message: `模型 ${asset.displayName}（${mk}）尚未配置生效单价，请先原位配置单价后再加入生产路由`,
            });
          }
        }
        for (const reqCap of input.requiredCapabilities) {
          const capLabel = MODEL_CAPABILITY_LABELS[reqCap] ?? reqCap;
          if (reqCap === 'logprobs' && !asset.capabilities.includes('logprobs')) {
            warnings.push(`模型 ${asset.displayName} 未开启「${capLabel}」能力，智能判定将自动降级为普通自评且置信度封顶 80%`);
          } else if (reqCap !== 'logprobs' && !asset.capabilities.includes(reqCap)) {
            throw AppError.validation({
              requiredCapabilities: [
                `模型「${asset.displayName}」未标注必需能力「${capLabel}」，请在「渠道与模型 → 全部模型」补充该模型能力或取消此约束`,
              ],
            });
          }
        }
      }

      // 978 BR-03 / COPY-03 / COPY-04：向量策略固定维度与跨族容灾红线校验
      validateEmbeddingProfileConstraints({
        requiredCapabilities: input.requiredCapabilities,
        embeddingDimensions: input.embeddingDimensions,
        allowCrossFamilyFallback: input.allowCrossFamilyFallback,
        orderedChainKeys: input.routingMode === 'fixed' ? (input.fixedChainJson ?? []) : uniqueKeys,
        assetMap,
      });

      const saved = await withPlatformAdminTransaction(deps.db, async (tx) => {
        if (mode === 'create') {
          const dup = await modelRoutingProfileRepository.findByProfileKeyPlatform(tx, input.profileKey);
          if (dup) throw AppError.conflict(`路由策略标识 ${input.profileKey} 已存在`);
          return modelRoutingProfileRepository.createPlatform(tx, {
            id: IdFactory.modelRoutingProfile(),
            ...input,
            profileType: 'custom',
            ownerModule: 'custom',
            createdBy: ctx.userId,
          });
        }
        const updated = await modelRoutingProfileRepository.updateByProfileKeyPlatform(tx, input.profileKey, {
          ...input,
          updatedBy: ctx.userId,
        });
        if (!updated) throw AppError.notFound(`路由策略 ${input.profileKey} 不存在`);
        return updated;
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, `model_gateway.profile.${mode}`, 'model_routing_profile', saved.id, {
        profileKey: saved.profileKey,
        routingMode: saved.routingMode,
      });
      return { profile: saved, warnings };
    },

    async deleteProfile(ctx: TenantContext, profileKey: string) {
      const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.findByProfileKeyPlatform(tx, profileKey),
      );
      if (!existing) throw AppError.notFound('路由策略不存在');
      if (existing.profileType === 'system') {
        throw AppError.forbidden('系统内置路由策略与代码绑定，禁止删除');
      }
      await withPlatformAdminTransaction(deps.db, (tx) =>
        modelRoutingProfileRepository.softDeleteByProfileKeyPlatform(tx, profileKey, ctx.userId),
      );
      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.profile.delete', 'model_routing_profile', existing.id, { profileKey });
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

    /** 4. 运行纵览大盘与脱敏观测明细 */
    async getOverviewMetrics(input: {
      readonly window: '24h' | '7d' | '30d';
      readonly trafficSource: 'all' | 'merchant' | 'platform';
    }) {
      const hours = input.window === '24h' ? 24 : input.window === '7d' ? 168 : 720;
      const since = new Date(Date.now() - hours * 60 * 60 * 1000);
      const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const [rows, activeAsyncJobsCount, async24h] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([
          modelInvocationLogRepository.listMetricsWindowPlatform(tx, {
            since,
            trafficSource: input.trafficSource,
          }),
          modelAsyncJobRepository.countActivePlatform(tx),
          modelAsyncJobRepository.getSuccessRate24hPlatform(tx, since24h),
        ]),
      );

      const totalCalls = rows.length;
      const succeededCalls = rows.filter((r) => r.status === 'SUCCEEDED').length;
      const fallbackCalls = rows.filter((r) => r.fallbackCount > 0).length;
      const totalCostMicros = rows.reduce((sum, r) => sum + r.costCnyMicros, 0);
      const totalDirectChargedPoints = rows.reduce((sum, r) => sum + r.chargedPoints, 0);
      const totalAggregatedComputedPoints = rows.reduce((sum, r) => sum + (r.computedPoints ?? 0), 0);
      const totalChargedPoints = totalDirectChargedPoints + totalAggregatedComputedPoints;

      const latencies = rows.map((r) => r.totalLatencyMs).sort((a, b) => a - b);
      const p95LatencyMs = latencies.length > 0 ? latencies[Math.floor(latencies.length * 0.95)] ?? 0 : 0;

      const byModel = new Map<string, { calls: number; costMicros: number; tokens: number }>();
      const byProfile = new Map<
        string,
        { calls: number; costMicros: number; points: number; directPoints: number; aggregatedPoints: number }
      >();
      const byBucket = new Map<string, { calls: number; fallbacks: number }>();
      const byCapability = new Map<string, { calls: number; costMicros: number; points: number }>();

      for (const r of rows) {
        const cap = byCapability.get(r.capabilityFamily) ?? { calls: 0, costMicros: 0, points: 0 };
        cap.calls += 1;
        cap.costMicros += r.costCnyMicros;
        cap.points += r.chargedPoints + (r.computedPoints ?? 0);
        byCapability.set(r.capabilityFamily, cap);
        const m = byModel.get(r.modelKey) ?? { calls: 0, costMicros: 0, tokens: 0 };
        m.calls += 1;
        m.costMicros += r.costCnyMicros;
        m.tokens += r.inputUncachedTokens + r.inputCachedTokens + r.outputTokens;
        byModel.set(r.modelKey, m);

        const pk = r.profileKey ?? DIRECT_MODEL_PROFILE_LABEL;
        const p = byProfile.get(pk) ?? { calls: 0, costMicros: 0, points: 0, directPoints: 0, aggregatedPoints: 0 };
        p.calls += 1;
        p.costMicros += r.costCnyMicros;
        p.directPoints += r.chargedPoints;
        p.aggregatedPoints += r.computedPoints ?? 0;
        p.points += r.chargedPoints + (r.computedPoints ?? 0);
        byProfile.set(pk, p);

        const bucketKey = r.createdAt.toISOString().slice(0, input.window === '24h' ? 13 : 10);
        const b = byBucket.get(bucketKey) ?? { calls: 0, fallbacks: 0 };
        b.calls += 1;
        if (r.fallbackCount > 0) b.fallbacks += 1;
        byBucket.set(bucketKey, b);
      }

      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
      });

      return {
        kpis: {
          totalCalls,
          successRateBps: totalCalls > 0 ? Math.round((succeededCalls / totalCalls) * 10_000) : 10_000,
          p95LatencyMs,
          totalCostCnyMicros: totalCostMicros,
          totalChargedPoints,
          totalDirectChargedPoints,
          totalAggregatedComputedPoints,
          fallbackRateBps: totalCalls > 0 ? Math.round((fallbackCalls / totalCalls) * 10_000) : 0,
          activeAsyncJobsCount,
          asyncSuccessRate24h: async24h.successRate,
          asyncFinished24h: async24h.totalFinished,
        },
        capabilityCostBreakdown: [...byCapability.entries()]
          .map(([capabilityFamily, v]) => ({ capabilityFamily, ...v }))
          .sort((a, b) => b.costMicros - a.costMicros),
        modelDistribution: [...byModel.entries()]
          .map(([modelKey, v]) => ({
            modelKey,
            ...nameResolver.resolveRequiredModel(modelKey),
            ...v,
          }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 6),
        profileRanking: [...byProfile.entries()]
          .map(([profileKey, v]) => ({
            profileKey,
            ...nameResolver.resolveOverviewProfile(profileKey),
            ...v,
          }))
          .sort((a, b) => b.costMicros - a.costMicros)
          .slice(0, 8),
        trend: [...byBucket.entries()]
          .map(([bucket, v]) => ({ bucket, ...v }))
          .sort((a, b) => a.bucket.localeCompare(b.bucket)),
      };
    },

    async listInvocations(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly window?: '24h' | '7d' | '30d';
      readonly trafficSource?: 'all' | 'merchant' | 'platform';
      readonly profileKey?: string;
      readonly modelKey?: string;
      readonly status?: ModelInvocationStatus;
      readonly traceId?: string;
      readonly capabilityFamily?: string;
      readonly billingMode?: ModelBillingMode;
      readonly parentBizKey?: string;
      readonly parentHoldId?: string;
    }) {
      const hours = filter.window === '24h' ? 24 : filter.window === '7d' ? 168 : filter.window === '30d' ? 720 : null;
      const since = hours ? new Date(Date.now() - hours * 60 * 60 * 1000) : undefined;
      const pageRes = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.listPlatform(tx, { ...filter, since }),
      );
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: pageRes.items.map((r) => r.tenantId),
      });
      return {
        total: pageRes.total,
        items: pageRes.items.map((r) => ({
          ...r,
          ...nameResolver.resolveRequiredModel(r.modelKey),
          ...nameResolver.resolveProfile(r.profileKey),
          tenantName: nameResolver.resolveTenant(r.tenantId),
        })),
      };
    },

    async getInvocationDetail(id: ModelInvocationLogId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('调用记录不存在');
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: [row.tenantId],
      });
      return {
        ...row,
        ...nameResolver.resolveRequiredModel(row.modelKey),
        ...nameResolver.resolveProfile(row.profileKey),
        tenantName: nameResolver.resolveTenant(row.tenantId),
      };
    },

    /** 5. 全平台异步模型作业监控、成品预览与人工止损（977 FR-10） */
    async listAsyncJobs(filter: {
      readonly page: number;
      readonly pageSize: number;
      readonly status?: ModelAsyncJobStatus;
      readonly activeOnly?: boolean;
      readonly capabilityFamily?: ModelAsyncCapabilityFamily;
      readonly tenantId?: string;
      readonly jobId?: string;
    }) {
      const { items, total } = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.listPagePlatform(tx, filter),
      );
      const snapshots = items.map(toAsyncJobSnapshot);
      const nameResolver = await loadReadableNameResolver(deps.db, {
        needModels: true,
        needProfiles: true,
        tenantIds: snapshots.map((s) => s.tenantId),
      });
      return {
        items: snapshots.map((s) => ({
          ...s,
          ...nameResolver.resolveModel(s.modelKey),
          ...nameResolver.resolveProfile(s.profileKey),
          tenantName: nameResolver.resolveTenant(s.tenantId),
        })),
        total,
      };
    },

    async getAsyncJobDetail(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAsyncJobRepository.findByIdPlatform(tx, jobId),
      );
      if (!row) {
        throw AppError.of({ code: 'MODEL_ASYNC_JOB_NOT_FOUND', httpStatus: 404, message: '异步模型作业不存在' });
      }
      const snapshot = toAsyncJobSnapshot(row);
      const [previewFiles, nameResolver] = await Promise.all([
        Promise.all(
          snapshot.outputFiles.map(async (f) => {
            if (!deps.fileQueryPort) return { ...f, previewUrl: null as string | null };
            try {
              const signed = await deps.fileQueryPort.getSignedReadUrl(row.tenantId as TenantId, f.fileId as FileId, 300);
              return { ...f, previewUrl: signed.url };
            } catch {
              return { ...f, previewUrl: null as string | null };
            }
          }),
        ),
        loadReadableNameResolver(deps.db, {
          needModels: true,
          needProfiles: true,
          tenantIds: [snapshot.tenantId],
        }),
      ]);
      if (previewFiles.some((f) => f.previewUrl !== null)) {
        await writeAudit(ctx, 'model_gateway.async_job.preview', 'model_async_job', row.id, {
          targetTenantId: row.tenantId,
          fileCount: previewFiles.length,
        });
      }
      return {
        ...snapshot,
        ...nameResolver.resolveModel(snapshot.modelKey),
        ...nameResolver.resolveProfile(snapshot.profileKey),
        tenantName: nameResolver.resolveTenant(snapshot.tenantId),
        outputFiles: previewFiles,
      };
    },

    async retryAsyncJob(ctx: TenantContext, jobId: ModelAsyncJobId) {
      const handle = await deps.runtimeClient.asyncOps.retryJobPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
      });
      await writeAudit(ctx, 'model_gateway.async_job.retry', 'model_async_job', jobId, {
        newJobId: handle.jobId,
      });
      return handle;
    },

    async releaseAsyncJobHold(ctx: TenantContext, jobId: ModelAsyncJobId, reason?: string) {
      const updated = await deps.runtimeClient.asyncOps.releaseStuckHoldPlatform(jobId, {
        userId: ctx.userId,
        traceId: ctx.traceId,
        reason,
      });
      await writeAudit(ctx, 'model_gateway.async_job.release_hold', 'model_async_job', jobId, {
        targetTenantId: updated.tenantId,
        holdId: updated.holdId,
        reason: reason ?? '管理员人工释放预扣',
      });
      return updated;
    },
  };
}
