import Fastify, { type FastifyInstance } from 'fastify';
import {
  RedisKeys,
  TENANT_INDUSTRIES,
  isValidSubIndustry,
  normalizeLegacyGeoIndustryCode,
  type GeoAnchorPageId,
  type GeoTemplateCode,
  type Logger,
  type TenantIndustry,
} from '@lingshu/shared';
import {
  geoPublicRepository,
  withPlatformAdminTransaction,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildPublicAnchorUrl,
  formatShanghaiDay,
  isKnownSearchOrAiCrawler,
  renderPublicAnchorHtml,
  renderPublicNotice,
  renderPublicDirectoryHtml,
  renderPublicLlmsTxt,
  renderPublicSitemapXml,
  type GeoPublicCachePort,
} from '@lingshu/core-domains/geo';
import type { RedisHandle } from '@lingshu/redis';

type RedisClient = RedisHandle['client'];

const SSR_CACHE_TTL_SEC = 2;
const GONE_HTML = renderPublicNotice(410);
const MISSING_HTML = renderPublicNotice(404);
const GONE_TEXT = 'This page is no longer available.\n';

export interface BuildGeoPublicSsrAppDeps {
  readonly db: LingShuDb;
  readonly redis: RedisClient;
  readonly logger: Logger;
  readonly publicBaseUrl: string;
  readonly leadApiBaseUrl: string;
  readonly publicCache: GeoPublicCachePort;
  /** 902 R-10：透传受控 trustProxy，确保经 Nginx 反代后 req.ip 为真实客户端 IP */
  readonly trustProxy?: boolean | string[] | ((address: string, hop: number) => boolean);
}

/**
 * 构建独立公开托管 SSR Fastify 实例（监听 GEO_PUBLIC_PORT，全环境无 /p/ 前缀）
 */
export function buildGeoPublicSsrApp(deps: BuildGeoPublicSsrAppDeps): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: deps.trustProxy ?? false });

  async function readIndexVersion(): Promise<string> {
    return (await deps.redis.get(RedisKeys.geoIndexVersion())) ?? '0';
  }

  app.get('/robots.txt', async (_req, reply) => {
    const base = deps.publicBaseUrl.replace(/\/+$/, '');
    const body = `User-agent: *\nAllow: /\nSitemap: ${base}/sitemap.xml\n`;
    return reply.type('text/plain; charset=utf-8').send(body);
  });

  app.get('/sitemap.xml', async (_req, reply) => {
    const ver = await readIndexVersion();
    const cacheKey = RedisKeys.geoSitemapCache(ver);
    const cached = await deps.redis.get(cacheKey);
    if (cached) return reply.type('application/xml; charset=utf-8').send(cached);

    const pages = await withPlatformAdminTransaction(deps.db, (ptx) =>
      geoPublicRepository.listIndexableAnchorPagesPlatform(ptx, { limit: 50_000 }),
    );
    const xml = renderPublicSitemapXml(deps.publicBaseUrl, pages);
    await deps.redis.set(cacheKey, xml, 'EX', SSR_CACHE_TTL_SEC);
    return reply.type('application/xml; charset=utf-8').send(xml);
  });

  // 根路径是名录入口，避免被空商家路径匹配。
  app.get('/', async (_, reply) => reply.redirect('/directory'));

  app.get('/directory', async (req, reply) => {
    const q = (req.query ?? {}) as { city?: string; industry?: string; subIndustry?: string; page?: string };
    const city = typeof q.city === 'string' && q.city.trim() ? q.city.trim().slice(0, 32) : undefined;
    const rawIndustry = typeof q.industry === 'string' && q.industry.trim() ? q.industry.trim() : undefined;
    const rawSub = typeof q.subIndustry === 'string' && q.subIndustry.trim() ? q.subIndustry.trim() : undefined;

    let industryCode: TenantIndustry | undefined;
    let subIndustryCode: string | undefined;
    if (rawIndustry) {
      if ((TENANT_INDUSTRIES as readonly string[]).includes(rawIndustry)) {
        industryCode = rawIndustry as TenantIndustry;
        if (rawSub && isValidSubIndustry(industryCode, rawSub)) {
          subIndustryCode = rawSub;
        }
      } else {
        const norm = normalizeLegacyGeoIndustryCode(rawIndustry);
        industryCode = norm.industry;
        subIndustryCode = norm.subIndustry ?? undefined;
      }
    }

    const parsedPage = Number.parseInt(q.page ?? '1', 10);
    const page = Number.isFinite(parsedPage) ? Math.min(100, Math.max(1, parsedPage)) : 1;
    const limit = 50;
    const offset = (page - 1) * limit;

    // 防止随机查询参数放大 Redis 内存：仅对无自由文本 city 筛选且 page <= 5 的规范组合启用 Redis 缓存
    const cacheable = !city && page <= 5;
    const ver = cacheable ? await readIndexVersion() : '0';
    const cacheKey = cacheable
      ? RedisKeys.geoDirectoryCache(ver, `${industryCode ?? 'all'}:${subIndustryCode ?? 'all'}:${page}`)
      : null;
    if (cacheKey) {
      const cached = await deps.redis.get(cacheKey);
      if (cached) return reply.type('text/html; charset=utf-8').send(cached);
    }

    const rows = await withPlatformAdminTransaction(deps.db, (ptx) =>
      geoPublicRepository.listIndexableAnchorPagesPlatform(ptx, {
        city,
        industryCode,
        subIndustryCode,
        limit: limit + 1,
        offset,
      }),
    );
    const html = renderPublicDirectoryHtml(
      deps.publicBaseUrl,
      rows.slice(0, limit).map((r) => {
        const snap = r.publishedSnapshotJson ?? {};
        const displayName =
          (typeof snap.storeName === 'string' && snap.storeName.trim()) ||
          (typeof snap.brandName === 'string' && snap.brandName.trim()) ||
          r.tenantSlug;
        return {
          tenantSlug: r.tenantSlug,
          storeSlug: r.storeSlug,
          city: r.city,
          industryCode: r.industryCode,
          subIndustryCode: r.subIndustryCode,
          displayName,
          coverUrl: snap.coverUrl,
        };
      }),
      { city, industryCode, subIndustryCode, page, more: rows.length > limit },
    );
    if (cacheKey) {
      await deps.redis.set(cacheKey, html, 'EX', SSR_CACHE_TTL_SEC);
    }
    return reply.type('text/html; charset=utf-8').send(html);
  });

  async function serveAnchorPage(
    tenantSlug: string,
    storeSlug: string | null,
    asLlmsTxt: boolean,
    userAgent: string | undefined,
    reply: import('fastify').FastifyReply,
  ) {
    const startedAt=Date.now();
    const cacheKey = asLlmsTxt
      ? RedisKeys.geoLlmsTxt(tenantSlug, storeSlug)
      : RedisKeys.geoSsrPage(tenantSlug, storeSlug);

    const cachedRaw = await deps.redis.get(cacheKey);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as {
        statusCode: number;
        robotsHeader: string;
        body: string;
        anchorPageId?: string;
        redirectLocation?: string;
      };
      if (parsed.redirectLocation) {
        return reply.code(301).redirect(parsed.redirectLocation);
      }
      if (parsed.anchorPageId && isKnownSearchOrAiCrawler(userAgent)) {
        void deps.publicCache
          .recordCrawlerHit(parsed.anchorPageId as GeoAnchorPageId, formatShanghaiDay())
          .catch((err) => {
            deps.logger.warn({ err, anchorPageId: parsed.anchorPageId }, '记录缓存命中爬虫统计失败');
          });
      }
      return reply
        .code(parsed.statusCode)
        .header('X-Robots-Tag', parsed.robotsHeader)
        .type(asLlmsTxt ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8')
        .send(parsed.body);
    }

    // 严格先查活跃 geo_anchor_pages，未命中再查 geo_anchor_slug_redirects 返回 301
    const lookup = await withPlatformAdminTransaction(deps.db, async (ptx) => {
      const page = await geoPublicRepository.findPublicAnchorPageBySlugPlatform(ptx, tenantSlug, storeSlug);
      if (page) return { kind: 'PAGE' as const, page };
      const redirect = await geoPublicRepository.findPublicSlugRedirectPlatform(ptx, tenantSlug, storeSlug);
      if (redirect) return { kind: 'REDIRECT' as const, redirect };
      return { kind: 'NOT_FOUND' as const };
    });

    if (lookup.kind === 'NOT_FOUND') {
      return reply.code(404)
        .header('X-Robots-Tag', 'noindex, nofollow')
        .type(asLlmsTxt ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8')
        .send(asLlmsTxt ? 'Not found.' : MISSING_HTML);
    }
    if (lookup.kind === 'REDIRECT') {
      const baseLoc = buildPublicAnchorUrl(
        deps.publicBaseUrl,
        lookup.redirect.newTenantSlug,
        lookup.redirect.newStoreSlug,
      );
      const location = asLlmsTxt ? `${baseLoc}/llms.txt` : baseLoc;
      await deps.redis.set(
        cacheKey,
        JSON.stringify({ statusCode: 301, robotsHeader: 'noindex, nofollow', body: '', redirectLocation: location }),
        'EX',
        SSR_CACHE_TTL_SEC,
      );
      return reply.code(301).redirect(location);
    }

    const page = lookup.page;
    if (page.adminForceOffline) {
      const payload = {
        statusCode: 410,
        robotsHeader: 'noindex, nofollow',
        body: asLlmsTxt ? GONE_TEXT : GONE_HTML,
      };
      await deps.redis.set(cacheKey, JSON.stringify(payload), 'EX', SSR_CACHE_TTL_SEC);
      return reply
        .code(410)
        .header('X-Robots-Tag', 'noindex, nofollow')
        .type(asLlmsTxt ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8')
        .send(payload.body);
    }

    if (isKnownSearchOrAiCrawler(userAgent)) {
      void deps.publicCache.recordCrawlerHit(page.id, formatShanghaiDay()).catch((err) => {
        deps.logger.warn({ err, anchorPageId: page.id }, '记录公开页爬虫统计失败');
      });
    }

    const isIndexable = page.indexState === 'INDEXABLE';
    const robotsMeta = isIndexable ? 'index,follow' : 'noindex,nofollow';
    const robotsHeader = isIndexable ? 'index, follow' : 'noindex, nofollow';
    const snapshot = page.publishedSnapshotJson ?? {};
    const body = asLlmsTxt
      ? renderPublicLlmsTxt({
          publicBaseUrl: deps.publicBaseUrl,
          tenantSlug: page.tenantSlug,
          storeSlug: page.storeSlug,
          snapshot,
        })
      : renderPublicAnchorHtml({
          anchorPageId: page.id,
          publicBaseUrl: deps.publicBaseUrl,
          tenantSlug: page.tenantSlug,
          storeSlug: page.storeSlug,
          templateCode: page.templateCode as GeoTemplateCode,
          industryCode: page.industryCode,
          subIndustryCode: page.subIndustryCode,
          robotsMeta,
          isTrialPreview: page.indexState === 'PREVIEW_NOINDEX',
          snapshot,
          conversionConfig: page.conversionConfigJson,
          leadApiUrl: `${deps.leadApiBaseUrl.replace(/\/+$/, '')}/api/v1/public/geo/leads`,
        });

    if(Date.now()-startedAt<900)await deps.redis.set(
      cacheKey,
      JSON.stringify({ statusCode: 200, robotsHeader, body, anchorPageId: page.id }),
      'EX',
      SSR_CACHE_TTL_SEC,
    );
    return reply
      .code(200)
      .header('X-Robots-Tag', robotsHeader)
      .type(asLlmsTxt ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8')
      .send(body);
  }

  app.get('/:tenantSlug/llms.txt', async (req, reply) => {
    const { tenantSlug } = req.params as { tenantSlug: string };
    return serveAnchorPage(tenantSlug, null, true, req.headers['user-agent'], reply);
  });

  app.get('/:tenantSlug/:storeSlug/llms.txt', async (req, reply) => {
    const { tenantSlug, storeSlug } = req.params as { tenantSlug: string; storeSlug: string };
    return serveAnchorPage(tenantSlug, storeSlug, true, req.headers['user-agent'], reply);
  });

  app.get('/:tenantSlug', async (req, reply) => {
    const { tenantSlug } = req.params as { tenantSlug: string };
    return serveAnchorPage(tenantSlug, null, false, req.headers['user-agent'], reply);
  });

  app.get('/:tenantSlug/:storeSlug', async (req, reply) => {
    const { tenantSlug, storeSlug } = req.params as { tenantSlug: string; storeSlug: string };
    return serveAnchorPage(tenantSlug, storeSlug, false, req.headers['user-agent'], reply);
  });

  return app;
}
