import { describe, expect, it } from 'vitest';
import {
  A2UI_BUSINESS_COMPONENT_SCHEMAS,
  A2UI_DIRECT_API_KEYS,
  DESKTOP_PLATFORMS,
  DesktopPlatformSchema,
  GEO_CHANNEL_DAILY_SOFT_LIMITS,
  GEO_DESKTOP_ACTION_CODES,
  GeoAnchorSyncCardPropsSchema,
  GeoDiagnosisCardPropsSchema,
  GeoMultiSyndicateCardPropsSchema,
  GeoPublishApprovalCardPropsSchema,
  getRoutineKindByType,
  HumanVerifyMediaSchema,
  IdFactory,
  isAllowedMerchantPath,
  isGeoDesktopActionCode,
  isValidSubIndustry,
  normalizeLegacyGeoIndustryCode,
  RedisKeys,
  shouldOpenForbiddenPage,
  TENANT_INDUSTRIES, GEO_INDUSTRY_LABELS,
  TENANT_SUB_INDUSTRIES,
  TENANT_SUB_INDUSTRY_LABELS,
  type LeadSourceChannelCode,
  type TenantId,
} from './index.js';

describe('GEO 934 shared contracts (T1)', () => {
  it('classifies GEO_PERIODIC_PROBE as SCHEDULED routine', () => {
    expect(getRoutineKindByType('GEO_PERIODIC_PROBE')).toBe('SCHEDULED');
  });

  it('allows /geo and /viral in merchant route whitelist and blocks legacy /growth', () => {
    expect(isAllowedMerchantPath('/geo')).toBe(true);
    expect(isAllowedMerchantPath('/geo?tab=keywords')).toBe(true);
    expect(isAllowedMerchantPath('/viral')).toBe(true);
    expect(isAllowedMerchantPath('/growth')).toBe(false);
  });

  it('validates 3 GEO A2UI card schemas with strict object checks', () => {
    expect(
      GeoDiagnosisCardPropsSchema.safeParse({
        diagnosisId: 'gpr_1234',
        mentionRatePct: 40,
        probeMode: 'CLOUD_LIGHT',
        lostKeywords: [{ keyword: '成都口腔哪家好', topCompetitor: '某连锁', probeResultId: 'gpres_1' }],
        previewAnchorUrl: 'http://localhost:3010/demo-clinic',
      }).success,
    ).toBe(true);

    expect(
      GeoDiagnosisCardPropsSchema.safeParse({
        diagnosisId: 'gpr_1234',
        mentionRatePct: 40,
        probeMode: 'CLOUD_LIGHT',
        lostKeywords: [],
        extraField: 'should-fail',
      }).success,
    ).toBe(false);

    expect(
      GeoAnchorSyncCardPropsSchema.safeParse({
        anchorPageId: 'gap_1234',
        storeName: '春熙路旗舰店',
        publicUrl: 'http://localhost:3010/demo-clinic',
        diffFields: [{ fieldLabel: '营业时间', before: '09:00-18:00', after: '09:00-21:00' }],
        compliancePassed: true,
        approvalId: 'hitl_1234',
        canDecide: true,
      }).success,
    ).toBe(true);

    expect(
      GeoPublishApprovalCardPropsSchema.safeParse({
        contentId: 'gsc_1234',
        channel: 'WECHAT_MP',
        title: '成都种植牙避坑指南',
        summaryPreview: '对比 3 个核心指标...',
        softAttributionCode: 'LS-GEO-01',
        compliancePassed: true,
        remainingMassSendQuota: null,
        approvalId: 'hitl_1234',
        canDecide: true,
      }).success,
    ).toBe(true);
  });

  it('validates HumanVerifyMediaSchema, GEO RedisKeys, Branded IDs and LeadSourceChannelCode', () => {
    const ch: LeadSourceChannelCode = 'GEO_PAGE';
    expect(ch).toBe('GEO_PAGE');
    expect(IdFactory.geoAnchorPage().startsWith('gap_')).toBe(true);
    expect(IdFactory.geoProbeRun().startsWith('gpr_')).toBe(true);
    expect(RedisKeys.geoSsrPage('Demo-Shop')).toBe('ls:sys:geo:ssr:v1:demo-shop:root');
    expect(RedisKeys.geoLlmsTxt('Demo-Shop', 'Branch-1')).toBe('ls:sys:geo:llms:v1:demo-shop:branch-1');
    expect(RedisKeys.desktopRefreshVerifyThrottle('tn_abc' as TenantId, 'aldg_1')).toBe(
      'ls:tn_abc:desktop:verify_refresh:aldg_1',
    );
    expect(
      HumanVerifyMediaSchema.safeParse({
        kind: 'QR_CODE_IMAGE',
        cosKey: 'tenants/tn_abc/desktop/verify/202612/file_1.png',
        expiresAtIso: '2026-12-21T10:00:00.000Z',
        refreshable: true,
      }).success,
    ).toBe(true);
  });

  it('933 T1: validates two-level sub-industries, legacy mapping, desktop platforms, error keep-codes and multi-syndicate A2UI schema', () => {
    expect(TENANT_INDUSTRIES).toHaveLength(8);
    expect(Object.keys(GEO_INDUSTRY_LABELS).sort()).toEqual([...TENANT_INDUSTRIES].sort());
    for (const code of ['general','education','catering','dental','medical_beauty','home_decor','auto_service',
      'pet_service','fitness','b2b_saas','legal','finance']) {
      const normalized = normalizeLegacyGeoIndustryCode(code);
      expect(TENANT_INDUSTRIES).toContain(normalized.industry);
      if (normalized.subIndustry) expect(isValidSubIndustry(normalized.industry, normalized.subIndustry)).toBe(true);
    }
    expect(TENANT_SUB_INDUSTRIES).toHaveLength(19);
    for (const sub of TENANT_SUB_INDUSTRIES) {
      expect(TENANT_SUB_INDUSTRY_LABELS[sub]).toBeTruthy();
    }

    expect(isValidSubIndustry('beauty_health', 'dental')).toBe(true);
    expect(isValidSubIndustry('local_food', 'dental')).toBe(false);
    expect(isValidSubIndustry('general', 'dental')).toBe(false);

    expect(normalizeLegacyGeoIndustryCode('catering')).toEqual({ industry: 'local_food', subIndustry: null });
    expect(normalizeLegacyGeoIndustryCode('pet_service')).toEqual({ industry: 'retail', subIndustry: 'mom_baby_pet' });
    expect(normalizeLegacyGeoIndustryCode('fitness')).toEqual({ industry: 'culture_tourism', subIndustry: 'sports_fitness' });
    expect(normalizeLegacyGeoIndustryCode('legal')).toEqual({ industry: 'b2b_service', subIndustry: 'legal_finance' });
    expect(normalizeLegacyGeoIndustryCode('finance')).toEqual({ industry: 'b2b_service', subIndustry: 'legal_finance' });
    expect(normalizeLegacyGeoIndustryCode('unknown_xyz')).toEqual({ industry: 'general', subIndustry: null });

    expect(DESKTOP_PLATFORMS).toContain('toutiao');
    expect(DESKTOP_PLATFORMS).toContain('xiaohongshu');
    expect(DESKTOP_PLATFORMS).toContain('sohu');
    expect(DESKTOP_PLATFORMS).toContain('douyin');
    expect(DesktopPlatformSchema.safeParse('xiaohongshu').success).toBe(true);
    expect(DesktopPlatformSchema.safeParse('XIAOHONGSHU').success).toBe(false);

    expect(GEO_DESKTOP_ACTION_CODES).toContain('xiaohongshu.note');
    expect(GEO_DESKTOP_ACTION_CODES).toContain('xiaohongshu.backfill_url');
    expect(GEO_DESKTOP_ACTION_CODES).toContain('douyin.backfill_url');
    expect(isGeoDesktopActionCode('toutiao.article')).toBe(true);
    expect(isGeoDesktopActionCode('douyin.imagetext')).toBe(true);
    expect(GEO_CHANNEL_DAILY_SOFT_LIMITS.XIAOHONGSHU).toBe(2);
    expect(GEO_CHANNEL_DAILY_SOFT_LIMITS.TOUTIAO).toBe(5);

    expect(shouldOpenForbiddenPage(403, 'GEO_PLAN_UPGRADE_REQUIRED')).toBe(false);
    expect(IdFactory.geoSyndicateBatch().startsWith('gbatch_')).toBe(true);

    expect(A2UI_DIRECT_API_KEYS).toContain('geo.save_variant_edit');
    expect(A2UI_DIRECT_API_KEYS).toContain('geo.regenerate_infocards');
    expect(A2UI_DIRECT_API_KEYS as readonly string[]).not.toContain('geo.schedule_delayed_dispatch');

    // compliance_rewrite 允许透传可选 channel 与 industry
    expect(
      A2UI_BUSINESS_COMPONENT_SCHEMAS.compliance_rewrite.safeParse({
        decision: 'BLOCK',
        blockCount: 1,
        warnCount: 0,
        affectedFields: ['bodyMarkdown'],
        dataPath: '/compliance',
        channel: 'XIAOHONGSHU',
        industry: 'beauty_health',
      }).success,
    ).toBe(true);

    // geo_multi_syndicate 严格校验
    expect(
      GeoMultiSyndicateCardPropsSchema.safeParse({
        approvalId: 'hitl_1234',
        batchGroupId: 'gbatch_1234',
        recommendationReason: '基于口腔医疗近 30 天信源权重推荐',
        effectiveWeightTier: 'SUB_REALTIME',
        totalChargedPoints: 18,
        variants: [
          {
            contentId: 'gsc_1234',
            keywordId: 'gkw_1234',
            keywordText: '成都种植牙医院推荐',
            channel: 'XIAOHONGSHU',
            channelLabel: '小红书',
            title: '成都种植牙怎么选不踩坑',
            summaryPreview: '3 个核心指标...',
            publishMode: 'AUTO_PUBLISH',
            complianceState: 'PASS',
            complianceReasons: [],
            mediaSource: 'INFOCARD_AUTO',
            mediaCount: 3,
            slotId: 'dslot_1234',
            slotLabel: '小红书主号',
            slotOnline: true,
            todayPublishedCount: 1,
            dailySoftLimit: 2,
            overDailyLimit: false,
            expectedUpdatedAt: '2026-12-21T10:00:00.000Z',
          },
        ],
        failedChannels: [],
        canPublishFormal: true,
        canDecide: true,
      }).success,
    ).toBe(true);
  });
});
