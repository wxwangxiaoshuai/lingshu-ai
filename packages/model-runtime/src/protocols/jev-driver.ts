import { AppError } from '@lingshu/shared';
import type { DecryptedProviderConfig } from '../types.js';
import { assertSafeUpstreamUrl, type SsrfGuardOptions } from '../domain/ssrf-guard.js';

export interface JevDriverRequest {
  readonly provider: DecryptedProviderConfig;
  readonly providerModelId: string;
  readonly queryText: string;
  readonly candidateLabels: readonly string[];
  readonly signal: AbortSignal;
}

export interface JevDriverResult {
  /** 与 candidateLabels 一一对应的原始分值（概率或 Logits） */
  readonly scores: readonly number[];
  readonly inputTokens: number;
  /** 若为 Jina Top-1 兼容模式构造的分布，标记以便观测 */
  readonly top1Synthetic?: boolean;
}

export interface JevProtocolDriver {
  scoreCandidates(input: JevDriverRequest): Promise<JevDriverResult>;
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

function estimateTokensFallback(queryText: string, candidateLabels: readonly string[]): number {
  const totalChars = queryText.length + candidateLabels.reduce((acc, s) => acc + s.length, 0);
  return Math.max(1, Math.ceil(totalChars / 2));
}

function retryableProtocolError(message: string): AppError {
  return AppError.of({
    code: 'MODEL_PROVIDER_UNAVAILABLE',
    httpStatus: 503,
    message,
    retryable: true,
  });
}

function assertOkOrThrow(res: Response, label: string): void {
  if (res.ok) return;
  // 沿用 error-classifier.ts 既有策略：5xx / 429 / 401 / 403 允许熔断并切换备渠道，400/422 不可重试
  const retryable = res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403;
  throw AppError.of({
    code: retryable ? 'MODEL_PROVIDER_UNAVAILABLE' : 'VALIDATION_FAILED',
    httpStatus: retryable ? 503 : 422,
    message: `${label}调用失败（HTTP ${res.status}）`,
    retryable,
  });
}

/**
 * 959 零第三方依赖双协议 HTTP 驱动：
 * - jev_vllm_score：vLLM / SGLang 标准 /v1/score 接口（支持内网私有化免密）
 * - jev_jina_classify：Jina 标准 /v1/classify 接口（支持完整 predictions 分布与 Top-1 兼容）
 */
export function createHttpJevDriver(options?: {
  readonly ssrfOptions?: SsrfGuardOptions;
}): JevProtocolDriver {
  return {
    async scoreCandidates(input) {
      const base = input.provider.baseUrl.replace(/\/+$/, '');
      const headers = buildHeaders(input.provider);

      if (input.provider.protocol === 'jev_vllm_score') {
        const url = base.endsWith('/score') ? base : `${base}/score`;
        // vLLM/SGLang 常见为内网私有化部署，默认放行私网与 http（但始终拦截云元数据 169.254.x.x）
        await assertSafeUpstreamUrl(url, {
          allowPrivateNetwork: true,
          ...options?.ssrfOptions,
        });

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.providerModelId,
            text_1: input.queryText,
            text_2: [...input.candidateLabels],
          }),
          signal: input.signal,
        });
        assertOkOrThrow(res, 'vLLM/SGLang 裁决接口');

        const json = (await res.json()) as {
          data?: Array<{ index?: number; score?: number }>;
          usage?: { prompt_tokens?: number; total_tokens?: number };
        };
        const items = json.data;
        if (!Array.isArray(items) || items.length !== input.candidateLabels.length) {
          throw retryableProtocolError('vLLM/SGLang /score 返回条目数与候选数量不匹配');
        }

        // 显式按 index 对齐，杜绝上游乱序返回导致概率错位
        const ordered = new Array<number>(input.candidateLabels.length);
        const seen = new Set<number>();
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          const idx = typeof item.index === 'number' ? item.index : i;
          if (
            idx < 0 ||
            idx >= ordered.length ||
            seen.has(idx) ||
            typeof item.score !== 'number' ||
            !Number.isFinite(item.score)
          ) {
            throw retryableProtocolError('vLLM/SGLang /score 返回非法分值或重复索引');
          }
          seen.add(idx);
          ordered[idx] = item.score;
        }
        const inputTokens =
          json.usage?.prompt_tokens ??
          json.usage?.total_tokens ??
          estimateTokensFallback(input.queryText, input.candidateLabels);
        return { scores: ordered, inputTokens };
      }

      if (input.provider.protocol === 'jev_jina_classify') {
        const url = base.endsWith('/classify') ? base : `${base}/classify`;
        await assertSafeUpstreamUrl(url, options?.ssrfOptions);

        const res = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: input.providerModelId,
            input: [input.queryText],
            labels: [...input.candidateLabels],
          }),
          signal: input.signal,
        });
        assertOkOrThrow(res, 'Jina Classify 裁决接口');

        const json = (await res.json()) as {
          data?: Array<{
            prediction?: string;
            score?: number;
            predictions?: Array<{ label?: string; score?: number }>;
          }>;
          usage?: { total_tokens?: number; prompt_tokens?: number };
        };
        const first = json.data?.[0];
        if (!first) {
          throw retryableProtocolError('Jina /classify 返回空 data 数组');
        }

        const inputTokens =
          json.usage?.total_tokens ??
          json.usage?.prompt_tokens ??
          estimateTokensFallback(input.queryText, input.candidateLabels);

        // 优先解析完整 predictions[] 分布
        if (Array.isArray(first.predictions) && first.predictions.length > 0) {
          const byLabel = new Map<string, number>();
          for (const p of first.predictions) {
            if (typeof p.label === 'string' && typeof p.score === 'number' && Number.isFinite(p.score)) {
              byLabel.set(p.label, p.score);
            }
          }
          if (byLabel.size === 0) {
            throw retryableProtocolError('Jina /classify predictions 缺少有效分值');
          }
          let matchedCount = 0;
          const ordered = input.candidateLabels.map((lbl) => {
            const matched = byLabel.get(lbl);
            if (matched !== undefined) {
              matchedCount += 1;
              return matched;
            }
            return 0;
          });
          if (matchedCount === 0) {
            throw retryableProtocolError('Jina /classify predictions 未命中任何候选标签');
          }
          return { scores: ordered, inputTokens };
        }

        // 兼容仅返回 Top-1 (prediction + score) 的网关（FR-02）
        if (typeof first.prediction === 'string' && typeof first.score === 'number' && Number.isFinite(first.score)) {
          const winnerIdx = input.candidateLabels.indexOf(first.prediction);
          if (winnerIdx < 0) {
            throw retryableProtocolError('Jina /classify Top-1 prediction 未命中候选标签');
          }
          const winProb = Math.max(0, Math.min(1, first.score));
          const otherCount = input.candidateLabels.length - 1;
          const otherProb = otherCount > 0 ? Math.max(0, 1 - winProb) / otherCount : 0;
          const ordered = input.candidateLabels.map((_, idx) => (idx === winnerIdx ? winProb : otherProb));
          return { scores: ordered, inputTokens, top1Synthetic: true };
        }

        throw retryableProtocolError('Jina /classify 响应缺少 predictions 或 prediction 字段');
      }

      throw AppError.of({
        code: 'PROVIDER_MISCONFIGURED',
        httpStatus: 422,
        message: `不支持的轻量裁决协议：${input.provider.protocol}`,
        retryable: false,
      });
    },
  };
}
