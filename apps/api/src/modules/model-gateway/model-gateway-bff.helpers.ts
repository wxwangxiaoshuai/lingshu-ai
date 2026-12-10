import {
  AppError,
  MODEL_PROTOCOL_MANIFEST,
  PLATFORM_TENANT_ID,
  type ModelProviderId,
  type ModelProviderPreset,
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
} from '@lingshu/db';
import {
  decryptApiKey,
  parseAcs3Credential,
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

/** 凭证来源统一解析（草稿探活与创建渠道共用，明文密钥仅在内存调用栈使用，严禁落库或输出日志） */
export async function resolveProviderCredential(
  deps: { readonly db: LingShuDb; readonly credentialSecret: string },
  input: {
    readonly preset: ModelProviderPreset;
    readonly protocol: ModelWireProtocol;
    readonly apiKey?: string;
    readonly reuseCredentialFromProviderId?: ModelProviderId;
  },
): Promise<{
  readonly plainApiKey: string;
  readonly reusedFromId: ModelProviderId | null;
}> {
  const targetSpec = MODEL_PROTOCOL_MANIFEST[input.protocol];
  const targetCredMode = targetSpec.credentialMode ?? 'api_key';

  if (input.reuseCredentialFromProviderId) {
    if (input.preset === 'custom') {
      throw AppError.validation({
        reuseCredentialFromProviderId: ['自定义接入渠道不支持复用已有厂商密钥，请直接填写访问凭证'],
      });
    }
    const source = await withPlatformAdminTransaction(deps.db, (tx) =>
      modelProviderRepository.findByIdPlatform(tx, input.reuseCredentialFromProviderId!),
    );
    if (!source || source.status !== 'ACTIVE') {
      throw AppError.notFound('所选复用密钥的来源渠道不存在或已停用');
    }
    const sourceCredMode = MODEL_PROTOCOL_MANIFEST[source.protocol].credentialMode ?? 'api_key';
    if (source.preset !== input.preset || sourceCredMode !== targetCredMode) {
      throw AppError.validation({
        reuseCredentialFromProviderId: ['仅允许在相同厂商且认证方式一致的渠道间复用密钥'],
      });
    }
    const plainApiKey = decryptApiKey(source.encryptedApiKey, deps.credentialSecret);
    if (input.protocol === 'moderation_aliyun') {
      parseAcs3Credential(plainApiKey);
    }
    return { plainApiKey, reusedFromId: source.id as ModelProviderId };
  }

  const plainApiKey = (input.apiKey ?? '').trim();
  if (!targetSpec.allowEmptyApiKey && plainApiKey.length < 4) {
    throw AppError.validation({ apiKey: ['API Key 不能为空且不少于 4 位'] });
  }
  if (input.protocol === 'moderation_aliyun') {
    parseAcs3Credential(plainApiKey);
  }
  return { plainApiKey, reusedFromId: null };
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

  // 排除 realtime_voice 预留资产，避免无法运行的预留位导致就绪度条永远无法归零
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
