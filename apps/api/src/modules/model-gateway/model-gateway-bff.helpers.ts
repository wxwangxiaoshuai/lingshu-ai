import {
  PLATFORM_TENANT_ID,
  type ModelProviderId,
  type ModelType,
  type ModelWireProtocol,
  type PricingMeterEntity,
  type TenantId,
} from '@lingshu/shared';
import {
  modelAssetRepository,
  modelProviderRepository,
  modelRoutingProfileRepository,
  tenantRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
  type ModelAssetRow,
  type ModelProviderRow,
} from '@lingshu/db';
import {
  UNIFIED_VENDOR_CATALOG,
  decryptApiKey,
  type DecryptedProviderAccount,
  type DecryptedProviderDomainOverride,
  type ModelCircuitBreaker,
} from '@lingshu/model-runtime';

/** 运行大盘直连模型聚合时使用的合成键（非真实策略，不可标为已归档） */
export const DIRECT_MODEL_PROFILE_LABEL = '直连指定模型';

export interface GatewayReadinessDto {
  readonly totalPendingCount: number;
  readonly unboundSystemProfilesCount: number;
  readonly unboundSystemProfileKeys: readonly string[];
  readonly unpricedModelsCount: number;
  readonly unhealthyProvidersCount: number;
  readonly openCircuitProfilesCount: number;
  readonly openCircuitProfileKeys: readonly string[];
}

export interface SafeProviderDomainOverrideDto {
  readonly protocol?: ModelWireProtocol;
  readonly baseUrl?: string;
  readonly apiKeyMask?: string;
  readonly hasIndependentCredential: boolean;
  readonly customHeaders?: Record<string, string>;
}

/** 将数据库统一厂商行解密为内存 DecryptedProviderAccount（仅在控制面探活/发现调用栈使用，严禁返回前端或打印日志） */
export function decryptProviderRowToAccount(
  row: ModelProviderRow,
  credentialSecret: string,
): DecryptedProviderAccount {
  const apiKey = row.encryptedApiKey ? decryptApiKey(row.encryptedApiKey, credentialSecret) : '';
  const capabilityOverrides: Partial<Record<ModelType, DecryptedProviderDomainOverride>> = {};
  const rawOverrides = row.capabilityOverridesJson ?? {};
  for (const [domainKey, ov] of Object.entries(rawOverrides)) {
    if (!ov) continue;
    const domainApiKey = ov.encryptedApiKey ? decryptApiKey(ov.encryptedApiKey, credentialSecret) : undefined;
    capabilityOverrides[domainKey as ModelType] = {
      ...(ov.protocol ? { protocol: ov.protocol } : {}),
      ...(ov.baseUrl ? { baseUrl: ov.baseUrl } : {}),
      ...(domainApiKey !== undefined ? { apiKey: domainApiKey } : {}),
      ...(ov.customHeaders ? { customHeaders: ov.customHeaders } : {}),
    };
  }
  return {
    id: row.id as ModelProviderId,
    providerCode: row.providerCode,
    displayName: row.displayName,
    preset: row.preset,
    customProtocol: row.customProtocol ?? null,
    customBaseUrl: row.customBaseUrl ?? null,
    apiKey,
    customHeaders: row.customHeadersJson ?? {},
    capabilityOverrides,
    defaultTimeoutMs: row.defaultTimeoutMs,
  };
}

/** 解析单个模型资产在所属统一厂商下的生效通信协议 */
export function resolveAssetEffectiveProtocol(
  provider: ModelProviderRow | undefined,
  asset: Pick<ModelAssetRow, 'modelType' | 'protocolOverride'>,
): ModelWireProtocol {
  if (asset.protocolOverride) return asset.protocolOverride;
  if (!provider) return 'openai_chat';
  if (provider.preset === 'custom') return provider.customProtocol ?? 'openai_chat';
  const ov = provider.capabilityOverridesJson?.[asset.modelType]?.protocol;
  if (ov) return ov;
  return UNIFIED_VENDOR_CATALOG[provider.preset].domains[asset.modelType]?.defaultProtocol ?? 'openai_chat';
}

/** 构造脱敏安全的 AdminModelProviderDto（严禁暴露任何明文 API Key / SK） */
export function toSafeProviderDto(
  row: ModelProviderRow,
  providerAssets: readonly ModelAssetRow[],
  metersMap: ReadonlyMap<string, PricingMeterEntity>,
) {
  const capabilityOverrides: Partial<Record<ModelType, SafeProviderDomainOverrideDto>> = {};
  for (const [domainKey, ov] of Object.entries(row.capabilityOverridesJson ?? {})) {
    if (!ov) continue;
    const hasEntry =
      Boolean(ov.protocol) ||
      Boolean(ov.baseUrl) ||
      Boolean(ov.encryptedApiKey) ||
      Boolean(ov.customHeaders && Object.keys(ov.customHeaders).length > 0);
    if (!hasEntry) continue;
    capabilityOverrides[domainKey as ModelType] = {
      ...(ov.protocol ? { protocol: ov.protocol } : {}),
      ...(ov.baseUrl ? { baseUrl: ov.baseUrl } : {}),
      ...(ov.apiKeyMask ? { apiKeyMask: ov.apiKeyMask } : {}),
      hasIndependentCredential: Boolean(ov.encryptedApiKey),
      ...(ov.customHeaders ? { customHeaders: ov.customHeaders } : {}),
    };
  }

  const modelCountByType: Partial<Record<ModelType, number>> = {};
  let unpricedModelCount = 0;
  for (const a of providerAssets) {
    modelCountByType[a.modelType] = (modelCountByType[a.modelType] ?? 0) + 1;
    if (a.status === 'ACTIVE' && a.modelType !== 'realtime_voice') {
      const meter = metersMap.get(a.modelKey);
      if (!meter || meter.status !== 'ACTIVE') unpricedModelCount += 1;
    }
  }

  return {
    id: row.id,
    providerCode: row.providerCode,
    displayName: row.displayName,
    preset: row.preset,
    customProtocol: row.customProtocol ?? null,
    customBaseUrl: row.customBaseUrl ?? null,
    capabilityOverrides,
    hasCapabilityOverrides: Object.keys(capabilityOverrides).length > 0,
    apiKeyMask: row.apiKeyMask,
    customHeaders: row.customHeadersJson ?? {},
    defaultTimeoutMs: row.defaultTimeoutMs,
    status: row.status,
    lastProbeAt: row.lastProbeAt?.toISOString() ?? null,
    lastProbeStatus: row.lastProbeStatus ?? null,
    lastProbeLatencyMs: row.lastProbeLatencyMs ?? null,
    modelCount: providerAssets.length,
    modelCountByType,
    unpricedModelCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 网关就绪度批量聚合（单事务 + 并行熔断读取，严禁 N+1） */
export async function computeGatewayReadiness(
  deps: { readonly db: LingShuDb; readonly circuitBreaker: ModelCircuitBreaker },
  metersMap: ReadonlyMap<string, PricingMeterEntity>,
): Promise<GatewayReadinessDto> {
  const [providers, assets, profiles] = await withPlatformAdminTransaction(deps.db, (tx) =>
    Promise.all([
      modelProviderRepository.listPlatform(tx),
      modelAssetRepository.listPlatform(tx),
      modelRoutingProfileRepository.listPlatform(tx),
    ]),
  );

  const unboundSystemProfileKeys = profiles
    .filter(
      (p) =>
        p.profileType === 'system' &&
        p.status === 'ACTIVE' &&
        p.fixedChainJson.length === 0 &&
        p.fastChainJson.length === 0 &&
        p.proChainJson.length === 0,
    )
    .map((p) => p.profileKey);

  const unpricedModelsCount = assets.filter((a) => {
    if (a.status !== 'ACTIVE' || a.modelType === 'realtime_voice') return false;
    const meter = metersMap.get(a.modelKey);
    return !meter || meter.status !== 'ACTIVE';
  }).length;

  const unhealthyProvidersCount = providers.filter(
    (p) => p.status === 'ACTIVE' && (p.lastProbeStatus === 'FAILED' || p.lastProbeStatus === null),
  ).length;

  const activeProfiles = profiles.filter((p) => p.status === 'ACTIVE');
  const cooldownByKey = new Map<string, number>();
  for (const p of activeProfiles) {
    for (const k of [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson]) {
      cooldownByKey.set(k, Math.min(cooldownByKey.get(k) ?? p.circuitCooldownSeconds, p.circuitCooldownSeconds));
    }
  }
  const openKeySet = new Set<string>();
  await Promise.all(
    [...cooldownByKey.entries()].map(async ([k, cooldown]) => {
      const snap = await deps.circuitBreaker.getState(k, cooldown);
      if (snap.state === 'open') openKeySet.add(k);
    }),
  );

  const openCircuitProfileKeys = activeProfiles
    .filter((p) => [...p.fixedChainJson, ...p.fastChainJson, ...p.proChainJson].some((k) => openKeySet.has(k)))
    .map((p) => p.profileKey);

  const totalPendingCount =
    unboundSystemProfileKeys.length +
    unpricedModelsCount +
    unhealthyProvidersCount +
    openCircuitProfileKeys.length;

  return {
    totalPendingCount,
    unboundSystemProfilesCount: unboundSystemProfileKeys.length,
    unboundSystemProfileKeys,
    unpricedModelsCount,
    unhealthyProvidersCount,
    openCircuitProfilesCount: openCircuitProfileKeys.length,
    openCircuitProfileKeys,
  };
}

export interface ReadableNameResolver {
  resolveModel(modelKey: string | null | undefined): {
    readonly modelDisplayName: string | null;
    readonly modelArchived: boolean;
  };
  resolveRequiredModel(modelKey: string): {
    readonly modelDisplayName: string;
    readonly modelArchived: boolean;
  };
  resolveProfile(profileKey: string | null | undefined): {
    readonly profileDisplayName: string | null;
    readonly profileArchived: boolean;
  };
  resolveOverviewProfile(profileKey: string): {
    readonly profileDisplayName: string;
    readonly profileArchived: boolean;
  };
  resolveTenant(tenantId: string): string;
}

/** 批量加载模型、策略、租户可读名称映射（单事务批量查表，严禁 N+1） */
export async function loadReadableNameResolver(
  db: LingShuDb,
  input: {
    readonly needModels?: boolean;
    readonly needProfiles?: boolean;
    readonly tenantIds?: readonly string[];
  },
): Promise<ReadableNameResolver> {
  const uniqueTenantIds = [...new Set(input.tenantIds ?? [])].filter(
    (id) => id && id !== PLATFORM_TENANT_ID,
  ) as TenantId[];

  const [assets, profiles, tenantMap] = await withPlatformAdminTransaction(db, (tx) =>
    Promise.all([
      input.needModels ? modelAssetRepository.listPlatform(tx) : Promise.resolve([]),
      input.needProfiles ? modelRoutingProfileRepository.listPlatform(tx) : Promise.resolve([]),
      uniqueTenantIds.length > 0
        ? tenantRepository.findNamesByIdsPlatform(tx, uniqueTenantIds)
        : Promise.resolve(new Map<string, string>()),
    ]),
  );

  const modelNameMap = new Map<string, string>(assets.map((a) => [a.modelKey, a.displayName]));
  const profileNameMap = new Map<string, string>(profiles.map((p) => [p.profileKey, p.displayName]));

  return {
    resolveModel(modelKey) {
      if (!modelKey) return { modelDisplayName: null, modelArchived: false };
      const name = modelNameMap.get(modelKey);
      return name ? { modelDisplayName: name, modelArchived: false } : { modelDisplayName: modelKey, modelArchived: true };
    },
    resolveRequiredModel(modelKey) {
      const name = modelNameMap.get(modelKey);
      return name ? { modelDisplayName: name, modelArchived: false } : { modelDisplayName: modelKey, modelArchived: true };
    },
    resolveProfile(profileKey) {
      if (!profileKey) return { profileDisplayName: null, profileArchived: false };
      if (profileKey === DIRECT_MODEL_PROFILE_LABEL) {
        return { profileDisplayName: DIRECT_MODEL_PROFILE_LABEL, profileArchived: false };
      }
      const name = profileNameMap.get(profileKey);
      return name
        ? { profileDisplayName: name, profileArchived: false }
        : { profileDisplayName: profileKey, profileArchived: true };
    },
    resolveOverviewProfile(profileKey) {
      if (profileKey === DIRECT_MODEL_PROFILE_LABEL) {
        return { profileDisplayName: DIRECT_MODEL_PROFILE_LABEL, profileArchived: false };
      }
      const name = profileNameMap.get(profileKey);
      return name
        ? { profileDisplayName: name, profileArchived: false }
        : { profileDisplayName: profileKey, profileArchived: true };
    },
    resolveTenant(tenantId) {
      if (tenantId === PLATFORM_TENANT_ID) return '平台内部';
      return tenantMap.get(tenantId) ?? tenantId;
    },
  };
}
