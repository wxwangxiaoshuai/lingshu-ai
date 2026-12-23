import { promises as fs } from 'node:fs';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';
import type { ViralVideoPublishArgs, ViralVideoPublishOutput } from './douyin-video.driver.js';

const MAX_TAKEOVER_ROUNDS = 5;

async function detectChannelsBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/channels\.weixin\.qq\.com\/login/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-qrcode, .weui-desktop-qrcode')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.captcha-modal, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
  }
  return null;
}

/** 931 驱动 2：微信视频号发布（wechat_channels.video，含 pre-submit-check Fail-Closed 与 finally 强清临时视频） */
export const wechatChannelsVideoDriver: DesktopActionDriver<ViralVideoPublishArgs, ViralVideoPublishOutput> = {
  actionCode: 'wechat_channels.video',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (!ctx.downloadTempFile) throw new Error('DESKTOP_TEMP_DOWNLOAD_UNAVAILABLE');

    let localVideoPath: string | null = null;
    try {
      await ctx.reportProgress('RUNNING', '正在流式下载合规成片至本机临时目录');
      localVideoPath = await ctx.downloadTempFile(args.videoFileId);

      await ctx.reportProgress('RUNNING', '正在打开微信视频号助手发表页');
      await page.goto('https://channels.weixin.qq.com/platform/post/create', {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });

      let round = 0;
      while (true) {
        if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
        const blocker = await detectChannelsBlocker(page);
        if (!blocker) break;
        round += 1;
        if (round > MAX_TAKEOVER_ROUNDS) throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
        const decision = await ctx.requestHumanTakeover(
          blocker,
          '请在桌面端扫码登录视频号助手后点击「继续执行」',
        );
        if (decision !== 'RESUMED') {
          return {
            summary: '视频号登录验证中止，未点击发表按钮',
            data: {
              status: 'PRE_SUBMIT_ABORTED',
              publishedUrl: null,
              platformWorkId: null,
              submitAttempted: false,
              reason: decision,
            },
            evidenceFileIds: [],
          };
        }
        await page.waitForLoadState?.('domcontentloaded');
      }

      await ctx.reportProgress('RUNNING', '正在上传视频号短视频并填写描述与话题');
      await page.setInputFiles?.('input[type="file"][accept*="video"]', localVideoPath);
      await page.waitForLoadState?.('networkidle');
      const tags = (args.hashtags ?? []).map((t) => `#${t.replace(/^#/, '')}`).join(' ');
      await page.fill?.('.input-editor, textarea[placeholder*="描述"]', `${args.title} ${tags}`.trim());

      if (!ctx.preSubmitCheck) {
        return {
          summary: '未配置发表前复核通道，按 Fail-Closed 原则中止发表',
          data: {
            status: 'PRE_SUBMIT_ABORTED',
            publishedUrl: null,
            platformWorkId: null,
            submitAttempted: false,
            reason: 'PRE_SUBMIT_CHECK_UNAVAILABLE',
          },
          evidenceFileIds: [],
        };
      }
      try {
        const check = await ctx.preSubmitCheck(args.publishItemId);
        if (!check.allowed) {
          return {
            summary: `发表前复核未通过：${check.reason ?? '授权或版本已变更'}`,
            data: {
              status: 'PRE_SUBMIT_ABORTED',
              publishedUrl: null,
              platformWorkId: null,
              submitAttempted: false,
              reason: check.reason ?? 'PRE_SUBMIT_CHECK_DENIED',
            },
            evidenceFileIds: [],
          };
        }
      } catch {
        return {
          summary: '发表前复核请求异常，按 Fail-Closed 原则中止发表',
          data: {
            status: 'PRE_SUBMIT_ABORTED',
            publishedUrl: null,
            platformWorkId: null,
            submitAttempted: false,
            reason: 'PRE_SUBMIT_CHECK_ERROR',
          },
          evidenceFileIds: [],
        };
      }

      await ctx.reportProgress('RUNNING', '正在提交微信视频号发表');
      await page.click?.('button:has-text("发表")');
      await page.waitForLoadState?.('networkidle');

      const evidence = await ctx.captureAndUploadEvidence('wechat_channels_video_published');
      const finalUrl = page.url();
      return {
        summary: '微信视频号短视频已提交发表并留证',
        data: {
          status: 'PUBLISHED',
          publishedUrl: finalUrl,
          platformWorkId: `wc_${ctx.executionId}`,
          submitAttempted: true,
        },
        evidenceFileIds: [evidence.fileId],
      };
    } finally {
      if (localVideoPath) {
        await fs.rm(localVideoPath, { force: true }).catch(() => {});
      }
    }
  },
};
