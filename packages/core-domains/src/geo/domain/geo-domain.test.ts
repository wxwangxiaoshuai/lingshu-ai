import { describe, expect, it } from 'vitest';
import type { GeoAnchorPageId, StoreId } from '@lingshu/shared';
import {
  aggregateAnonymizedSourceGraph,
  buildPublicAnchorUrl,
  checkAnchorFactsComplete,
  computeProbeRequestFingerprint,
  evaluateAnchorIndexability,
  isPublicLeadAllowedSubscription,
  isRefundableUnissuedFailure,
  renderPublicAnchorHtml,
  renderPublicLlmsTxt,
  selectRetainedStoreOnDowngrade,
  serializeSafeJsonLd,
  validateGeoSlug,
} from '../index.js';

describe('GEO 934 pure domain logic (T3)', () => {
  it('enforces 7-state SubscriptionStatus whitelist and servePublicBody in evaluateAnchorIndexability', () => {
    const base = {
      planCode: 'LITE' as const,
      subscriptionStatus: 'ACTIVE' as const,
      expiryGraceExpired: false,
      isWithinStoreIndexQuota: true,
      complianceState: 'PASS' as const,
      factsComplete: true,
      approvedForPublish: true,
      adminForceOffline: false,
    };

    expect(evaluateAnchorIndexability(base)).toMatchObject({
      indexState: 'INDEXABLE',
      robotsMeta: 'index,follow',
      includeInSitemapAndDirectory: true,
      servePublicBody: true,
    });

    // INACTIVE 必须被白名单拦截
    expect(evaluateAnchorIndexability({ ...base, subscriptionStatus: 'INACTIVE' })).toMatchObject({
      indexState: 'DOWNGRADED_NOINDEX',
      robotsMeta: 'noindex,nofollow',
      includeInSitemapAndDirectory: false,
      servePublicBody: true,
    });

    // GRACE_PERIOD 未过期放行，已过期拦截
    expect(evaluateAnchorIndexability({ ...base, subscriptionStatus: 'GRACE_PERIOD', expiryGraceExpired: false }).indexState).toBe('INDEXABLE');
    expect(evaluateAnchorIndexability({ ...base, subscriptionStatus: 'GRACE_PERIOD', expiryGraceExpired: true }).indexState).toBe('DOWNGRADED_NOINDEX');

    // TRIAL 仅预览保护
    expect(evaluateAnchorIndexability({ ...base, planCode: 'TRIAL', subscriptionStatus: 'TRIAL' }).indexState).toBe('PREVIEW_NOINDEX');

    // 管理员紧急下线直接阻断正文（servePublicBody=false -> 410 Gone）
    expect(evaluateAnchorIndexability({ ...base, adminForceOffline: true })).toMatchObject({
      indexState: 'BLOCKED_NOINDEX',
      servePublicBody: false,
    });

    expect(isPublicLeadAllowedSubscription('ACTIVE')).toBe(true);
    expect(isPublicLeadAllowedSubscription('FROZEN_READONLY')).toBe(false);
    expect(isPublicLeadAllowedSubscription('INACTIVE')).toBe(false);
  });

  it('escapes HTML and JSON-LD to prevent XSS script tag breakout', () => {
    const jsonLd = serializeSafeJsonLd({ name: '</script><script>alert(1)</script>' });
    expect(jsonLd).not.toContain('</script>');
    expect(jsonLd).toContain('\\u003c/script\\u003e');

    const html = renderPublicAnchorHtml({
      anchorPageId: 'gap_1',
      publicBaseUrl: 'http://localhost:3010',
      tenantSlug: 'demo-shop',
      storeSlug: null,
      templateCode: 'LOCAL_STORE',
      robotsMeta: 'index,follow',
      snapshot: {
        storeName: '<b>恶趣味</script>口腔</b>',
        mainBusiness: '种植牙与正畸',
        city: '成都',
        contactPhone: '13800138000',
      },
      leadApiUrl: '/api/v1/public/geo/leads',
    });
    expect(html).toContain('&lt;b&gt;恶趣味&lt;/script&gt;口腔&lt;/b&gt;');
    expect(html).toContain('meta name="robots" content="index,follow"');
    expect(html).toContain('http://localhost:3010/demo-shop');

    const llms = renderPublicLlmsTxt({
      publicBaseUrl: 'http://localhost:3010',
      tenantSlug: 'demo-shop',
      storeSlug: null,
      snapshot: { storeName: '春熙路旗舰店', mainBusiness: '牙齿矫正', city: '成都' },
    });
    expect(llms).toContain('# 春熙路旗舰店');
    expect(llms).toContain('Canonical: http://localhost:3010/demo-shop');
  });

  it('validates slugs against reserved paths and builds root URLs without /p/ prefix', () => {
    expect(validateGeoSlug('Demo-Clinic-01')).toBe('demo-clinic-01');
    expect(() => validateGeoSlug('directory')).toThrow();
    expect(() => validateGeoSlug('sitemap.xml')).toThrow();
    expect(() => validateGeoSlug('api')).toThrow();
    expect(buildPublicAnchorUrl('https://p.lingshu.ai/', 'demo', 'branch-1')).toBe('https://p.lingshu.ai/demo/branch-1');
    expect(checkAnchorFactsComplete({ storeName: '测试店', mainBusiness: '餐饮', city: '成都', leadFormEnabled: true })).toBe(true);
    expect(checkAnchorFactsComplete({ storeName: '测试店' })).toBe(false);
  });

  it('handles probe refund classification, fingerprints, downgrade selection and anonymized source graph', () => {
    expect(isRefundableUnissuedFailure({ status: 'FAILED', errorCode: 'NOT_DISPATCHED' })).toBe(true);
    expect(isRefundableUnissuedFailure({ status: 'FAILED', errorCode: 'EXPIRED' })).toBe(true);
    expect(isRefundableUnissuedFailure({ status: 'CANCELLED', errorCode: 'USER_CANCELLED' })).toBe(true);
    expect(isRefundableUnissuedFailure({ status: 'FAILED', errorCode: 'RECONCILE_REQUIRED' })).toBe(false);
    expect(isRefundableUnissuedFailure({ status: 'FAILED', errorCode: 'FAILED_AFTER_DISPATCH' })).toBe(false);
    expect(isRefundableUnissuedFailure({ status: 'SUCCEEDED', errorCode: null })).toBe(false);

    const fp1 = computeProbeRequestFingerprint({ probeMode: 'DESKTOP_REAL', keywordIds: ['gkw_2', 'gkw_1'] });
    const fp2 = computeProbeRequestFingerprint({ probeMode: 'DESKTOP_REAL', keywordIds: ['gkw_1', 'gkw_2'] });
    expect(fp1).toBe(fp2);

    const retained = selectRetainedStoreOnDowngrade([
      { anchorPageId: 'gap_1' as GeoAnchorPageId, storeId: 'st_1' as StoreId, leads30d: 3, crawlerHits30d: 500, createdAtMs: 100 },
      { anchorPageId: 'gap_2' as GeoAnchorPageId, storeId: 'st_2' as StoreId, leads30d: 5, crawlerHits30d: 10, createdAtMs: 200 },
      { anchorPageId: 'gap_3' as GeoAnchorPageId, storeId: 'st_3' as StoreId, leads30d: 5, crawlerHits30d: 80, createdAtMs: 300 },
    ]);
    expect(retained?.anchorPageId).toBe('gap_3');

    const graph = aggregateAnonymizedSourceGraph([
      { industryCode: 'local_food', engine: 'DOUBAO', brandRank: 1, citedDomains: ['zhihu.com', 'dianping.com'] },
      { industryCode: 'local_food', engine: 'DOUBAO', brandRank: 2, citedDomains: ['zhihu.com'] },
    ]);
    expect(graph[0]).toMatchObject({
      industryCode: 'local_food',
      engine: 'DOUBAO',
      citedDomain: 'zhihu.com',
      citationCount: 2,
      weightedRankScore: 150_000,
    });
  });
});
