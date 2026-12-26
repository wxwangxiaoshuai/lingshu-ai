import { geoProbeRepository, storeRepository, type TenantTx } from '@lingshu/db';
import { matchRealtimeGeoAnswer } from '@lingshu/core-domains/geo';
import {
  A2UI_PROTOCOL_VERSION,
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_PLATFORM_LABELS,
  IdFactory,
  isSafeExternalHttpUrl,
  type A2UIV1Message,
  type ContentIntelPlatform,
  type FileId,
  type GeoRealtimeEngineResult,
  type PublicContentIntelItem,
  type TenantId,
} from '@lingshu/shared';

const GEO_ENGINE_LABELS: Readonly<Record<'DOUBAO' | 'DEEPSEEK' | 'YUANBAO', string>> = {
  DOUBAO: '豆包',
  DEEPSEEK: 'DeepSeek',
  YUANBAO: '腾讯元宝',
};

function toNullableInt(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : null;
}

/** 构造 content.search 终态受信任 A2UI 业务卡（public_content_intel_card） */
export function buildWssPublicContentIntelCardMessage(
  argsJson: Record<string, unknown> | null,
  parsedOut: Record<string, unknown>,
): A2UIV1Message {
  const rawPlatform = String(parsedOut['platform'] ?? argsJson?.['platform'] ?? 'douyin');
  const platform: ContentIntelPlatform = (CONTENT_INTEL_PLATFORMS as readonly string[]).includes(rawPlatform)
    ? (rawPlatform as ContentIntelPlatform)
    : 'douyin';
  const keyword = String(parsedOut['keyword'] ?? argsJson?.['keyword'] ?? '爆款').slice(0, 120);
  const accountLabel =
    typeof argsJson?.['accountLabel'] === 'string' ? argsJson['accountLabel'].slice(0, 80) : undefined;
  const otherOnlinePlatforms = Array.isArray(argsJson?.['otherOnlinePlatforms'])
    ? (argsJson['otherOnlinePlatforms'].filter((p): p is ContentIntelPlatform =>
        typeof p === 'string' && (CONTENT_INTEL_PLATFORMS as readonly string[]).includes(p),
      )).slice(0, 3)
    : undefined;

  const rawItems = Array.isArray(parsedOut['items']) ? parsedOut['items'] : [];
  const items: PublicContentIntelItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const url = String(obj['url'] ?? '');
    if (!isSafeExternalHttpUrl(url)) continue;
    items.push({
      workId: String(obj['workId'] ?? `w_${items.length + 1}`).slice(0, 128),
      title: String(obj['title'] ?? '站内爆款').slice(0, 200),
      url,
      authorName: String(obj['authorName'] ?? '站内作者').slice(0, 80),
      ...(typeof obj['authorProfileUrl'] === 'string' && isSafeExternalHttpUrl(obj['authorProfileUrl'])
        ? { authorProfileUrl: obj['authorProfileUrl'] }
        : {}),
      ...(typeof obj['publishedAtIso'] === 'string' && obj['publishedAtIso']
        ? { publishedAtLabel: obj['publishedAtIso'].slice(0, 10) }
        : {}),
      likes: toNullableInt(obj['likes']),
      collects: toNullableInt(obj['collects']),
      comments: toNullableInt(obj['comments']),
      plays: toNullableInt(obj['plays']),
    });
    if (items.length >= 12) break;
  }

  const degradedNotice =
    typeof parsedOut['degradedNotice'] === 'string' ? parsedOut['degradedNotice'].slice(0, 300) : undefined;

  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      rootComponentId: 'public_content_intel_root',
      components: [
        {
          id: 'public_content_intel_root',
          component: 'public_content_intel_card',
          props: {
            mode: parsedOut['riskCircuitOpen'] === true ? 'UNAVAILABLE' : 'DESKTOP_VERIFIED',
            keyword,
            platform,
            platformLabel: DESKTOP_PLATFORM_LABELS[platform],
            ...(accountLabel ? { accountLabel } : {}),
            items,
            ...(otherOnlinePlatforms?.length ? { otherOnlinePlatforms } : {}),
            ...(degradedNotice ? { degradedNotice } : {}),
          },
        },
      ],
    },
  };
}

/** 构造 geo.probe.batch 终态受信任 A2UI 业务卡（geo_realtime_probe_card，经 934 纯函数计算提及与竞品） */
export async function buildWssGeoRealtimeProbeCardMessage(
  tx: TenantTx,
  tenantId: TenantId,
  argsJson: Record<string, unknown> | null,
  parsedOut: Record<string, unknown>,
  verifiedFileIds: ReadonlySet<string>,
): Promise<A2UIV1Message> {
  const keyword = String(parsedOut['keyword'] ?? argsJson?.['keyword'] ?? 'AI 搜店实测').slice(0, 120);
  const [stores, keywords] = await Promise.all([
    storeRepository.listActiveByTenant(tx, tenantId),
    geoProbeRepository.listKeywords(tx, tenantId, { status: 'ACTIVE' }),
  ]);
  const storeNames = stores.map((s) => s.name);
  const configuredCompetitors = Array.from(
    new Set(
      keywords.flatMap((k) => (Array.isArray(k.competitorNames) ? k.competitorNames : [])),
    ),
  );

  const rawItems = Array.isArray(parsedOut['items']) ? parsedOut['items'] : [];
  const results: GeoRealtimeEngineResult[] = [];
  for (const entry of rawItems.slice(0, 3)) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const engine = obj['engine'];
    if (engine !== 'DOUBAO' && engine !== 'DEEPSEEK' && engine !== 'YUANBAO') continue;
    const errorZh = typeof obj['errorZh'] === 'string' && obj['errorZh'] ? obj['errorZh'].slice(0, 200) : undefined;
    const answerSummary = String(obj['answerSummary'] ?? '').slice(0, 2000);
    const matched = errorZh
      ? { brandMentioned: false, matchedCompetitors: [] }
      : matchRealtimeGeoAnswer({ answerSummary, storeNames, configuredCompetitors });
    const rawFileId = typeof obj['evidenceFileId'] === 'string' ? obj['evidenceFileId'] : undefined;
    const safeFileId = rawFileId && verifiedFileIds.has(rawFileId) ? (rawFileId as FileId) : undefined;
    const citedDomains = Array.isArray(obj['citedDomains'])
      ? obj['citedDomains'].filter((d): d is string => typeof d === 'string').slice(0, 12)
      : [];

    results.push({
      engine,
      engineLabel: GEO_ENGINE_LABELS[engine],
      status: errorZh ? 'FAILED' : matched.brandMentioned ? 'MENTIONED' : 'NOT_MENTIONED',
      answerSummary,
      competitorNames: [...matched.matchedCompetitors],
      citedDomains,
      ...(safeFileId ? { evidenceFileId: safeFileId } : {}),
      ...(errorZh ? { errorMessage: errorZh } : {}),
    });
  }

  return {
    version: A2UI_PROTOCOL_VERSION,
    updateComponents: {
      surfaceId: IdFactory.surface(),
      rootComponentId: 'geo_realtime_probe_root',
      components: [
        {
          id: 'geo_realtime_probe_root',
          component: 'geo_realtime_probe_card',
          props: {
            mode: 'VERIFIED',
            keyword,
            results,
          },
        },
      ],
    },
  };
}
