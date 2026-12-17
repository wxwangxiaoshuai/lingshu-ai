import { AppError } from '@lingshu/shared';
import type {
  WebSearchProviderPort,
  WebSearchRequest,
  WebSearchResponse,
  WebSearchResultItem,
} from './web-search.port.js';

/**
 * 确定性联网搜索 Mock 适配器（供开发/测试环境使用，支持异常分支触发词）
 * - query 包含 `__timeout__`：抛出超时 AppError（验证零扣费与降级）
 * - query 包含 `__error__`：抛出服务不可用 AppError（验证 releaseHold）
 * - query 包含 `__empty__`：返回空列表
 */
export function createMockWebSearchAdapter(): WebSearchProviderPort {
  return {
    providerName: 'mock',
    async search(input: WebSearchRequest): Promise<WebSearchResponse> {
      const q = input.query.trim();
      if (q.includes('__timeout__')) {
        throw AppError.of({
          code: 'AGENT_RUN_TIMEOUT',
          httpStatus: 503,
          message: '联网搜索响应超时，未扣除积分，已为您跳过联网检索',
          retryable: true,
        });
      }
      if (q.includes('__error__')) {
        throw AppError.of({
          code: 'AGENT_WORKER_UNAVAILABLE',
          httpStatus: 503,
          message: '联网搜索服务暂时不可用，未扣除积分，请稍后重试',
          retryable: true,
        });
      }
      if (q.includes('__empty__') || !q) {
        return { items: [], totalEstimated: 0 };
      }

      const limit = Math.min(Math.max(input.limit, 1), 10);
      const encoded = encodeURIComponent(q.slice(0, 40));
      const baseItems: WebSearchResultItem[] = [
        {
          title: `${q}：2026 商业趋势与实操参考`,
          url: `https://insights.example.com/articles/trend?q=${encoded}`,
          siteName: '商业洞察网',
          snippet: `针对「${q}」的最新市场动态显示，本地生活与内容种草结合的获客转化率持续提升，建议关注高频刚需与复购机制。`,
          publishedAt: '2026-12-10',
        },
        {
          title: `${q} 行业标杆案例拆解`,
          url: `https://cases.example.com/report/benchmark?q=${encoded}`,
          siteName: '零售增长周刊',
          snippet: `汇总近 30 天内围绕「${q}」的门店落地打法，覆盖短视频引流、私域沉淀与会员复购的核心指标对比。`,
          publishedAt: '2026-12-08',
        },
        {
          title: `${q} 常见问题与合规注意事项`,
          url: `https://guide.example.com/compliance/faq?q=${encoded}`,
          siteName: '商家经营指南',
          snippet: `整理「${q}」在对外宣传与促销活动中的合规要点，避免使用极限词或未经核实的对比数据。`,
          publishedAt: '2026-12-05',
        },
      ];

      return {
        items: baseItems.slice(0, limit),
        totalEstimated: baseItems.length,
      };
    },
  };
}
