import { promises as fs } from 'node:fs';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';

export interface ViralVideoPublishArgs {
  readonly publishItemId: string;
  readonly videoFileId: string;
  readonly title: string;
  readonly hashtags?: readonly string[];
  readonly attributionNote?: string;
}

export interface ViralVideoPublishOutput {
  readonly status: 'PUBLISHED' | 'PRE_SUBMIT_ABORTED';
  readonly publishedUrl: string | null;
  readonly platformWorkId: string | null;
  readonly submitAttempted: boolean;
  readonly reason?: string;
}

const MAX_TAKEOVER_ROUNDS = 5;

async function detectDouyinBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/creator\.douyin\.com\/$|\/login/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-modal, .qrcode-login')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.captcha_verify_container, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
  }
  return null;
}

/** 931 驱动 1：抖音短视频发布（douyin.video，含 pre-submit-check Fail-Closed 与 finally 强清临时大视频） */
export const douyinVideoDriver: DesktopActionDriver<ViralVideoPublishArgs, ViralVideoPublishOutput> = {
  actionCode: 'douyin.video',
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

      await ctx.reportProgress('RUNNING', '正在打开抖音创作者短视频发布页');
      await page.goto('https://creator.douyin.com/creator-micro/content/upload', {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });

      let round = 0;
      while (true) {
        if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
        const blocker = await detectDouyinBlocker(page);
        if (!blocker) break;
        round += 1;
        if (round > MAX_TAKEOVER_ROUNDS) throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
        const decision = await ctx.requestHumanTakeover(
          blocker,
          '请在桌面端完成抖音登录或滑块验证后点击「继续执行」',
        );
        if (decision !== 'RESUMED') {
          return {
            summary: '人工验证中止，未点击发布按钮',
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

      await ctx.reportProgress('RUNNING', '正在上传抖音短视频文件并填写差异化标题与话题');
      await page.setInputFiles?.('input[type="file"][accept*="video"]', localVideoPath);
      await page.waitForLoadState?.('networkidle');
      const tags = (args.hashtags ?? []).map((t) => `#${t.replace(/^#/, '')}`).join(' ');
      await page.fill?.('input[placeholder*="标题"], .editor-kit-container', `${args.title} ${tags}`.trim());

      // 点击最终发布按钮前同步 pre-submit-check（Fail-Closed：未注入/超时/5xx/allowed=false 一律中止，严禁点击发布）
      if (!ctx.preSubmitCheck) {
        return {
          summary: '未配置发布前复核通道，按 Fail-Closed 原则中止发布',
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
            summary: `发布前复核未通过：${check.reason ?? '授权或版本已变更'}`,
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
          summary: '发布前复核请求异常，按 Fail-Closed 原则中止发布',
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

      await ctx.reportProgress('RUNNING', '正在提交抖音短视频发布');
      await page.click?.('button:has-text("发布")');
      await page.waitForLoadState?.('networkidle');

      const evidence = await ctx.captureAndUploadEvidence('douyin_video_published');
      const finalUrl = page.url();
      const workIdMatch = /\/video\/(\d+)/.exec(finalUrl);
      return {
        summary: '抖音短视频已提交发布并留证',
        data: {
          status: 'PUBLISHED',
          publishedUrl: finalUrl,
          platformWorkId: workIdMatch?.[1] ?? `dy_${ctx.executionId}`,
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
