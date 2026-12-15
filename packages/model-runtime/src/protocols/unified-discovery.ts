import {
  BUILT_IN_GUARDRAIL_SERVICES,
  MODEL_PROTOCOL_MANIFEST,
  normalizeLlmCapabilitiesWithThinking,
  parseModelConfigByType,
  resolveBuiltInModerationConfig,
  sanitizeModelSlug,
  type CapabilitySource,
  type ModelCapability,
  type ModelDriftCheckStatus,
  type ModelType,
  type ThinkingMode,
} from '@lingshu/shared';
import type {
  DecryptedProviderAccount,
  DecryptedProviderConfig,
  DiscoveredUnifiedDomainStatus,
  DiscoveredUnifiedModel,
  DiscoveredUnifiedResult,
} from '../types.js';
import { buildProbeEndpoint, DISCOVERY_TIMEOUT_MS, probeProviderConnection } from './discovery.js';
import { classifyModelTypeById, inferModelCapabilities, inferThinkingMode } from './heuristics.js';
import { lookupOpenCatalog, type OpenCatalogResult } from './open-catalog.js';
import { UNIFIED_VENDOR_CATALOG, resolveEffectiveProviderEndpoint } from './presets.js';

interface RawVendorItem {
  readonly id: string;
  readonly raw: Record<string, unknown>;
}

interface NativeMetadata {
  readonly capabilities: ModelCapability[];
  readonly thinkingMode?: ThinkingMode;
  readonly typeHint?: ModelType;
  readonly contextWindowTokens?: number;
}

type FetchRawItemsResult =
  | { readonly status: 'OK'; readonly items: RawVendorItem[] }
  | {
      readonly status: 'SKIPPED_UNSUPPORTED' | 'FAILED_TIMEOUT' | 'FAILED_ERROR';
      readonly message: string;
    };

/** L1 原生解析器：DashScope inference_metadata / Gemini supportedGenerationMethods / OpenRouter architecture / 标准 capabilities */
export function parseNativeMetadata(raw: Record<string, unknown>): NativeMetadata {
  const caps = new Set<ModelCapability>();
  let typeHint: ModelType | undefined;

  const arch = raw['architecture'] as { input_modalities?: unknown } | undefined;
  const dash = raw['inference_metadata'] as { request_modality?: unknown } | undefined;
  const modalities = [
    ...(Array.isArray(arch?.input_modalities) ? arch.input_modalities : []),
    ...(Array.isArray(dash?.request_modality) ? dash.request_modality : []),
  ].map((m) => String(m).toLowerCase());
  if (modalities.includes('image')) caps.add('vision');
  if (modalities.includes('audio')) caps.add('audio_in');
  if (modalities.includes('video')) caps.add('video_in');
  if (modalities.includes('file') || modalities.includes('pdf')) caps.add('file_in');

  const methods = raw['supportedGenerationMethods'];
  if (Array.isArray(methods) && methods.includes('embedContent') && !methods.includes('generateContent')) {
    typeHint = 'embedding';
  }

  const declared = raw['capabilities'];
  const declaredKeys = Array.isArray(declared)
    ? declared.map(String)
    : declared && typeof declared === 'object'
      ? Object.entries(declared as Record<string, unknown>).filter(([, v]) => v === true).map(([k]) => k)
      : [];
  for (const k of declaredKeys) {
    const key = k.toLowerCase();
    if (key === 'vision') caps.add('vision');
    else if (key === 'tool_use' || key === 'function_calling' || key === 'tools') caps.add('tool_use');
    else if (key === 'reasoning' || key === 'thinking') caps.add('reasoning');
    else if (key === 'structured' || key === 'json_mode') caps.add('structured');
    else if (key === 'audio' || key === 'audio_in') caps.add('audio_in');
    else if (key === 'video' || key === 'video_in') caps.add('video_in');
  }

  const rawCtx =
    raw['context_length'] ?? raw['input_token_limit'] ?? raw['max_context_length'] ?? raw['inputTokenLimit'];
  const contextWindowTokens =
    typeof rawCtx === 'number' && Number.isFinite(rawCtx) && rawCtx >= 1024 ? Math.round(rawCtx) : undefined;

  return {
    capabilities: [...caps],
    ...(caps.has('reasoning') ? { thinkingMode: 'toggleable' as const } : {}),
    ...(typeHint ? { typeHint } : {}),
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
  };
}

async function fetchRawItems(
  provider: DecryptedProviderConfig,
  timeoutMs: number = DISCOVERY_TIMEOUT_MS,
): Promise<FetchRawItemsResult> {
  const { url, headers } = buildProbeEndpoint(provider);
  const modelsUrl = url.endsWith('/models') ? url : `${provider.baseUrl.replace(/\/+$/, '')}/models`;
  try {
    const res = await fetch(modelsUrl, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return { status: 'SKIPPED_UNSUPPORTED', message: `上游返回 HTTP ${res.status}，不支持 /models 清单` };
    }
    if (!res.ok) {
      return { status: 'FAILED_ERROR', message: `上游 /models 返回 HTTP ${res.status}` };
    }
    const body = (await res.json()) as Record<string, unknown>;
    const list = Array.isArray(body['data']) ? body['data'] : Array.isArray(body['models']) ? body['models'] : [];
    const items: RawVendorItem[] = [];
    for (const item of list as unknown[]) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawId = typeof rec['id'] === 'string' ? rec['id'] : typeof rec['name'] === 'string' ? rec['name'] : '';
      const id = rawId.replace(/^models\//, '').trim();
      if (id) items.push({ id, raw: rec });
    }
    return { status: 'OK', items };
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      return { status: 'FAILED_TIMEOUT', message: `探测超时（>${timeoutMs}ms）` };
    }
    return { status: 'FAILED_ERROR', message: err instanceof Error ? err.message : '拉取 /models 异常' };
  }
}

/** 合并 L1/L2/L4 为单个模型：vendor_native > open_catalog > heuristic */
export function mergeModelMetadata(input: {
  readonly providerModelId: string;
  readonly modelType: ModelType;
  readonly protocol: DiscoveredUnifiedModel['effectiveProtocol'];
  readonly native?: NativeMetadata;
  readonly catalog?: ReturnType<typeof lookupOpenCatalog>;
}): Pick<DiscoveredUnifiedModel, 'capabilities' | 'thinkingMode' | 'capabilitySource'> {
  const caps = new Set<ModelCapability>(inferModelCapabilities(input.providerModelId, input.protocol, input.modelType));
  let thinkingMode: ThinkingMode = input.modelType === 'llm' ? inferThinkingMode(input.providerModelId) : 'none';
  let source: CapabilitySource = 'heuristic';
  if (input.modelType === 'llm' && input.catalog) {
    for (const c of input.catalog.capabilities) caps.add(c);
    thinkingMode = input.catalog.thinkingMode;
    source = 'open_catalog';
  }
  if (input.modelType === 'llm' && input.native && input.native.capabilities.length > 0) {
    for (const c of input.native.capabilities) caps.add(c);
    if (input.native.thinkingMode) thinkingMode = input.native.thinkingMode;
    source = 'vendor_native';
  }
  if (input.modelType !== 'llm') {
    return { capabilities: [...caps], thinkingMode: 'none', capabilitySource: source };
  }
  return {
    capabilities: normalizeLlmCapabilitiesWithThinking([...caps], thinkingMode),
    thinkingMode,
    capabilitySource: source,
  };
}

/**
 * 统一厂商四层发现：同 baseUrl+凭证只拉取一次 /models，跨能力域按命名分类，
 * L1 原生字段 > L2 开放字典 > L4 启发式；L3 微探针不在此自动触发。
 */
export async function discoverUnifiedProviderModels(
  account: DecryptedProviderAccount,
  options: {
    readonly domain?: ModelType | 'all';
    readonly catalog: OpenCatalogResult;
    readonly timeoutMs?: number;
  },
): Promise<DiscoveredUnifiedResult> {
  const wanted = options.domain && options.domain !== 'all' ? options.domain : null;
  const domainStatuses: DiscoveredUnifiedDomainStatus[] = [];
  const models = new Map<string, DiscoveredUnifiedModel>();
  const fetched = new Map<string, Promise<FetchRawItemsResult>>();
  const timeoutMs = options.timeoutMs ?? DISCOVERY_TIMEOUT_MS;

  const customSpec = account.preset === 'custom' && account.customProtocol
    ? MODEL_PROTOCOL_MANIFEST[account.customProtocol]
    : undefined;
  const overrideDomains = account.preset !== 'custom' && account.capabilityOverrides
    ? (Object.entries(account.capabilityOverrides)
        .filter(([, cfg]) => Boolean(cfg?.protocol))
        .map(([d]) => d) as ModelType[])
    : [];
  const vendorDomains: ModelType[] = account.preset === 'custom'
    ? customSpec && customSpec.supportsDiscovery
      ? [...customSpec.allowedModelTypes]
      : []
    : Array.from(
        new Set<ModelType>([
          ...(Object.keys(UNIFIED_VENDOR_CATALOG[account.preset].domains) as ModelType[]),
          ...overrideDomains,
        ]),
      );
  const domains = vendorDomains.filter((d) => !wanted || d === wanted);

  for (const domain of domains) {
    const overrideProto = account.capabilityOverrides?.[domain]?.protocol;
    const domainSupportsDiscovery = account.preset === 'custom'
      ? Boolean(customSpec?.supportsDiscovery)
      : overrideProto
        ? Boolean(MODEL_PROTOCOL_MANIFEST[overrideProto].supportsDiscovery)
        : Boolean(UNIFIED_VENDOR_CATALOG[account.preset].domains[domain]?.supportsDiscovery);
    if (!domainSupportsDiscovery) continue;
    let provider: DecryptedProviderConfig;
    let credMissing = false;
    try {
      provider = resolveEffectiveProviderEndpoint(account, domain);
    } catch (err) {
      credMissing = true;
      if (domain === 'moderation') {
        for (const s of BUILT_IN_GUARDRAIL_SERVICES) {
          models.set(`moderation:${s.serviceCode}`, builtInModeration(s.serviceCode, s.displayName, true));
        }
      }
      domainStatuses.push({
        domain,
        ok: false,
        checkStatus: 'FAILED_ERROR' as ModelDriftCheckStatus,
        modelCount: 0,
        message: err instanceof Error ? err.message : '能力域凭证缺失',
      });
      continue;
    }

    if (provider.protocol === 'moderation_aliyun') {
      for (const s of BUILT_IN_GUARDRAIL_SERVICES) {
        models.set(`moderation:${s.serviceCode}`, builtInModeration(s.serviceCode, s.displayName, credMissing));
      }
      domainStatuses.push({
        domain,
        ok: true,
        checkStatus: 'OK',
        modelCount: BUILT_IN_GUARDRAIL_SERVICES.length,
      });
      continue;
    }
    if (!MODEL_PROTOCOL_MANIFEST[provider.protocol].supportsDiscovery) continue;

    const fetchKey = `${provider.baseUrl}|${provider.protocol === 'google_gemini' ? 'g' : 'o'}|${provider.apiKey}`;
    if (!fetched.has(fetchKey)) {
      fetched.set(fetchKey, fetchRawItems(provider, timeoutMs));
    }
    const fetchResult = await fetched.get(fetchKey)!;
    if (fetchResult.status !== 'OK') {
      domainStatuses.push({
        domain,
        ok: false,
        checkStatus: fetchResult.status,
        modelCount: 0,
        message: fetchResult.message,
      });
      continue;
    }
    const items = fetchResult.items;

    const protocolServiceType = MODEL_PROTOCOL_MANIFEST[provider.protocol].serviceType;
    let count = 0;
    for (const item of items) {
      const native = parseNativeMetadata(item.raw);
      // BR-03：jev 专用协议强制按协议归属锁定主类型为 'jev'，不走 classifyModelTypeById 启发式
      const modelType =
        protocolServiceType === 'jev'
          ? 'jev'
          : (native.typeHint ?? classifyModelTypeById(item.id));
      // 仅归入当前能力域，避免同一 /models 清单在多个域重复出现
      if (modelType !== domain) continue;
      const protocol = provider.protocol;
      const catalogEntry = lookupOpenCatalog(options.catalog.snapshot, item.id);
      const merged = mergeModelMetadata({
        providerModelId: item.id,
        modelType,
        protocol,
        native,
        catalog: catalogEntry,
      });
      const contextWindowTokens = native.contextWindowTokens ?? catalogEntry?.contextWindowTokens;
      models.set(`${modelType}:${item.id}`, {
        providerModelId: item.id,
        suggestedSlug: sanitizeModelSlug(item.id) || `model-${models.size + 1}`,
        suggestedDisplayName: item.id,
        modelType,
        effectiveProtocol: protocol,
        ...merged,
        ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
        defaultConfigJson: parseModelConfigByType(modelType, {}),
        isCredentialMissing: false,
      });
      count += 1;
    }
    domainStatuses.push({ domain, ok: true, checkStatus: 'OK', modelCount: count });
  }

  return {
    catalogStatus: {
      state: options.catalog.state,
      ...(options.catalog.syncedAt ? { syncedAt: options.catalog.syncedAt } : {}),
      ...(options.catalog.message ? { message: options.catalog.message } : {}),
    },
    domains: domainStatuses,
    models: [...models.values()],
  };
}

function builtInModeration(serviceCode: string, displayName: string, isCredentialMissing: boolean): DiscoveredUnifiedModel {
  return {
    providerModelId: serviceCode,
    suggestedSlug: serviceCode,
    suggestedDisplayName: displayName,
    modelType: 'moderation',
    effectiveProtocol: 'moderation_aliyun',
    capabilities: ['moderation'],
    thinkingMode: 'none',
    capabilitySource: 'vendor_native',
    defaultConfigJson: resolveBuiltInModerationConfig('moderation_aliyun', serviceCode)!,
    isCredentialMissing,
  };
}

/** 统一厂商连通探活：默认探测主能力域（llm 或首个已声明域），可通过 probeDomain 精确探测指定覆写域 */
export async function probeUnifiedProviderConnection(
  account: DecryptedProviderAccount,
  probeDomain?: ModelType,
): Promise<{ ok: boolean; latencyMs: number; errorReason?: string; domain: ModelType | null }> {
  let domain: ModelType | null = probeDomain ?? null;
  if (!domain) {
    if (account.preset === 'custom') domain = 'llm';
    else {
      const declared = Object.keys(UNIFIED_VENDOR_CATALOG[account.preset].domains) as ModelType[];
      domain = declared.includes('llm') ? 'llm' : (declared[0] ?? null);
    }
  }
  if (!domain) return { ok: false, latencyMs: 0, errorReason: '该厂商未声明任何能力域', domain: null };
  try {
    const provider = resolveEffectiveProviderEndpoint(account, domain);
    const res = await probeProviderConnection(provider);
    return { ...res, domain };
  } catch (err) {
    return { ok: false, latencyMs: 0, errorReason: err instanceof Error ? err.message : '端点解析失败', domain };
  }
}
