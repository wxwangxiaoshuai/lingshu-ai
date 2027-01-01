import {
  createGeoAnchorService,
  createGeoBusinessProfileReader,
  createGeoComplianceAdapter,
  createGeoCreditDeductAdapter,
  createGeoCreditPrecheckAdapter,
  createGeoDesktopDispatchAdapter,
  createGeoMeteringCreditAdapter,
  createGeoProbeService,
  createGeoSyndicateService,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import { createLeadAttributionRuleSyncService } from '@lingshu/core-domains/lead';
import { subscriptionRepository, withTenantTransaction } from '@lingshu/db';
import { RedisKeys } from '@lingshu/shared';
import type { BuildAgentWorkerAppOptions } from '../worker-app.js';
import type { WorkerBaseContext } from './infra-and-org.wiring.js';

/** 装配 GEO 域服务与 sys_geo 能力包依赖 */
export function wireGeoDomain(opts: BuildAgentWorkerAppOptions, base: WorkerBaseContext) {
  const { dbHandle, redisHandle, logger, complianceGuard, desktopHandsGateway, assetDistribution } = base;

  const geoSubscriptionReader: GeoSubscriptionReaderPort = {
    async getTenantSubscriptionSnapshot(tenantId) {
      const sub = await withTenantTransaction(dbHandle.db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      if (!sub) {
        return { planCode: 'TRIAL' as const, status: 'TRIAL' as const, gracePeriodEnd: null };
      }
      return {
        planCode: sub.planCode as import('@lingshu/shared').PlanCode,
        status: sub.status as import('@lingshu/shared').SubscriptionStatus,
        gracePeriodEnd: sub.gracePeriodEnd ?? null,
      };
    },
  };

  const geoPublicCache: GeoPublicCachePort = {
    async invalidateAnchorSlug(tenantSlug, storeSlug) {
      await redisHandle.client.del(
        RedisKeys.geoSsrPage(tenantSlug, storeSlug),
        RedisKeys.geoLlmsTxt(tenantSlug, storeSlug),
      );
    },
    async bumpIndexVersion() {
      return redisHandle.client.incr(RedisKeys.geoIndexVersion());
    },
    async recordCrawlerHit(anchorPageId, dayKey) {
      await redisHandle.client.hincrby(RedisKeys.geoCrawlerHitsDay(dayKey), anchorPageId, 1);
    },
  };

  const geoComplianceCheck = createGeoComplianceAdapter(complianceGuard);
  const geoCreditPrecheck = createGeoCreditPrecheckAdapter(base.creditQueryPort);
  const geoDesktopDispatch = createGeoDesktopDispatchAdapter({
    db: dbHandle.db,
    redis: redisHandle.client,
    handsGateway: desktopHandsGateway,
  });
  const geoProfileReader = createGeoBusinessProfileReader(dbHandle.db);

  const geoCloudSearch = base.webSearchProvider
    ? {
        async searchPublicAnswers(query: string) {
          const res = await base.webSearchProvider!.search({ query, limit: 5 });
          const citedUrls = res.items.map((h) => {
            let domain = '';
            try {
              domain = new URL(h.url).hostname.replace(/^www\./, '');
            } catch {
              domain = 'web';
            }
            return { title: h.title, url: h.url, domain };
          });
          const citedDomains = Array.from(new Set(citedUrls.map((u) => u.domain)));
          const answerSummary =
            res.items
              .slice(0, 3)
              .map((h) => `${h.title}：${h.snippet}`)
              .join('\n') || `围绕「${query}」暂未检索到高权重公开结果。`;
          return { answerSummary, citedDomains, citedUrls };
        },
      }
    : undefined;

  const geoProbeService = createGeoProbeService({
    db: dbHandle.db,
    publicBaseUrl: base.geoPublicBaseUrl,
    subscriptionReader: geoSubscriptionReader,
    creditPrecheck: geoCreditPrecheck,
    cloudSearch: geoCloudSearch,
    creditDeduct:
      opts.pricingService && opts.meteringService
        ? createGeoMeteringCreditAdapter({
            pricingService: opts.pricingService,
            meteringService: opts.meteringService,
          })
        : opts.creditService
          ? createGeoCreditDeductAdapter(opts.creditService)
          : undefined,
    profileReader: geoProfileReader,
    desktopDispatch: geoDesktopDispatch,
    logger,
  });

  const geoAnchorService = createGeoAnchorService({
    profileReader: geoProfileReader,
    db: dbHandle.db,
    subscriptionReader: geoSubscriptionReader,
    complianceCheck: geoComplianceCheck,
    publicCache: geoPublicCache,
    assetPort: {
      async registerOrReleaseReference(ctx, input) {
        await assetDistribution.registerOrReleaseAssetReference(ctx.tenantId, ctx, input);
      },
      async syncReferencesInTx(tx, ctx, items, options) {
        await assetDistribution.syncAssetReferencesInTx(tx, ctx.tenantId, ctx, items, options);
      },
      async recordUsage(ctx, input) {
        await assetDistribution.recordAssetUsage(ctx.tenantId, ctx, { ...input, parentIds: [] });
      },
    },
  });

  const geoSyndicateService = createGeoSyndicateService({
    profileReader: geoProfileReader,
    db: dbHandle.db,
    subscriptionReader: geoSubscriptionReader,
    complianceCheck: geoComplianceCheck,
    creditPrecheck: geoCreditPrecheck,
    desktopDispatch: geoDesktopDispatch,
    poiSearch: base.webSearchProvider ?? undefined,
    leadAttributionQuery: base.leadAttributionQueryPort,
    leadAttributionRuleSync: createLeadAttributionRuleSyncService(),
  });

  return {
    geoComplianceCheck,
    geoPackDeps: {
      publicBaseUrl: base.geoPublicBaseUrl,
      probeService: geoProbeService,
      anchorService: geoAnchorService,
      syndicateService: geoSyndicateService,
    },
  };
}
