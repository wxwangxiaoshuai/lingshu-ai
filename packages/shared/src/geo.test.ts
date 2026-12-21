import { describe, expect, it } from 'vitest';
import {
  GeoAnchorSyncCardPropsSchema,
  GeoDiagnosisCardPropsSchema,
  GeoPublishApprovalCardPropsSchema,
  getRoutineKindByType,
  HumanVerifyMediaSchema,
  IdFactory,
  isAllowedMerchantPath,
  RedisKeys,
  type LeadSourceChannelCode,
  type TenantId,
} from './index.js';

describe('GEO 934 shared contracts (T1)', () => {
  it('classifies GEO_PERIODIC_PROBE as SCHEDULED routine', () => {
    expect(getRoutineKindByType('GEO_PERIODIC_PROBE')).toBe('SCHEDULED');
  });

  it('allows /growth and /growth/geo in merchant route whitelist', () => {
    expect(isAllowedMerchantPath('/growth')).toBe(true);
    expect(isAllowedMerchantPath('/growth/geo?tab=keywords')).toBe(true);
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
});
