import { sanitizeModelSlug } from '@lingshu/shared';
import type { DecryptedProviderConfig, DiscoveredVendorModel, DiscoveredVendorModelsResult } from '../types.js';
import { inferModelCapabilities } from './presets.js';

const DISCOVERY_TIMEOUT_MS = 10_000;

/** 按 4 大协议构造标准模型列表 URL 与鉴权头 */
function buildModelsEndpoint(provider: DecryptedProviderConfig): { url: string; headers: Record<string, string> } {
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

  if (provider.protocol === 'google_gemini') {
    const root = base.includes('/v1beta') ? base : `${base}/v1beta`;
    const url = `${root}/models?key=${encodeURIComponent(provider.apiKey)}`;
    return { url, headers };
  }

  // openai_chat / openai_responses
  headers['Authorization'] = `Bearer ${provider.apiKey}`;
  return { url: `${base}/models`, headers };
}

/**
 * 渠道联通性真实探活：尝试调用标准模型发现端点或校验凭证可达性
 */
export async function probeProviderConnection(
  provider: DecryptedProviderConfig,
): Promise<{ ok: boolean; latencyMs: number; errorReason?: string }> {
  const start = Date.now();
  const { url, headers } = buildModelsEndpoint(provider);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - start;
    if (res.ok || res.status === 404 || res.status === 405) {
      // 404/405 代表鉴权或网络可达但未开放 /models 列表接口
      return { ok: true, latencyMs };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, latencyMs, errorReason: '凭证鉴权失败（HTTP 401/403），请核对 API Key' };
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
 * 按 4 大协议拉取厂商可用模型清单（不支持标准 /models 时返回 supported: false 供前端渲染 COPY-09）
 */
export async function discoverVendorModels(
  provider: DecryptedProviderConfig,
): Promise<DiscoveredVendorModelsResult> {
  const { url, headers } = buildModelsEndpoint(provider);
  try {
    const res = await fetch(url, {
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
      models.push({
        providerModelId: cleaned,
        suggestedSlug: slug,
        suggestedDisplayName: cleaned,
        inferredCapabilities: inferModelCapabilities(cleaned, provider.protocol),
        contextWindowTokens: 128_000,
        maxOutputTokens: 8_192,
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

function extractModelIdsFromPayload(protocol: DecryptedProviderConfig['protocol'], body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const rec = body as Record<string, unknown>;

  if (protocol === 'google_gemini' && Array.isArray(rec['models'])) {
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
