import { AppError, BUILT_IN_GUARDRAIL_SERVICES, resolveBuiltInModerationConfig, MODEL_PROTOCOL_MANIFEST, parseModelConfigByType, sanitizeModelSlug } from '@lingshu/shared';
import type { DecryptedProviderConfig, DiscoveredVendorModel, DiscoveredVendorModelsResult } from '../types.js';
import { inferModelCapabilities, inferModelType } from './heuristics.js';
import { requestGuardrail } from './guardrail-moderation.js';

export const DISCOVERY_TIMEOUT_MS = 10_000;

/** 按协议构造探活或标准模型列表 URL 与鉴权头 */
export function buildProbeEndpoint(provider: DecryptedProviderConfig): { url: string; headers: Record<string, string> } {
  const base = provider.baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...provider.customHeaders,
  };

  if (provider.protocol === 'anthropic_messages') {
    const url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
    headers['x-api-key'] = provider.apiKey;
    headers['anthropic-version'] = headers['anthropic-version'] ?? '2023-06-01';
    return { url, headers };
  }

  if (provider.protocol === 'google_gemini' || provider.protocol === 'embedding_gemini') {
    const root = base.includes('/v1beta') ? base : `${base}/v1beta`;
    const url = `${root}/models?key=${encodeURIComponent(provider.apiKey)}`;
    return { url, headers };
  }

  if (provider.apiKey.trim().length > 0 && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }

  if (provider.protocol === 'ocr_paddle') {
    return { url: `${base}/health`, headers };
  }

  if (provider.protocol === 'ocr_zhipu_layout') {
    const url = base.endsWith('/layout_parsing') ? base : `${base}/layout_parsing`;
    return { url, headers };
  }

  if (
    provider.protocol === 'rerank_standard' ||
    provider.protocol === 'dashscope_rerank' ||
    provider.protocol === 'ocr_cloud_aliyun' ||
    provider.protocol === 'moderation_standard' ||
    provider.protocol === 'jev_jina_classify'
  ) {
    return { url: base, headers };
  }

  return { url: `${base}/models`, headers };
}

/**
 * 渠道联通性真实探活：覆盖 979 4 大协议与 978 新增 6 类协议（含内网免密开源 OCR /health 探活）
 */
export async function probeProviderConnection(
  provider: DecryptedProviderConfig,
): Promise<{ ok: boolean; latencyMs: number; errorReason?: string }> {
  const start = Date.now();
  if (provider.protocol === 'moderation_aliyun') {
    try {
      await requestGuardrail({
        provider,
        service: BUILT_IN_GUARDRAIL_SERVICES[0],
        parameters: { content: '连通性测试' },
        signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
      });
      return { ok: true, latencyMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        errorReason: err instanceof AppError ? err.message : '阿里云内容安全连通探活失败',
      };
    }
  }
  const { url, headers } = buildProbeEndpoint(provider);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - start;
    if (res.ok || res.status === 404 || res.status === 405 || res.status === 400 || res.status === 422) {
      // 400/404/405/422 代表网络与鉴权已打通（例如 POST-only 端点拒绝 GET）
      return { ok: true, latencyMs };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, latencyMs, errorReason: '凭证鉴权失败（HTTP 401/403），请核对 API Key 或自定义请求头' };
    }
    return { ok: false, latencyMs, errorReason: `上游返回异常状态码 HTTP ${res.status}` };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      errorReason: err instanceof Error ? `网络连通失败：${err.message}` : '网络连通失败',
    };
  }
}

/**
 * 拉取厂商可用模型清单（978 V4-01：按协议与名称推断 inferredModelType + defaultConfigJson）
 */
export async function discoverVendorModels(
  provider: DecryptedProviderConfig,
): Promise<DiscoveredVendorModelsResult> {
  if (provider.protocol === 'moderation_aliyun') {
    return {
      supported: true,
      models: BUILT_IN_GUARDRAIL_SERVICES.map((service) => ({
        providerModelId: service.serviceCode,
        suggestedSlug: service.serviceCode,
        suggestedDisplayName: service.displayName,
        inferredModelType: 'moderation',
        inferredCapabilities: ['moderation'],
        defaultConfigJson: resolveBuiltInModerationConfig(provider.protocol, service.serviceCode)!,
      })),
    };
  }
  if (!MODEL_PROTOCOL_MANIFEST[provider.protocol].supportsDiscovery) {
    return {
      supported: false,
      reasonCode: 'DISCOVERY_NOT_SUPPORTED',
      message: '该协议渠道不支持自动拉取模型列表，请在上方「已挂载模型」点击「新增模型」。',
      models: [],
    };
  }

  const { url, headers } = buildProbeEndpoint(provider);
  const modelsUrl = url.endsWith('/models') ? url : `${provider.baseUrl.replace(/\/+$/, '')}/models`;
  try {
    const res = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });

    if (res.status === 404 || res.status === 405 || res.status === 501) {
      return {
        supported: false,
        reasonCode: 'DISCOVERY_NOT_SUPPORTED',
        message: '该渠道暂不支持自动拉取模型列表，请点击下方手动注册模型。',
        models: [],
      };
    }

    if (!res.ok) {
      return {
        supported: false,
        reasonCode: 'UPSTREAM_ERROR',
        message: `拉取厂商模型失败（HTTP ${res.status}），可核对凭证或改为手动注册模型。`,
        models: [],
      };
    }

    const body: unknown = await res.json();
    const rawIds = extractModelIdsFromPayload(provider.protocol, body);
    if (rawIds.length === 0) {
      return {
        supported: false,
        reasonCode: 'DISCOVERY_NOT_SUPPORTED',
        message: '上游未返回标准模型清单，请手动注册模型。',
        models: [],
      };
    }

    const seen = new Set<string>();
    const models: DiscoveredVendorModel[] = [];
    for (const rawId of rawIds) {
      const cleaned = rawId.trim();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      const slug = sanitizeModelSlug(cleaned) || `model-${models.length + 1}`;
      const inferredModelType = inferModelType(cleaned, provider.protocol);
      models.push({
        providerModelId: cleaned,
        suggestedSlug: slug,
        suggestedDisplayName: cleaned,
        inferredModelType,
        inferredCapabilities: inferModelCapabilities(cleaned, provider.protocol, inferredModelType),
        defaultConfigJson: parseModelConfigByType(inferredModelType, {}),
      });
    }

    return { supported: true, models };
  } catch (err) {
    return {
      supported: false,
      reasonCode: 'UPSTREAM_ERROR',
      message: err instanceof Error ? `拉取厂商模型超时或网络异常：${err.message}` : '拉取厂商模型异常',
      models: [],
    };
  }
}

export function extractModelIdsFromPayload(protocol: DecryptedProviderConfig['protocol'], body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const rec = body as Record<string, unknown>;

  if ((protocol === 'google_gemini' || protocol === 'embedding_gemini') && Array.isArray(rec['models'])) {
    return rec['models']
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const name = (item as Record<string, unknown>)['name'];
        return typeof name === 'string' ? name.replace(/^models\//, '') : '';
      })
      .filter(Boolean);
  }

  if (Array.isArray(rec['data'])) {
    return rec['data']
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const id = (item as Record<string, unknown>)['id'];
        return typeof id === 'string' ? id : '';
      })
      .filter(Boolean);
  }

  return [];
}
