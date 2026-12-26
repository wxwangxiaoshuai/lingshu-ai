import type { Logger } from '@lingshu/shared';
import { createBochaWebSearchAdapter } from './bocha-web-search.adapter.js';
import type { WebSearchProviderPort } from './web-search.port.js';

export type {
  WebSearchFreshness,
  WebSearchProviderPort,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchResultItem,
} from './web-search.port.js';
export { createBochaWebSearchAdapter } from './bocha-web-search.adapter.js';
export {
  extractCleanMarkdown,
  isSupportedTextContentType,
  wrapUntrustedWebContent,
} from './html-to-markdown.js';

export interface ResolveWebSearchProviderInput {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly provider?: 'bocha' | 'disabled';
  readonly bochaApiKey?: string;
  readonly bochaApiBaseUrl?: string;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

/**
 * 启动期按环境变量装配通用联网搜索适配器（925 去 Mock 铁律）：
 * - 全环境（含 development / test / production）缺省为 disabled，严禁装配 mock 假数据适配器；
 * - 仅显式设 bocha 且配置 BOCHA_API_KEY 时启用真实博查检索，缺 Key 启动期 Fail-Fast 抛错。
 */
export function resolveWebSearchProvider(
  input: ResolveWebSearchProviderInput,
): WebSearchProviderPort | null {
  const mode = input.provider ?? 'disabled';
  if (mode === 'disabled') return null;
  if (!input.bochaApiKey?.trim()) {
    throw new Error('WEB_SEARCH_PROVIDER=bocha 时必须配置 BOCHA_API_KEY');
  }
  return createBochaWebSearchAdapter({
    apiKey: input.bochaApiKey.trim(),
    baseUrl: input.bochaApiBaseUrl,
    timeoutMs: input.timeoutMs,
    logger: input.logger,
  });
}
