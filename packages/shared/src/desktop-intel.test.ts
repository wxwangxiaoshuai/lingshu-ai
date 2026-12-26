import { describe, expect, it } from 'vitest';
import {
  A2UI_BUSINESS_COMPONENTS,
  ContentInspectCardPropsSchema,
  CONTENT_INTEL_PLATFORMS,
  DESKTOP_INTEL_ACTION_CODES,
  DesktopExecutionCardPropsSchema,
  GeoRealtimeProbeCardPropsSchema,
  PublicContentIntelCardPropsSchema,
  RedisKeys,
  type TenantId,
} from './index.js';

describe('925 共享契约与 Redis 键规范', () => {
  const tenantId = 'tnt_test_925' as TenantId;

  it('导出平台、动作码与 Redis 冷却/频控键', () => {
    expect(CONTENT_INTEL_PLATFORMS).toEqual(['douyin', 'xiaohongshu', 'zhihu']);
    expect(DESKTOP_INTEL_ACTION_CODES).toEqual(['content.search', 'content.inspect', 'geo.probe.batch']);
    expect(RedisKeys.desktopSlotCooldown(tenantId, 'dslot_1')).toBe('ls:tnt_test_925:desktop:slot_cooldown:dslot_1');
    expect(RedisKeys.desktopGeoProbeDailyQuota(tenantId, '2026-12-26')).toBe(
      'ls:tnt_test_925:desktop:geo_probe_quota:2026-12-26',
    );
    expect(RedisKeys.desktopGeoProbeTrialQuota(tenantId)).toBe('ls:tnt_test_925:desktop:geo_probe_trial_quota');
  });

  it('3 张新业务卡已注册且校验安全外链与 null 指标', () => {
    expect(A2UI_BUSINESS_COMPONENTS).toContain('public_content_intel_card');
    expect(A2UI_BUSINESS_COMPONENTS).toContain('content_inspect_card');
    expect(A2UI_BUSINESS_COMPONENTS).toContain('geo_realtime_probe_card');

    const intelOk = PublicContentIntelCardPropsSchema.safeParse({
      mode: 'DESKTOP_VERIFIED',
      keyword: '同城洗牙',
      platform: 'douyin',
      platformLabel: '抖音',
      items: [
        {
          workId: 'w_1',
          title: '同城洗牙避坑指南',
          url: 'https://www.douyin.com/video/123',
          authorName: '口腔小王',
          likes: 1200,
          collects: null,
          comments: 35,
        },
      ],
    });
    expect(intelOk.success).toBe(true);

    const intelBadUrl = PublicContentIntelCardPropsSchema.safeParse({
      mode: 'DESKTOP_VERIFIED',
      keyword: '同城洗牙',
      items: [
        {
          workId: 'w_2',
          title: '坏链接',
          url: 'javascript:alert(1)',
          authorName: '坏人',
          likes: null,
          collects: null,
          comments: null,
        },
      ],
    });
    expect(intelBadUrl.success).toBe(false);

    const inspectOk = ContentInspectCardPropsSchema.safeParse({
      status: 'READY',
      platform: 'xiaohongshu',
      platformLabel: '小红书',
      title: '爆款拆解样本',
      url: 'https://www.xiaohongshu.com/explore/abc',
      authorName: '博主A',
      metrics: { plays: null, likes: 800, collects: 300, comments: 45 },
      commentPainPoints: ['价格贵不贵'],
    });
    expect(inspectOk.success).toBe(true);

    const geoOk = GeoRealtimeProbeCardPropsSchema.safeParse({
      mode: 'VERIFIED',
      keyword: '杭州洗牙推荐',
      results: [
        {
          engine: 'DOUBAO',
          engineLabel: '豆包',
          status: 'MENTIONED',
          rankPosition: 1,
          answerSummary: '推荐灵枢口腔门店',
          competitorNames: ['竞品口腔'],
          citedDomains: ['example.com'],
        },
      ],
    });
    expect(geoOk.success).toBe(true);
  });

  it('DesktopExecutionCardPropsSchema 支持 925 动作码与完成态折叠字段', () => {
    const parsed = DesktopExecutionCardPropsSchema.safeParse({
      lifecycle: 'COMPLETED',
      actionCode: 'content.search',
      taskTitle: '站内搜爆款',
      deviceName: '门店前台电脑',
      slotLabel: '抖音主号',
      collapsedWhenCompleted: true,
      safetyHint: '本机真实环境 · 只读低频护航 · 0 额外工具费',
    });
    expect(parsed.success).toBe(true);
  });
});
