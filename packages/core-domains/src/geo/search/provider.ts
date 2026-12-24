import { AppError, isSafeExternalHttpUrl, type Logger } from '@lingshu/shared';
import type {
  WebSearchProviderPort,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchResultItem,
} from './web-search.port.js';

export interface BochaWebSearchAdapterOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly logger?: Logger;
}

interface BochaWebPageRow {
  readonly name?: unknown;
  readonly url?: unknown;
  readonly siteName?: unknown;
  readonly displayUrl?: unknown;
  readonly snippet?: unknown;
  readonly summary?: unknown;
  readonly datePublished?: unknown;
  readonly dateLastCrawled?: unknown;
}

const DEFAULT_BOCHA_BASE_URL = 'https://api.bochaai.com/v1/web-search';
const DEFAULT_TIMEOUT_MS = 8_000;

/** 校验并规范化 Bocha API 基础地址（启动期 Fail-Fast，仅允许 http/https） */
function validateBochaBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('BOCHA_API_BASE_URL 格式无效，必须为合法的 http/https URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('BOCHA_API_BASE_URL 仅允许 http 或 https 协议');
  }
  return parsed.toString();
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').slice(0, 80) || '公开网页';
  } catch {
    return '公开网页';
  }
}

function normalizePublishedAt(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 10);
}

/** 映射博查返回列表为标准化条目，剔除非 http/https 链接防 XSS */
function mapBochaPages(rawPages: readonly BochaWebPageRow[], limit: number): WebSearchResultItem[] {
  const items: WebSearchResultItem[] = [];
  const seen = new Set<string>();
  for (const row of rawPages) {
    if (items.length >= limit) break;
    const url = typeof row.url === 'string' ? row.url.trim() : '';
    if (!url || !isSafeExternalHttpUrl(url) || seen.has(url)) continue;
    seen.add(url);

    const title = (typeof row.name === 'string' ? row.name.trim() : '') || url;
    const siteName =
      (typeof row.siteName === 'string' && row.siteName.trim()) || extractHostname(url);
    const rawSnippet =
      (typeof row.summary === 'string' && row.summary.trim()) ||
      (typeof row.snippet === 'string' && row.snippet.trim()) ||
      '';
    const publishedAt = normalizePublishedAt(row.datePublished ?? row.dateLastCrawled);

    items.push({
      title: title.slice(0, 200),
      url: url.slice(0, 2048),
      siteName: siteName.slice(0, 80),
      snippet: rawSnippet.slice(0, 400),
      ...(publishedAt ? { publishedAt } : {}),
    });
  }
  return items;
}

/**
 * 博查（Bocha）Web Search API 适配器
 * - 启动期校验 URL 协议合法性与 API Key 非空；
 * - 强制 ≤ 8s 超时，非 2xx / 超时统一映射为脱敏中文 AppError（严禁打印 Authorization 或上游原始错误体）。
 */
/**
 * 开发/测试用确定性检索 Mock：不访问外网，保证 GEO 首诊与云端探测在未配置博查时仍可走通。
 */
export function createMockWebSearchAdapter(): WebSearchProviderPort {
  return {
    providerName: 'mock',
    async search(input: WebSearchRequest): Promise<WebSearchResponse> {
      const q = input.query.trim();
      if (!q) return { items: [], totalEstimated: 0 };
      const limit = Math.min(Math.max(input.limit, 1), 10);
      const encoded = encodeURIComponent(q.slice(0, 40));
      const items: WebSearchResultItem[] = [
        {
          title: `${q} 公开介绍`,
          url: `https://insights.example.com/search?q=${encoded}`,
          siteName: '本地检索',
          snippet: `围绕「${q}」的本地检索样本，供开发环境完成 GEO 首诊与云端探测。`,
        },
      ];
      return { items: items.slice(0, limit), totalEstimated: items.length };
    },
  };
}

export function createBochaWebSearchAdapter(
  opts: BochaWebSearchAdapterOptions,
): WebSearchProviderPort {
  if (!opts.apiKey.trim()) {
    throw new Error('BOCHA_API_KEY 不能为空');
  }
  const endpoint = validateBochaBaseUrl(opts.baseUrl ?? DEFAULT_BOCHA_BASE_URL);
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), 8_000);
  const fetchImpl = opts.fetchImpl ?? fetch;

  return {
    providerName: 'bocha',
    async search(input: WebSearchRequest): Promise<WebSearchResponse> {
      const limit = Math.min(Math.max(input.limit, 1), 10);
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = input.signal ? AbortSignal.any([input.signal, timeoutSignal]) : timeoutSignal;

      try {
        const res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${opts.apiKey}`,
          },
          body: JSON.stringify({
            query: input.query,
            freshness: input.freshness ?? 'noLimit',
            summary: true,
            count: limit,
          }),
          signal,
        });

        if (!res.ok) {
          opts.logger?.warn(
            { status: res.status, provider: 'bocha' },
            '博查联网搜索返回非成功状态码',
          );
          throw AppError.of({
            code: 'AGENT_WORKER_UNAVAILABLE',
            httpStatus: 503,
            message: '联网搜索服务暂时不可用，未扣除积分，请稍后重试',
            retryable: true,
          });
        }

        const json = (await res.json()) as {
          readonly data?: {
            readonly webPages?: {
              readonly totalEstimatedMatches?: unknown;
              readonly value?: readonly BochaWebPageRow[];
            };
          };
        };
        const webPages = json.data?.webPages;
        const rows = Array.isArray(webPages?.value) ? webPages.value : [];
        const items = mapBochaPages(rows, limit);
        const totalEstimated =
          typeof webPages?.totalEstimatedMatches === 'number'
            ? webPages.totalEstimatedMatches
            : undefined;
        return {
          items,
          ...(totalEstimated !== undefined ? { totalEstimated } : {}),
        };
      } catch (err) {
        if (err instanceof AppError) throw err;
        const isAbort =
          err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
        opts.logger?.warn(
          { provider: 'bocha', isAbort, errorName: err instanceof Error ? err.name : 'unknown' },
          '博查联网搜索调用异常',
        );
        throw AppError.of({
          code: isAbort ? 'AGENT_RUN_TIMEOUT' : 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: isAbort
            ? '联网搜索响应超时，未扣除积分，已为您跳过联网检索'
            : '联网搜索暂时不可用，未扣除积分，请稍后重试',
          retryable: true,
        });
      }
    },
  };
}
