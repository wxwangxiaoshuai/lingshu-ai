import {
  AppError,
  IdFactory,
  MODEL_CAPABILITY_LABELS,
  PLATFORM_TENANT_ID,
  buildModelKey,
  sanitizeModelSlug,
  type AutoTierRules,
  type ModelAssetId,
  type ModelCapability,
  type ModelEntityStatus,
  type ModelInvocationLogId,
  type ModelInvocationStatus,
  type ModelProviderId,
  type ModelProviderPreset,
  type ModelResourcePool,
  type ModelWireProtocol,
  type PricingMeterEntity,
  type RoutingMode,
  type TenantContext,
} from '@lingshu/shared';
import {
  auditRepository,
  modelAssetRepository,
  modelInvocationLogRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelProviderRow,
} from '@lingshu/db';
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKey,
  type ModelCircuitBreaker,
  type ModelConfigCache,
  type ModelRuntimeClient,
} from '@lingshu/model-runtime';
import type { PricingService } from '../catalog-pricing/pricing.service.js';

export interface ModelGatewayServiceDeps {
  readonly db: LingShuDb;
  readonly credentialSecret: string;
  readonly pricingService: PricingService;
  readonly runtimeClient: ModelRuntimeClient;
  readonly configCache: ModelConfigCache;
  readonly circuitBreaker: ModelCircuitBreaker;
}

export type ModelGatewayService = ReturnType<typeof createModelGatewayService>;

function toSafeProviderDto(row: ModelProviderRow, modelCount: number) {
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
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 构造 985 计价状态摘要（原位配价展示用） */
function summarizeMeter(meter: PricingMeterEntity | null) {
  if (!meter) {
    return { meterStatus: 'UNPRICED' as const, inputUncachedPricePerMillionMicros: null, inputCachedPricePerMillionMicros: null, cacheWritePricePerMillionMicros: null, outputPricePerMillionMicros: null };
  }
  const cc = meter.costConfig.mode === 'LLM_TOKEN' ? meter.costConfig : null;
  return {
    meterStatus: meter.status,
    inputUncachedPricePerMillionMicros: cc?.inputUncachedPricePerMillionMicros ?? null,
    inputCachedPricePerMillionMicros: cc?.inputCachedPricePerMillionMicros ?? null,
    cacheWritePricePerMillionMicros: cc?.cacheWritePricePerMillionMicros ?? null,
    outputPricePerMillionMicros: cc?.outputPricePerMillionMicros ?? null,
  };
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

  async function loadAllLlmMetersMap(): Promise<Map<string, PricingMeterEntity>> {
    const res = await deps.pricingService.listMetersAdmin({ mode: 'LLM_TOKEN', page: 1, pageSize: 500 });
    return new Map(res.items.map((m) => [m.meterKey, m]));
  }

  return {
    /** 1. 渠道管理 */
    async listProviders() {
      const [providers, assets] = await withPlatformAdminTransaction(deps.db, (tx) =>
        Promise.all([modelProviderRepository.listPlatform(tx), modelAssetRepository.listPlatform(tx)]),
      );
      const countMap = new Map<string, number>();
      for (const a of assets) {
        countMap.set(a.providerId, (countMap.get(a.providerId) ?? 0) + 1);
      }
      return providers.map((p) => toSafeProviderDto(p, countMap.get(p.id) ?? 0));
    },

    async createProvider(
      ctx: TenantContext,
      input: {
        readonly providerCode: string;
        readonly displayName: string;
        readonly preset: ModelProviderPreset;
        readonly protocol: ModelWireProtocol;
        readonly baseUrl: string;
        readonly apiKey: string;
        readonly customHeaders?: Record<string, string>;
        readonly defaultTimeoutMs?: number;
      },
    ) {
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
          encryptedApiKey: encryptApiKey(input.apiKey, deps.credentialSecret),
          apiKeyMask: maskApiKey(input.apiKey),
          customHeadersJson: input.customHeaders ?? {},
          defaultTimeoutMs: input.defaultTimeoutMs ?? 60_000,
          createdBy: ctx.userId,
        });
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.provider.create', 'model_provider', created.id, {
        providerCode: created.providerCode,
        protocol: created.protocol,
      });
      return toSafeProviderDto(created, 0);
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
      if (input.status === 'DISABLED') {
        const assets = await withPlatformAdminTransaction(deps.db, (tx) =>
          modelAssetRepository.listPlatform(tx, { providerId: id }),
        );
        const refs = await findReferencingActiveProfiles(assets.map((a) => a.modelKey));
        if (refs.length > 0) {
          throw AppError.conflict(`该渠道下模型正被生效路由策略引用（${refs.join('、')}），请先从策略中移除后再停用`);
        }
      }

      const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.updatePlatform(tx, id, {
          displayName: input.displayName,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          ...(input.apiKey
            ? {
                encryptedApiKey: encryptApiKey(input.apiKey, deps.credentialSecret),
                apiKeyMask: maskApiKey(input.apiKey),
              }
            : {}),
          customHeadersJson: input.customHeaders,
          defaultTimeoutMs: input.defaultTimeoutMs,
          status: input.status,
          updatedBy: ctx.userId,
        }),
      );
      if (!updated) throw AppError.notFound('模型渠道不存在');

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.provider.update', 'model_provider', id, {
        status: updated.status,
        protocol: updated.protocol,
      });
      const currentAssets = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.listPlatform(tx, { providerId: id }),
      );
      return toSafeProviderDto(updated, currentAssets.length);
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
        readonly capabilities: readonly ModelCapability[];
        readonly contextWindowTokens?: number;
        readonly maxOutputTokens?: number;
      }>,
    ) {
      const provider = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, providerId),
      );
      if (!provider) throw AppError.notFound('模型渠道不存在');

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
          const modelKey = buildModelKey(provider.providerCode, slug);
          const dupKey = await modelAssetRepository.findByModelKeyPlatform(tx, modelKey);
          if (dupKey) {
            skippedCount += 1;
            continue;
          }
          await modelAssetRepository.createPlatform(tx, {
            id: IdFactory.modelAsset(),
            providerId,
            modelKey,
            providerModelId: item.providerModelId,
            modelSlug: slug,
            displayName: item.displayName?.trim() || item.providerModelId,
            capabilities: item.capabilities.length > 0 ? item.capabilities : ['chat'],
            contextWindowTokens: item.contextWindowTokens ?? 128_000,
            maxOutputTokens: item.maxOutputTokens ?? 8_192,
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

    /** 2. 模型资产管理（联查 985 计价状态） */
    async listModels(filter?: { readonly providerId?: ModelProviderId; readonly status?: ModelEntityStatus }) {
      const [assets, providers, metersMap] = await Promise.all([
        withPlatformAdminTransaction(deps.db, (tx) => modelAssetRepository.listPlatform(tx, filter)),
        withPlatformAdminTransaction(deps.db, (tx) => modelProviderRepository.listPlatform(tx)),
        loadAllLlmMetersMap(),
      ]);
      const providerMap = new Map(providers.map((p) => [p.id, p]));
      return assets.map((a) => {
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
          capabilities: a.capabilities,
          contextWindowTokens: a.contextWindowTokens,
          maxOutputTokens: a.maxOutputTokens,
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
        readonly capabilities: readonly ModelCapability[];
        readonly contextWindowTokens?: number;
        readonly maxOutputTokens?: number;
      },
    ) {
      const provider = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelProviderRepository.findByIdPlatform(tx, input.providerId),
      );
      if (!provider) throw AppError.notFound('所属模型渠道不存在');

      const slug = sanitizeModelSlug(input.modelSlug || input.providerModelId);
      if (!slug) throw AppError.validation({ modelSlug: ['模型标识片段无效'] });

      let modelKey: string;
      try {
        modelKey = buildModelKey(provider.providerCode, slug);
      } catch (err) {
        throw AppError.validation({ modelSlug: [err instanceof Error ? err.message : 'modelKey 格式不合法'] });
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
          capabilities: input.capabilities,
          contextWindowTokens: input.contextWindowTokens ?? 128_000,
          maxOutputTokens: input.maxOutputTokens ?? 8_192,
          createdBy: ctx.userId,
        });
      });

      await deps.configCache.invalidateAllInstances();
      await writeAudit(ctx, 'model_gateway.model.create', 'model_asset', created.id, { modelKey });
      return created;
    },

    async updateModel(
      ctx: TenantContext,
      id: ModelAssetId,
      input: {
        readonly displayName?: string;
        readonly capabilities?: readonly ModelCapability[];
        readonly contextWindowTokens?: number;
        readonly maxOutputTokens?: number;
        readonly status?: ModelEntityStatus;
      },
    ) {
      const existing = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.findByIdPlatform(tx, id),
      );
      if (!existing) throw AppError.notFound('模型资产不存在');

      if (input.status === 'DISABLED') {
        const refs = await findReferencingActiveProfiles([existing.modelKey]);
        if (refs.length > 0) {
          throw AppError.conflict(`模型 ${existing.modelKey} 正被生效路由策略引用（${refs.join('、')}），禁止停用`);
        }
      }

      const updated = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelAssetRepository.updatePlatform(tx, id, {
          ...input,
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
        readonly status?: ModelEntityStatus;
      },
    ) {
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
        loadAllLlmMetersMap(),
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
      const rows = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.listMetricsWindowPlatform(tx, {
          since,
          trafficSource: input.trafficSource,
        }),
      );

      const totalCalls = rows.length;
      const succeededCalls = rows.filter((r) => r.status === 'SUCCEEDED').length;
      const fallbackCalls = rows.filter((r) => r.fallbackCount > 0).length;
      const totalCostMicros = rows.reduce((sum, r) => sum + r.costCnyMicros, 0);
      const totalChargedPoints = rows.reduce((sum, r) => sum + r.chargedPoints, 0);

      const latencies = rows.map((r) => r.totalLatencyMs).sort((a, b) => a - b);
      const p95LatencyMs = latencies.length > 0 ? latencies[Math.floor(latencies.length * 0.95)] ?? 0 : 0;

      const byModel = new Map<string, { calls: number; costMicros: number; tokens: number }>();
      const byProfile = new Map<string, { calls: number; costMicros: number; points: number }>();
      const byBucket = new Map<string, { calls: number; fallbacks: number }>();

      for (const r of rows) {
        const m = byModel.get(r.modelKey) ?? { calls: 0, costMicros: 0, tokens: 0 };
        m.calls += 1;
        m.costMicros += r.costCnyMicros;
        m.tokens += r.inputUncachedTokens + r.inputCachedTokens + r.outputTokens;
        byModel.set(r.modelKey, m);

        const pk = r.profileKey ?? '直连指定模型';
        const p = byProfile.get(pk) ?? { calls: 0, costMicros: 0, points: 0 };
        p.calls += 1;
        p.costMicros += r.costCnyMicros;
        p.points += r.chargedPoints;
        byProfile.set(pk, p);

        const bucketKey = r.createdAt.toISOString().slice(0, input.window === '24h' ? 13 : 10);
        const b = byBucket.get(bucketKey) ?? { calls: 0, fallbacks: 0 };
        b.calls += 1;
        if (r.fallbackCount > 0) b.fallbacks += 1;
        byBucket.set(bucketKey, b);
      }

      return {
        kpis: {
          totalCalls,
          successRateBps: totalCalls > 0 ? Math.round((succeededCalls / totalCalls) * 10_000) : 10_000,
          p95LatencyMs,
          totalCostCnyMicros: totalCostMicros,
          totalChargedPoints,
          fallbackRateBps: totalCalls > 0 ? Math.round((fallbackCalls / totalCalls) * 10_000) : 0,
        },
        modelDistribution: [...byModel.entries()]
          .map(([modelKey, v]) => ({ modelKey, ...v }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 6),
        profileRanking: [...byProfile.entries()]
          .map(([profileKey, v]) => ({ profileKey, ...v }))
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
    }) {
      const hours = filter.window === '24h' ? 24 : filter.window === '7d' ? 168 : filter.window === '30d' ? 720 : null;
      const since = hours ? new Date(Date.now() - hours * 60 * 60 * 1000) : undefined;
      return withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.listPlatform(tx, { ...filter, since }),
      );
    },

    async getInvocationDetail(id: ModelInvocationLogId) {
      const row = await withPlatformAdminTransaction(deps.db, (tx) =>
        modelInvocationLogRepository.findByIdPlatform(tx, id),
      );
      if (!row) throw AppError.notFound('调用记录不存在');
      return row;
    },
  };
}
