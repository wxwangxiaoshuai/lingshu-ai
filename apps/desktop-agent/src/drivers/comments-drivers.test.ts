import { describe, expect, it, vi } from 'vitest';
import { commentsPrefillReplyDriver } from './comments-prefill-reply.driver.js';
import { commentsScanDriver } from './comments-scan.driver.js';
import { createDefaultDriverRegistry } from './registry.js';
import type {
  DesktopBrowserPageLike,
  DesktopDriverContext,
  DesktopNetworkResponseLike,
} from './types.js';

function makeCtx(page: DesktopBrowserPageLike): DesktopDriverContext {
  return {
    executionId: 'dexec_test_924',
    idempotencyKey: 'idem_test_924',
    signal: new AbortController().signal,
    page,
    reportProgress: vi.fn().mockResolvedValue(undefined),
    requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
    captureAndUploadEvidence: vi.fn().mockResolvedValue({
      fileId: 'fl_test',
      mimeType: 'image/png',
      bytes: 128,
    }),
  };
}

describe('924 desktop comment drivers', () => {
  it('registers comments.scan and comments.prefill_reply in default registry', () => {
    const reg = createDefaultDriverRegistry();
    expect(reg.get('comments.scan')).toBeDefined();
    expect(reg.get('comments.prefill_reply')).toBeDefined();
  });

  it('rejects wechat_channels TARGET_WORK scan (BR-02)', async () => {
    const page: DesktopBrowserPageLike = {
      goto: vi.fn(),
      title: vi.fn().mockResolvedValue(''),
      url: () => 'https://channels.weixin.qq.com',
      evaluate: vi.fn(),
      screenshot: vi.fn(),
      close: vi.fn(),
    };
    await expect(
      commentsScanDriver.execute(makeCtx(page), {
        platform: 'wechat_channels',
        mode: 'TARGET_WORK',
        workUrl: 'https://channels.weixin.qq.com/platform/comment',
      }),
    ).rejects.toThrow(/视频号/);
  });

  it('captures comments via JSON response interception and preserves partial samples on risk circuit open (BR-07)', async () => {
    let responseHandler: ((res: DesktopNetworkResponseLike) => void | Promise<void>) | null = null;
    let contentCall = 0;

    const page: DesktopBrowserPageLike = {
      goto: vi.fn().mockImplementation(async () => {
        if (responseHandler) {
          await responseHandler({
            url: 'https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=73901',
            status: 200,
            contentType: 'application/json',
            json: async () => ({
              comments: [
                {
                  cid: 'c_1',
                  aweme_id: '73901',
                  text: '多少钱一次？门店在哪里',
                  ip_label: '上海',
                  digg_count: 15,
                  user: { nickname: '静安小李', sec_uid: 'sec_1' },
                },
              ],
            }),
          });
        }
      }),
      title: vi.fn().mockResolvedValue('上海门店爆款探店'),
      url: () => 'https://www.douyin.com/video/73901',
      evaluate: vi.fn().mockResolvedValue([]),
      screenshot: vi.fn(),
      close: vi.fn(),
      onResponse: (handler) => {
        responseHandler = handler;
        return () => {
          responseHandler = null;
        };
      },
      scrollBy: vi.fn().mockResolvedValue(undefined),
      content: vi.fn().mockImplementation(async () => {
        contentCall += 1;
        // 第 2 轮滚动触发强风控熔断
        return contentCall >= 2 ? '<div>访问过于频繁，已触发保护</div>' : '<div>正常页面</div>';
      }),
    };

    const res = await commentsScanDriver.execute(makeCtx(page), {
      platform: 'douyin',
      mode: 'TARGET_WORK',
      workUrl: 'https://www.douyin.com/video/73901',
      maxComments: 50,
    });

    expect(res.data.riskCircuitOpen).toBe(true);
    expect(res.data.comments).toHaveLength(1);
    expect(res.data.comments[0]!.authorNickname).toBe('静安小李');
    expect(res.data.comments[0]!.ipLocation).toBe('上海');
  });

  it('comments.prefill_reply fills draft only without ever calling click (BR-01) and falls back cleanly on missing box', async () => {
    const fillMock = vi.fn().mockResolvedValue(undefined);
    const clickMock = vi.fn();
    const page: DesktopBrowserPageLike = {
      goto: vi.fn().mockResolvedValue(undefined),
      title: vi.fn().mockResolvedValue('评论页'),
      url: () => 'https://www.xiaohongshu.com/explore/123',
      evaluate: vi.fn(),
      screenshot: vi.fn(),
      close: vi.fn(),
      locatorCount: vi.fn().mockResolvedValue(1),
      fill: fillMock,
      click: clickMock,
    };

    const okRes = await commentsPrefillReplyDriver.execute(makeCtx(page), {
      platform: 'xiaohongshu',
      targetCommentUrl: 'https://www.xiaohongshu.com/explore/123',
      authorNickname: '小美',
      commentSnippet: '多少钱',
      replyText: '详情和预约说明都在主页置顶啦～',
    });
    expect(okRes.data.prefilled).toBe(true);
    expect(fillMock).toHaveBeenCalledTimes(1);
    expect(clickMock).not.toHaveBeenCalled();

    // Missing input box -> safe fallback
    const pageMissing: DesktopBrowserPageLike = {
      ...page,
      locatorCount: vi.fn().mockResolvedValue(0),
    };
    const fbRes = await commentsPrefillReplyDriver.execute(makeCtx(pageMissing), {
      platform: 'xiaohongshu',
      targetCommentUrl: 'https://www.xiaohongshu.com/explore/123',
      authorNickname: '小美',
      commentSnippet: '多少钱',
      replyText: '详情和预约说明都在主页置顶啦～',
    });
    expect(fbRes.data.prefilled).toBe(false);
    expect(fbRes.data.fallbackReasonZh).toContain('自动复制话术');
  });
});
