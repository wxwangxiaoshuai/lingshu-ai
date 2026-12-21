import { createHash } from 'node:crypto';
import type { GeoAnchorPageId, StoreId } from '@lingshu/shared';

export type DesktopProbeTerminalClass =
  | 'SUCCEEDED'
  | 'FAILED_NOT_DISPATCHED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'FAILED_AFTER_DISPATCH'
  | 'RECONCILE_REQUIRED';

const REFUNDABLE_TERMINAL_ERROR_CODES = new Set<string>([
  'NOT_DISPATCHED',
  'EXPIRED',
  'CANCELLED',
  'OFFLINE_EXPIRED',
  'DEVICE_UNBOUND',
  'USER_CANCELLED',
]);

/** 判断单条探针结果是否属于「未发出失败」（仅全 3 引擎均未发出失败时退还 1 词次） */
export function isRefundableUnissuedFailure(row: {
  readonly status: string;
  readonly errorCode: string | null;
}): boolean {
  if (row.status === 'CANCELLED') return true;
  if (row.status === 'FAILED' && REFUNDABLE_TERMINAL_ERROR_CODES.has(row.errorCode ?? '')) {
    return true;
  }
  return false;
}

/** 将 935 终态分类映射为 geo_probe_results 的 status + errorCode */
export function mapTerminalClassToResultPatch(terminalClass: DesktopProbeTerminalClass): {
  readonly status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED';
  readonly errorCode: string | null;
} {
  switch (terminalClass) {
    case 'SUCCEEDED':
      return { status: 'SUCCEEDED', errorCode: null };
    case 'FAILED_NOT_DISPATCHED':
      return { status: 'FAILED', errorCode: 'NOT_DISPATCHED' };
    case 'EXPIRED':
      return { status: 'FAILED', errorCode: 'EXPIRED' };
    case 'CANCELLED':
      return { status: 'CANCELLED', errorCode: 'CANCELLED' };
    case 'RECONCILE_REQUIRED':
      return { status: 'FAILED', errorCode: 'RECONCILE_REQUIRED' };
    case 'FAILED_AFTER_DISPATCH':
    default:
      return { status: 'FAILED', errorCode: 'FAILED_AFTER_DISPATCH' };
  }
}

/** 计算幂等入参确定性指纹（防同 idempotencyKey 异参提交返回 409） */
export function computeProbeRequestFingerprint(input: {
  readonly probeMode: string;
  readonly keywordIds: readonly string[];
}): string {
  const canonical = JSON.stringify({
    probeMode: input.probeMode,
    keywordIds: [...input.keywordIds].sort(),
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export interface DowngradeStoreCandidate {
  readonly anchorPageId: GeoAnchorPageId;
  readonly storeId: StoreId | null;
  readonly leads30d: number;
  readonly crawlerHits30d: number;
  readonly createdAtMs: number;
}

/**
 * PRO → LITE 7 天宽限期超时自动选店纯函数：
 * 按近 30 天 944 归因线索数降序优先，同分按近 30 天滑动窗口爬虫抓取量降序次之，再按创建时间升序稳定兜底。
 */
export function selectRetainedStoreOnDowngrade(
  candidates: readonly DowngradeStoreCandidate[],
): DowngradeStoreCandidate | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort(
    (a, b) =>
      b.leads30d - a.leads30d ||
      b.crawlerHits30d - a.crawlerHits30d ||
      a.createdAtMs - b.createdAtMs,
  );
  return sorted[0] ?? null;
}

export interface AnonymizedCitationSample {
  readonly industryCode: string;
  readonly subIndustryCode?: string | null;
  readonly engine: string;
  readonly brandRank: number | null;
  readonly citedDomains: readonly string[];
}

export interface AggregatedSourceGraphEntry {
  readonly industryCode: string;
  readonly subIndustryCode: string;
  readonly engine: string;
  readonly citedDomain: string;
  readonly contentFormTag: string;
  readonly citationCount: number;
  /** 整数微权分（×10000，无浮点误差） */
  readonly weightedRankScore: number;
}

/** 933：流式增量信源权重图谱累加器（供游标分页零 OOM 聚合，同时写入一级大类聚合行 '' 与细分赛道行） */
export function createSourceGraphAccumulator(): {
  addBatch(samples: readonly AnonymizedCitationSample[]): void;
  finalize(): AggregatedSourceGraphEntry[];
} {
  const buckets = new Map<
    string,
    {
      industryCode: string;
      subIndustryCode: string;
      engine: string;
      citedDomain: string;
      contentFormTag: string;
      citationCount: number;
      weightedRankScore: number;
    }
  >();

  const accumulate = (
    industryCode: string,
    subIndustryCode: string,
    engine: string,
    domain: string,
    contentFormTag: string,
    rankWeight: number,
  ) => {
    const key = `${industryCode}|${subIndustryCode}|${engine}|${domain}|${contentFormTag}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.citationCount += 1;
      existing.weightedRankScore += rankWeight;
    } else {
      buckets.set(key, {
        industryCode,
        subIndustryCode,
        engine,
        citedDomain: domain,
        contentFormTag,
        citationCount: 1,
        weightedRankScore: rankWeight,
      });
    }
  };

  return {
    addBatch(samples) {
      for (const s of samples) {
        const rankWeight =
          s.brandRank && s.brandRank >= 1 ? Math.max(10_000, Math.trunc(100_000 / s.brandRank)) : 20_000;
        const subCode = s.subIndustryCode?.trim() || '';
        for (const rawDomain of s.citedDomains) {
          const domain = rawDomain.trim().toLowerCase();
          if (!domain || domain.length > 120) continue;
          const contentFormTag = inferContentFormTag(domain);
          // 1. 始终写入一级大类聚合行（subIndustryCode = ''）
          accumulate(s.industryCode, '', s.engine, domain, contentFormTag, rankWeight);
          // 2. 若具备二级细分赛道，同步写入细分赛道行
          if (subCode) {
            accumulate(s.industryCode, subCode, s.engine, domain, contentFormTag, rankWeight);
          }
        }
      }
    },
    finalize() {
      return Array.from(buckets.values()).sort((a, b) => b.weightedRankScore - a.weightedRankScore);
    },
  };
}

/** 每日 30/90 天滑动窗口脱敏信源权重图谱纯函数聚合（零租户隐私、零浮点） */
export function aggregateAnonymizedSourceGraph(
  samples: readonly AnonymizedCitationSample[],
): AggregatedSourceGraphEntry[] {
  const acc = createSourceGraphAccumulator();
  acc.addBatch(samples);
  return acc.finalize();
}

function inferContentFormTag(domain: string): string {
  if (domain.includes('zhihu.com')) return 'QA_DEEP_ARTICLE';
  if (domain.includes('baijiahao.baidu.com') || domain.includes('baidu.com')) return 'NEWS_EXPLAINER';
  if (domain.includes('mp.weixin.qq.com')) return 'OFFICIAL_ARTICLE';
  if (domain.includes('dianping.com') || domain.includes('amap.com')) return 'LOCAL_POI';
  return 'WEB_AUTHORITY';
}
