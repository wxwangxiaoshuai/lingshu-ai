/**
 * 通用联网搜索可插拔端口（WebSearchProviderPort）
 * 首期内置博查（Bocha）与确定性 Mock 适配器；保持与模型路由彻底解耦，防止并行双扣。
 */

export type WebSearchFreshness = 'oneDay' | 'oneWeek' | 'oneMonth' | 'noLimit';

export interface WebSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly siteName: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface WebSearchRequest {
  readonly query: string;
  readonly freshness?: WebSearchFreshness;
  readonly limit: number;
  readonly signal?: AbortSignal;
}

export interface WebSearchResponse {
  readonly items: readonly WebSearchResultItem[];
  readonly totalEstimated?: number;
}

export interface WebSearchProviderPort {
  readonly providerName: 'bocha' | 'mock';
  search(input: WebSearchRequest): Promise<WebSearchResponse>;
}
