import type { FastifyInstance } from 'fastify';
import type { Logger, PlanCode, SubscriptionStatus, TenantId } from '@lingshu/shared';
import {
  subscriptionRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  createGeoAnchorService,
  createGeoBusinessProfileReader,
  createGeoProbeService,
  createGeoSyndicateService,
  type GeoAssetIntegrationPort,
  type GeoCloudSearchPort,
  type WebSearchProviderPort,
  type GeoComplianceCheckPort,
  type GeoContentRewriterPort,
  type GeoCreditDeductPort,
  type GeoCreditPrecheckPort,
  type GeoDesktopDispatchPort,
  type GeoInfoCardServicePort,
  type GeoJobEnqueuePort,
  type GeoPublicCachePort,
  type GeoSubscriptionReaderPort,
} from '@lingshu/core-domains/geo';
import {
  createLeadAttributionRuleSyncService,
  type LeadAttributionQueryPort,
} from '@lingshu/core-domains/lead';
import type { RedisHandle } from '@lingshu/redis';
import { createGeoPublicCacheAdapter } from './geo-public-cache.adapter.js';
import { buildGeoPublicSsrApp } from './public-ssr.routes.js';

type RedisClient = RedisHandle['client'];

export interface GeoModuleDeps {
  readonly db: LingShuDb;
  readonly redis: RedisClient;
  readonly logger: Logger;
  readonly publicBaseUrl: string;
  readonly leadApiBaseUrl: string;
  readonly leadAttributionQueryPort?: LeadAttributionQueryPort;
  readonly complianceCheck: GeoComplianceCheckPort;
  readonly creditPrecheck?: GeoCreditPrecheckPort;
  readonly creditDeduct?: GeoCreditDeductPort;
  readonly cloudSearch?: GeoCloudSearchPort;
  readonly poiSearch?: WebSearchProviderPort;
  readonly desktopDispatch?: GeoDesktopDispatchPort;
  readonly jobEnqueue?: GeoJobEnqueuePort;
  readonly contentRewriter?: GeoContentRewriterPort;
  readonly infoCardService?: GeoInfoCardServicePort;
  readonly fileQueryPort?: FileQueryPort;
  readonly assetPort?: GeoAssetIntegrationPort;
  readonly trustProxy?: boolean | string[] | ((address: string, hop: number) => boolean);
}

export interface GeoModule {
  readonly publicCache: GeoPublicCachePort;
  readonly probeService: ReturnType<typeof createGeoProbeService>;
  readonly anchorService: ReturnType<typeof createGeoAnchorService>;
  readonly syndicateService: ReturnType<typeof createGeoSyndicateService>;
  readonly profileReader: ReturnType<typeof createGeoBusinessProfileReader>;
  readonly publicSsrApp: FastifyInstance;
}

/** 装配 GEO 三明治获客完整后端模块（供主 API 与独立公开 SSR 端口共用） */
export function createGeoModule(deps: GeoModuleDeps): GeoModule {
  const publicCache = createGeoPublicCacheAdapter(deps.redis);
  const profileReader = createGeoBusinessProfileReader(deps.db);
  const subscriptionReader: GeoSubscriptionReaderPort = {
    async getTenantSubscriptionSnapshot(tenantId: TenantId) {
      const sub = await withTenantTransaction(deps.db, tenantId, (tx) =>
        subscriptionRepository.findByTenant(tx, tenantId),
      );
      if (!sub) {
        return {
          planCode: 'TRIAL' as PlanCode,
          status: 'TRIAL' as SubscriptionStatus,
          gracePeriodEnd: null,
        };
      }
      return {
        planCode: sub.planCode as PlanCode,
        status: sub.status as SubscriptionStatus,
        gracePeriodEnd: sub.gracePeriodEnd ?? null,
      };
    },
  };

  const leadAttributionRuleSync = createLeadAttributionRuleSyncService();
  const probeService = createGeoProbeService({
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    creditPrecheck: deps.creditPrecheck,
    creditDeduct: deps.creditDeduct,
    cloudSearch: deps.cloudSearch,
    profileReader,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
  });
  const anchorService = createGeoAnchorService({
    profileReader,
    db: deps.db,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    publicCache,
    assetPort: deps.assetPort,
  });
  const syndicateService = createGeoSyndicateService({
    db: deps.db,
    publicBaseUrl: deps.publicBaseUrl,
    subscriptionReader,
    complianceCheck: deps.complianceCheck,
    creditPrecheck: deps.creditPrecheck,
    desktopDispatch: deps.desktopDispatch,
    jobEnqueue: deps.jobEnqueue,
    contentRewriter: deps.contentRewriter,
    infoCardService: deps.infoCardService,
    profileReader,
    poiSearch: deps.poiSearch,
    fileQueryPort: deps.fileQueryPort,
    leadAttributionQuery: deps.leadAttributionQueryPort,
    leadAttributionRuleSync,
  });
  const publicSsrApp = buildGeoPublicSsrApp({
    db: deps.db,
    redis: deps.redis,
    logger: deps.logger,
    publicBaseUrl: deps.publicBaseUrl,
    leadApiBaseUrl: deps.leadApiBaseUrl,
    publicCache,
    trustProxy: deps.trustProxy,
  });

  return {
    publicCache,
    probeService,
    anchorService,
    syndicateService,
    profileReader,
    publicSsrApp,
  };
}
