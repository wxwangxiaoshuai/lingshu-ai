import { describe, expect, it } from 'vitest';
import {
  A2UI_BUSINESS_COMPONENT_SCHEMAS,
  DESKTOP_PLATFORMS,
  GEO_RESERVED_SLUGS,
  JOB_QUEUES,
  ViralDeconstructCardPropsSchema,
  ViralDraftCardPropsSchema,
  ViralPublishCardPropsSchema,
  buildMerchantDeepLink,
  evaluateA2UIActionGuard,
  getRoutineKindByType,
  IdFactory,
  isViralDesktopActionCode,
  RedisKeys,
  SYSTEM_CAPABILITY_PACK_CODES,
  type TenantId,
} from './index.js';

describe('Feature 931 shared contracts (T1)', () => {
  it('registers VIRAL_BENCHMARK_SWEEP as SCHEDULED routine and sys_viral capability pack', () => {
    expect(getRoutineKindByType('VIRAL_BENCHMARK_SWEEP')).toBe('SCHEDULED');
    expect(SYSTEM_CAPABILITY_PACK_CODES).toContain('sys_viral');
    expect(DESKTOP_PLATFORMS).toContain('wechat_channels');
    expect(JOB_QUEUES.VIRAL_MEDIA_RENDER).toBe('viral_media_render');
    expect(GEO_RESERVED_SLUGS.has('geo')).toBe(true);
    expect(GEO_RESERVED_SLUGS.has('viral')).toBe(true);
  });

  it('validates 931 Branded IDs, RedisKeys and desktop action codes', () => {
    expect(IdFactory.viralMonitor().startsWith('vmon_')).toBe(true);
    expect(IdFactory.viralTask().startsWith('vtsk_')).toBe(true);
    expect(IdFactory.viralDraft().startsWith('vdft_')).toBe(true);
    expect(IdFactory.viralApproval().startsWith('vapp_')).toBe(true);
    expect(IdFactory.viralPublishItem().startsWith('vpub_')).toBe(true);
    expect(IdFactory.viralWork().startsWith('vwrk_')).toBe(true);
    expect(isViralDesktopActionCode('douyin.video')).toBe(true);
    expect(isViralDesktopActionCode('wechat_channels.video')).toBe(true);
    expect(isViralDesktopActionCode('viral.benchmark_sweep')).toBe(true);
    expect(isViralDesktopActionCode('viral.metrics_collect')).toBe(true);
    expect(
      RedisKeys.viralMetricsManualCooldown('tn_abc' as TenantId, 'dslot_1', 'vpub_1'),
    ).toBe('ls:tn_abc:viral:metrics_cd:dslot_1:vpub_1');
  });

  it('validates 3 viral A2UI card schemas and ensures actionName avoids forbidden publish prefix', () => {
    expect(
      ViralDeconstructCardPropsSchema.safeParse({
        taskId: 'vtsk_1234',
        title: '同城口腔爆款拆解',
        sourceLabel: '手动链接',
        hookType: '痛点反差钩子',
        recommendedFormat: 'LIGHT_VIDEO',
        highlights: ['前 3 秒抛出价格误区'],
        viralCenterPath: buildMerchantDeepLink('viral_center'),
      }).success,
    ).toBe(true);

    expect(
      ViralDraftCardPropsSchema.safeParse({
        taskId: 'vtsk_1234',
        draftId: 'vdft_1234',
        draftVersion: 1,
        platform: 'douyin',
        platformLabel: '抖音',
        contentFormat: 'LIGHT_VIDEO',
        title: '静安店真实探店脚本',
        summaryPreview: '结合门店实拍与品牌知识库生成...',
        complianceStatus: 'PASS',
        diffCheckStatus: 'PASS',
        approvalId: 'vapp_1234',
        canDecide: true,
      }).success,
    ).toBe(true);

    expect(
      ViralPublishCardPropsSchema.safeParse({
        taskId: 'vtsk_1234',
        taskStatus: 'PARTIAL_SUCCESS',
        summaryText: '成功 1 条 · 失败 1 条',
        items: [
          {
            publishItemId: 'vpub_1234',
            platform: 'douyin',
            platformLabel: '抖音',
            accountDisplayName: '静安店抖音主号',
            status: 'PUBLISHED',
            publishedUrl: 'https://www.douyin.com/video/123',
          },
        ],
        roiRoutePath: buildMerchantDeepLink('viral_roi'),
      }).success,
    ).toBe(true);

    expect(A2UI_BUSINESS_COMPONENT_SCHEMAS.viral_deconstruct_card).toBeDefined();
    expect(A2UI_BUSINESS_COMPONENT_SCHEMAS.viral_draft_card).toBeDefined();
    expect(A2UI_BUSINESS_COMPONENT_SCHEMAS.viral_publish_card).toBeDefined();
    expect(evaluateA2UIActionGuard('viral.request_publish').decision).toBe('ALLOW_LOCAL_OR_AGENT');
    expect(evaluateA2UIActionGuard('publish.viral').decision).toBe('ESCALATE_TO_TRACK_A');
  });
});
