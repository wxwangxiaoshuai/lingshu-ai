import type {
  TenantContext,
  VerifiedLegalCitation,
} from '@lingshu/shared';
import type { CreditQueryPort } from '../../credit/credit-query.port.js';
import { assertLegalPrecheckCredits } from '../domain/credit-precheck.js';
import type {
  LegalOfficialKbFallbackPort,
  PlatformConnectorInvokerPort,
} from '../ports.js';

export interface LegalAuthoritySearchResult {
  readonly citations: VerifiedLegalCitation[];
  readonly degraded: boolean;
  readonly fallbackNotes: string[];
  readonly chargedPoints: number;
}

interface RawPkulawItem {
  readonly title?: string;
  readonly authority?: string;
  readonly effectiveDate?: string;
  readonly effectiveStatus?: string;
  readonly excerpt?: string;
  readonly content?: string;
  readonly url?: string;
}

/** 从 MCP 返回的异构载荷中安全提取条文/类案/罚单数组 */
function extractRawItems(data: unknown): RawPkulawItem[] {
  if (Array.isArray(data)) return data as RawPkulawItem[];
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as RawPkulawItem[];
    if (Array.isArray(obj.results)) return obj.results as RawPkulawItem[];
    if (typeof obj.text === 'string' && obj.text.trim()) {
      return [{ title: '法规检索结果', excerpt: obj.text.trim(), effectiveStatus: 'EFFECTIVE' }];
    }
  }
  return [];
}

/**
 * 905 北大法宝 MCP 权威法规/类案/行政处罚检索与 906 官方合规知识库降级服务
 */
export function createLegalAuthorityService(deps: {
  readonly invoker: PlatformConnectorInvokerPort;
  readonly kbFallback?: LegalOfficialKbFallbackPort;
  readonly creditQuery?: Pick<CreditQueryPort, 'getSpendableSummary'>;
}) {
  async function invokePkulaw(
    ctx: TenantContext,
    toolName: 'search_laws' | 'search_cases' | 'search_admin_penalties',
    kind: 'law' | 'case' | 'penalty',
    badgePrefix: '法' | '案' | '罚',
    args: Record<string, unknown>,
  ): Promise<LegalAuthoritySearchResult> {
    // 逾额预校验最前置：早于平台连接器凭据解析与外部 MCP 调用
    await assertLegalPrecheckCredits(deps.creditQuery, ctx, 1);

    const res = await deps.invoker.invoke<unknown>({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      traceId: ctx.traceId,
      connectorSlug: 'pkulaw_mcp',
      toolName,
      args,
      cacheTtlSeconds: 86_400,
      timeoutMs: 10_000,
    });

    if (res.ok) {
      const items = extractRawItems(res.data);
      const citations: VerifiedLegalCitation[] = [];
      let seq = 1;
      for (const item of items) {
        const effectiveStatus =
          item.effectiveStatus === 'REPEALED' ? 'REPEALED' : 'EFFECTIVE';
        // 法规仅保留现行有效条目，已废止法规直接静默过滤
        if (kind === 'law' && effectiveStatus !== 'EFFECTIVE') continue;
        citations.push({
          key: `${kind}_${seq}`,
          kind,
          badgeLabel: `${badgePrefix}:${seq}`,
          title: item.title?.trim() || '权威法规参考',
          authority: item.authority?.trim(),
          effectiveDate: item.effectiveDate?.trim(),
          effectiveStatus: kind === 'law' ? 'EFFECTIVE' : undefined,
          excerpt: (item.excerpt ?? item.content ?? '').trim().slice(0, 1800),
          sourceUrl: item.url?.trim(),
        });
        seq += 1;
      }
      return { citations, degraded: false, fallbackNotes: [], chargedPoints: res.chargedPoints ?? 0 };
    }

    // 上游未配置/熔断/超时：无缝降级至 906 官方合规知识库
    const fallbackNotes: string[] = [];
    if (deps.kbFallback) {
      const query = String(args.query ?? '');
      const kbHits = await deps.kbFallback
        .searchComplianceRedlines({ tenantId: ctx.tenantId, query, limit: 4 })
        .catch(() => []);
      for (const hit of kbHits) {
        fallbackNotes.push(`${hit.title}：${hit.content.slice(0, 300)}`);
      }
    }
    return { citations: [], degraded: true, fallbackNotes, chargedPoints: 0 };
  }

  return {
    searchLaws(ctx: TenantContext, query: string, limit = 5) {
      return invokePkulaw(ctx, 'search_laws', 'law', '法', { query, limit });
    },
    searchCases(ctx: TenantContext, query: string, city?: string, limit = 3) {
      return invokePkulaw(ctx, 'search_cases', 'case', '案', { query, city: city ?? '', limit });
    },
    searchAdminPenalties(ctx: TenantContext, query: string, limit = 3) {
      return invokePkulaw(ctx, 'search_admin_penalties', 'penalty', '罚', { query, limit });
    },
  };
}

export type LegalAuthorityService = ReturnType<typeof createLegalAuthorityService>;
