import { describe, expect, it } from 'vitest';
import {
  isSafeExternalHttpUrl,
  MediaGenerationCardPatchSchema,
  MediaGenerationCardPropsSchema,
  OPEN_MEDIA_MIN_PLAN,
  OPEN_WEB_MIN_PLAN,
  WebSourcesCardPropsSchema,
} from './open-execution.js';
import { validateA2UIMessage } from './a2ui-catalog.js';
import { FileIdSchema } from './ids.js';

describe('open-execution SSOT 契约校验', () => {
  it('套餐门槛常量符合规范', () => {
    expect(OPEN_WEB_MIN_PLAN).toBe('TRIAL');
    expect(OPEN_MEDIA_MIN_PLAN).toBe('LITE');
  });

  it('isSafeExternalHttpUrl 仅放行 http/https 并阻断 javascript:/data:', () => {
    expect(isSafeExternalHttpUrl('https://example.com/article?id=1')).toBe(true);
    expect(isSafeExternalHttpUrl('http://example.com')).toBe(true);
    expect(isSafeExternalHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeExternalHttpUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalHttpUrl('not-a-url')).toBe(false);
  });

  it('WebSourcesCardPropsSchema 拒绝非法外链协议并接受合规条目', () => {
    const ok = WebSourcesCardPropsSchema.safeParse({
      querySummary: '2026 餐饮加盟趋势',
      items: [
        {
          title: '餐饮行业年度报告',
          url: 'https://news.example.com/report',
          siteName: '行业观察',
          snippet: '今年社区餐饮增速领先。',
          publishedAt: '2026-12-01',
        },
      ],
    });
    expect(ok.success).toBe(true);

    const bad = WebSourcesCardPropsSchema.safeParse({
      items: [
        {
          title: '恶意链接',
          url: 'javascript:alert(1)',
          siteName: '恶意站',
          snippet: 'xss',
        },
      ],
    });
    expect(bad.success).toBe(false);
  });

  it('MediaGenerationCardPropsSchema 与 PatchSchema 支持完整五态字段', () => {
    const fileId = FileIdSchema.parse('file_01hqabc1234567890');
    const card = MediaGenerationCardPropsSchema.parse({
      mediaKind: 'video',
      status: 'COMPLETED',
      approvalId: 'hitl_01hqabc',
      executionId: 'led_01hqabc',
      promptSummary: '门店招牌菜特写镜头，5秒竖屏',
      aspectRatio: '9:16',
      durationSeconds: 5,
      resolution: '720p',
      estimatedPoints: 80,
      chargedPoints: 80,
      outputAssets: [{ fileId, mimeType: 'video/mp4', width: 720, height: 1280, durationSeconds: 5 }],
    });
    expect(card.compliancePassed).toBe(true);

    const patch = MediaGenerationCardPatchSchema.parse({
      status: 'GENERATING',
      executionId: 'led_01hqabc',
    });
    expect(patch.status).toBe('GENERATING');
  });

  it('validateA2UIMessage 禁止非服务端轨道生成 web_sources 与 media_generation', () => {
    const msg = {
      version: '1.0' as const,
      updateComponents: {
        surfaceId: 'sfc_websources_turn_1',
        components: [
          {
            id: 'root',
            component: 'web_sources',
            props: {
              items: [
                {
                  title: '测试标题',
                  url: 'https://example.com',
                  siteName: '示例',
                  snippet: '摘要',
                },
              ],
            },
          },
        ],
      },
    };
    expect(validateA2UIMessage(msg, { allowServerBusinessCatalog: false }).ok).toBe(false);
    expect(validateA2UIMessage(msg, { allowServerBusinessCatalog: true }).ok).toBe(true);
  });
});
