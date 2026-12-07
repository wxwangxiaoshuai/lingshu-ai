import { AppError } from '@lingshu/shared';
import type { DecryptedProviderConfig } from '../types.js';

export interface RerankDriverItem {
  readonly index: number;
  readonly relevanceScore: number;
  readonly document?: string;
}

export interface RerankDriverResult {
  readonly results: readonly RerankDriverItem[];
  readonly inputTokens: number;
}

export interface RerankProtocolDriver {
  rerank(input: {
    readonly provider: DecryptedProviderConfig;
    readonly providerModelId: string;
    readonly query: string;
    readonly documents: readonly string[];
    readonly topN?: number;
    readonly returnDocuments?: boolean;
    readonly signal: AbortSignal;
  }): Promise<RerankDriverResult>;
}

function buildHeaders(provider: DecryptedProviderConfig): Record<string, string> {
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
 * 978 Rerank 双协议 HTTP 驱动（零新增第三方依赖）：
 * - rerank_standard：兼容 Cohere / Jina / 硅基流动 / 自建 BGE-Reranker（POST {baseUrl}/rerank）
 * - dashscope_rerank：阿里云百炼 text-rerank 协议
 */
export function createHttpRerankDriver(): RerankProtocolDriver {
  return {
    async rerank(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const headers = buildHeaders(input.provider);

      if (input.provider.protocol === 'dashscope_rerank') {
        const url = base.endsWith('/text-rerank')
          ? base
          : `${base}/services/rerank/text-rerank/text-rerank`;
        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.providerModelId,
            input: { query: input.query, documents: [...input.documents] },
            parameters: {
              ...(input.topN !== undefined ? { top_n: input.topN } : {}),
              return_documents: Boolean(input.returnDocuments),
            },
          }),
          signal: input.signal,
        });
        if (!res.ok) {
          throw AppError.of({
            code: 'MODEL_PROVIDER_UNAVAILABLE',
            httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
            message: `百炼重排接口调用失败（HTTP ${res.status}）`,
            retryable: res.status >= 500 || res.status === 429,
          });
        }
        const json = (await res.json()) as {
          output?: {
            results?: Array<{
              index?: number;
              relevance_score?: number;
              document?: { text?: string } | string;
            }>;
          };
          usage?: { total_tokens?: number };
        };
        const rawResults = json.output?.results ?? [];
        const results: RerankDriverItem[] = rawResults.map((r, fallbackIdx) => ({
          index: typeof r.index === 'number' ? r.index : fallbackIdx,
          relevanceScore: typeof r.relevance_score === 'number' ? r.relevance_score : 0,
          document:
            typeof r.document === 'string'
              ? r.document
              : typeof r.document?.text === 'string'
                ? r.document.text
                : undefined,
        }));
        const inputTokens =
          json.usage?.total_tokens ??
          Math.max(1, Math.ceil((input.query.length + input.documents.reduce((a, d) => a + d.length, 0)) / 2));
        return { results, inputTokens };
      }

      // rerank_standard（Cohere / Jina / 硅基流动 / 自建 BGE）
      const url = base.endsWith('/rerank') ? base : `${base}/rerank`;
      const res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: input.providerModelId,
          query: input.query,
          documents: [...input.documents],
          ...(input.topN !== undefined ? { top_n: input.topN } : {}),
          return_documents: Boolean(input.returnDocuments),
        }),
        signal: input.signal,
      });
      if (!res.ok) {
        throw AppError.of({
          code: 'MODEL_PROVIDER_UNAVAILABLE',
          httpStatus: res.status >= 500 || res.status === 429 ? 503 : 502,
          message: `重排接口调用失败（HTTP ${res.status}）`,
          retryable: res.status >= 500 || res.status === 429,
        });
      }

      const json = (await res.json()) as {
        results?: Array<{
          index?: number;
          relevance_score?: number;
          score?: number;
          document?: { text?: string } | string;
        }>;
        usage?: { total_tokens?: number; prompt_tokens?: number };
        meta?: { tokens?: { input_tokens?: number } };
      };
      const results: RerankDriverItem[] = (json.results ?? []).map((r, fallbackIdx) => ({
        index: typeof r.index === 'number' ? r.index : fallbackIdx,
        relevanceScore:
          typeof r.relevance_score === 'number'
            ? r.relevance_score
            : typeof r.score === 'number'
              ? r.score
              : 0,
        document:
          typeof r.document === 'string'
            ? r.document
            : typeof r.document?.text === 'string'
              ? r.document.text
              : undefined,
      }));
      const inputTokens =
        json.usage?.total_tokens ??
        json.usage?.prompt_tokens ??
        json.meta?.tokens?.input_tokens ??
        Math.max(1, Math.ceil((input.query.length + input.documents.reduce((a, d) => a + d.length, 0)) / 2));

      return { results, inputTokens };
    },
  };
}
