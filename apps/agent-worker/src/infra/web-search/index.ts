import type { Logger } from '@lingshu/shared';
import { createBochaWebSearchAdapter } from './bocha-web-search.adapter.js';
import { createMockWebSearchAdapter } from './mock-web-search.adapter.js';
import type { WebSearchProviderPort } from './web-search.port.js';

export type {
  WebSearchFreshness,
  WebSearchProviderPort,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchResultItem,
} from './web-search.port.js';
export { createBochaWebSearchAdapter } from './bocha-web-search.adapter.js';
export { createMockWebSearchAdapter } from './mock-web-search.adapter.js';
export {
  extractCleanMarkdown,
  isSupportedTextContentType,
  wrapUntrustedWebContent,
} from './html-to-markdown.js';

export interface ResolveWebSearchProviderInput {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly provider?: 'bocha' | 'mock' | 'disabled';
  readonly bochaApiKey?: string;
  readonly bochaApiBaseUrl?: string;
  readonly timeoutMs?: number;
  readonly logger?: Logger;
}

/**
 * 启动期按环境变量装配通用联网搜索适配器：
 * - dev/test 缺省启用 mock；
 * - production 缺省 disabled；若显式设 bocha 且缺 BOCHA_API_KEY 则 Fail-Fast 抛错。
 */
export function resolveWebSearchProvider(
  input: ResolveWebSearchProviderInput,
): WebSearchProviderPort | null {
  const mode = input.provider ?? (input.nodeEnv === 'production' ? 'disabled' : 'mock');
  if (mode === 'disabled') return null;
  if (mode === 'mock') return createMockWebSearchAdapter();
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
