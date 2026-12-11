import { AppError } from '@lingshu/shared';
import type { DecryptedProviderConfig } from '../types.js';

export interface EmbeddingDriverResult {
  readonly vectors: readonly number[][];
  readonly inputTokens: number;
}

export interface EmbeddingProtocolDriver {
  embedMany(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly texts: readonly string[];
    readonly dimensions?: number;
    readonly signal: AbortSignal;
  }): Promise<EmbeddingDriverResult>;
}

function buildAuthHeaders(provider: DecryptedProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...provider.customHeaders,
  };
  if (provider.apiKey.trim().length > 0 && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

/**
 * 978 Embedding 多路 HTTP 驱动（零新增第三方依赖）：
 * - embedding_openai（及兼容 openai_chat / openai_responses）：POST {baseUrl}/embeddings
 * - embedding_gemini（及兼容 google_gemini）：POST {baseUrl}/v1beta/models/{model}:batchEmbedContents
 */
export function createHttpEmbeddingDriver(): EmbeddingProtocolDriver {
  return {
    async embedMany(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');

      if (input.provider.protocol === 'embedding_gemini' || input.provider.protocol === 'google_gemini') {
        const root = base.includes('/v1beta') ? base : `${base}/v1beta`;
        const modelPath = input.providerModelId.startsWith('models/')
          ? input.providerModelId
          : `models/${input.providerModelId}`;
        const url = `${root}/${modelPath}:batchEmbedContents?key=${encodeURIComponent(input.provider.apiKey)}`;
        const body = {
          requests: input.texts.map((text) => ({
            model: modelPath,
            content: { parts: [{ text }] },
            ...(input.dimensions ? { outputDimensionality: input.dimensions } : {}),
          })),
        };
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...input.provider.customHeaders },
          body: JSON.stringify(body),
          signal: input.signal,
        });
        if (!res.ok) {
          throw AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
            message: `Gemini 向量接口调用失败（HTTP ${res.status}）`,
            retryable: res.status >= 500 || res.status === 429,
          });
        }
        const json = (await res.json()) as { embeddings?: Array<{ values?: number[] }> };
        const vectors = (json.embeddings ?? []).map((e) => (Array.isArray(e.values) ? e.values : []));
        const estTokens = Math.max(1, Math.ceil(input.texts.reduce((a, t) => a + t.length, 0) / 2));
        return { vectors, inputTokens: estTokens };
      }

      // OpenAI 兼容 /embeddings（支持 DeepSeek/千问/方舟/OpenAI/自建 vLLM·TEI·Ollama）
      const url = base.endsWith('/embeddings') ? base : `${base}/embeddings`;
      const payload: Record<string, unknown> = {
        model: input.providerModelId,
        input: [...input.texts],
        encoding_format: 'float',
      };
      if (input.dimensions !== undefined) {
        payload['dimensions'] = input.dimensions;
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: buildAuthHeaders(input.provider),
        body: JSON.stringify(payload),
        signal: input.signal,
      });
      if (!res.ok) {
        throw AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
          message: `向量接口调用失败（HTTP ${res.status}）`,
          retryable: res.status >= 500 || res.status === 429,
        });
      }

      const json = (await res.json()) as {
        data?: Array<{ index?: number; embedding?: number[] }>;
        usage?: { prompt_tokens?: number; total_tokens?: number };
      };
      const items = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      const vectors = items.map((item) => (Array.isArray(item.embedding) ? item.embedding : []));
      const inputTokens =
        json.usage?.prompt_tokens ??
        json.usage?.total_tokens ??
        Math.max(1, Math.ceil(input.texts.reduce((a, t) => a + t.length, 0) / 2));

      return { vectors, inputTokens };
    },
  };
}
