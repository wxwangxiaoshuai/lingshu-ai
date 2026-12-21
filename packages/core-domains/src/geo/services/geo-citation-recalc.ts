import type { GeoAnchorPageId, GeoSyndicateContentId, TenantId } from '@lingshu/shared';
import { geoProbeRepository, geoRepository, type TenantTx } from '@lingshu/db';
import {
  extractCanonicalContentKey,
  normalizeAnchorPublicUrlKey,
} from '../domain/geo-citation-matcher.js';
import { buildPublicAnchorUrl } from '../domain/geo-slug.js';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60_000;

/**
 * 933：租户内探针引用命中幂等重算赋值（INV-05 / TC-08）
 * - 基于本租户近 30 天内所有 SUCCEEDED 探针结果，按 (probe_result_id) 去重幂等重算赋值
 * - 彻底杜绝重复回调或乱序补标导致的 ai_cited_count 累加漂移
 * - 同步更新 geo_syndicate_contents 与 geo_anchor_pages（名片页直接引用统计，FR-10）
 */
export async function recalculateTenantCitationStats(
  tx: TenantTx,
  tenantId: TenantId,
  publicBaseUrl: string,
  options?: {
    readonly canonicalKeysFilter?: readonly string[];
    readonly includeAnchors?: boolean;
  },
): Promise<{ readonly updatedContents: number; readonly updatedAnchors: number }> {
  const since = new Date(Date.now() - THIRTY_DAYS_MS);
  const probes = await geoProbeRepository.listRecentSucceededProbeResultsForCitationMatch(
    tx,
    tenantId,
    since,
  );

  // 为每个 canonicalKey / anchorUrlKey 聚合去重后的 probeId 集合、引擎集合、最新引用时间
  const contentStats = new Map<
    string,
    { probeIds: Set<string>; engines: Set<string>; lastCitedAt: Date | null }
  >();
  const anchorStats = new Map<
    string,
    { probeIds: Set<string>; lastCitedAt: Date | null }
  >();

  for (const p of probes) {
    const seenContentKeysInProbe = new Set<string>();
    const seenAnchorKeysInProbe = new Set<string>();
    for (const item of p.citedUrlsJson) {
      const cKey = extractCanonicalContentKey(item.url);
      if (cKey && !seenContentKeysInProbe.has(cKey)) {
        seenContentKeysInProbe.add(cKey);
        const bucket = contentStats.get(cKey) ?? {
          probeIds: new Set<string>(),
          engines: new Set<string>(),
          lastCitedAt: null,
        };
        bucket.probeIds.add(p.id);
        bucket.engines.add(p.engine);
        if (!bucket.lastCitedAt || p.createdAt.getTime() > bucket.lastCitedAt.getTime()) {
          bucket.lastCitedAt = p.createdAt;
        }
        contentStats.set(cKey, bucket);
      }

      const aKey = normalizeAnchorPublicUrlKey(item.url);
      if (aKey && !seenAnchorKeysInProbe.has(aKey)) {
        seenAnchorKeysInProbe.add(aKey);
        const bucket = anchorStats.get(aKey) ?? {
          probeIds: new Set<string>(),
          lastCitedAt: null,
        };
        bucket.probeIds.add(p.id);
        if (!bucket.lastCitedAt || p.createdAt.getTime() > bucket.lastCitedAt.getTime()) {
          bucket.lastCitedAt = p.createdAt;
        }
        anchorStats.set(aKey, bucket);
      }
    }
  }

  let updatedContents = 0;
  const targetKeys = options?.canonicalKeysFilter
    ? [...new Set(options.canonicalKeysFilter)]
    : Array.from(contentStats.keys());

  if (targetKeys.length > 0) {
    const matchedContents = await geoRepository.listSyndicateContentsByCanonicalKeys(
      tx,
      tenantId,
      targetKeys,
    );
    for (const c of matchedContents) {
      if (!c.canonicalContentKey) continue;
      const stat = contentStats.get(c.canonicalContentKey);
      const nextCount = stat ? stat.probeIds.size : 0;
      const nextEngines = stat ? Array.from(stat.engines).sort() : [];
      const nextLastCitedAt = stat?.lastCitedAt ?? null;
      await geoRepository.updateSyndicateCitationStats(
        tx,
        tenantId,
        c.id as GeoSyndicateContentId,
        {
          aiCitedCount: nextCount,
          citedEnginesJson: nextEngines,
          lastCitedAt: nextLastCitedAt,
        },
      );
      updatedContents += 1;
    }
  }

  let updatedAnchors = 0;
  if (options?.includeAnchors !== false && anchorStats.size > 0) {
    const pages = await geoRepository.listAnchorPages(tx, tenantId);
    for (const page of pages) {
      const publicUrl = buildPublicAnchorUrl(publicBaseUrl, page.tenantSlug, page.storeSlug);
      const aKey = normalizeAnchorPublicUrlKey(publicUrl);
      if (!aKey) continue;
      const stat = anchorStats.get(aKey);
      if (!stat) continue;
      await geoRepository.updateAnchorCitationStats(tx, tenantId, page.id as GeoAnchorPageId, {
        aiCitedCount: stat.probeIds.size,
        lastCitedAt: stat.lastCitedAt,
      });
      updatedAnchors += 1;
    }
  }

  return { updatedContents, updatedAnchors };
}
