import { confirmSubmission } from './publication-confirmation.js';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';
import type { SyndicatePublishOutput } from './toutiao-article.driver.js';

export interface DouyinImageTextArgs {
  readonly mode: 'DRAFT' | 'PUBLISH';
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly tags?: readonly string[];
  readonly mediaFileIds: readonly string[];
}

const MAX_TAKEOVER_ROUNDS = 5;

async function detectDouyinBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/creator\.douyin\.com\/$|\/login/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-modal, .qrcode-login')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.captcha_verify_container, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
    return null;
  }
  const html = page.content ? await page.content() : '';
  if (/请完成安全验证|滑动验证|扫码登录/i.test(html)) return 'CAPTCHA_REQUIRED';
  return null;
}

/** 933 驱动 4：抖音图文自动发布/存草稿（douyin.imagetext，0 积分，支持 1~9 张 3:4 信息卡/实拍图） */
export const douyinImageTextDriver: DesktopActionDriver<DouyinImageTextArgs, SyndicatePublishOutput> = {
  actionCode: 'douyin.imagetext',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (!ctx.downloadTempFile) throw new Error('DESKTOP_TEMP_DOWNLOAD_UNAVAILABLE');
    if (!args.mediaFileIds || args.mediaFileIds.length === 0 || args.mediaFileIds.length > 9) {
      throw new Error('DOUYIN_MEDIA_REQUIRED: 抖音图文需提供 1~9 张图片');
    }

    const localPaths: string[] = [];
    for (const fileId of args.mediaFileIds) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      localPaths.push(await ctx.downloadTempFile(fileId));
    }

    await ctx.reportProgress('RUNNING', '正在打开抖音创作者图文发布页');
    await page.goto('https://creator.douyin.com/creator-micro/content/upload?default-tab=3', {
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
        '请在桌面端完成抖音扫码或滑块验证后点击「继续执行」',
      );
      if (decision !== 'RESUMED') {
        throw new Error(decision === 'TIMEOUT' ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT' : 'DESKTOP_HUMAN_TAKEOVER_ABORTED');
      }
      await page.waitForLoadState?.('domcontentloaded');
    }

    await ctx.reportProgress('RUNNING', `正在上传 ${localPaths.length} 张抖音图文配图`);
    await page.setInputFiles?.('input[type="file"]', localPaths);
    await page.waitForLoadState?.('networkidle');

    const tagsSuffix =
      args.tags && args.tags.length > 0
        ? `\n${args.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')}`
        : '';
    await ctx.reportProgress('RUNNING', '正在填充抖音图文标题与描述');
    await page.fill?.('input[placeholder*="标题"]', args.title.slice(0, 30));
    await page.fill?.('[contenteditable="true"], textarea[placeholder*="作品简介"]', `${args.bodyMarkdown}${tagsSuffix}`);

    let publishedUrl: string | null = null;
    if (args.mode === 'DRAFT') {
      await ctx.reportProgress('RUNNING', '正在保存抖音图文草稿');
      await page.click?.('button:has-text("存草稿"), button:has-text("暂存离开")');
      await page.waitForLoadState?.('networkidle');
    } else {
      await ctx.reportProgress('RUNNING', '正在提交发布抖音图文');
      await page.click?.('button:has-text("发布")');
      await page.waitForLoadState?.('networkidle');
      const currentUrl = page.url();
      if (/douyin\.com\/(?:note|video)\/\d{10,24}/i.test(currentUrl)) {
        publishedUrl = currentUrl;
      }
    }

    await confirmSubmission(ctx, page, args.mode === 'DRAFT', detectDouyinBlocker, publishedUrl);
    const evidence = await ctx.captureAndUploadEvidence('douyin_publish_result');
    return {
      summary:
        args.mode === 'DRAFT'
          ? '已保存至抖音草稿箱'
          : publishedUrl
            ? '已发布抖音图文'
            : '已提交抖音图文发布（审核中，待自动回查直链）',
      data: {
        draftSaved: args.mode === 'DRAFT',
        publishedUrl,
        needsBackfillUrl: args.mode === 'PUBLISH' && !publishedUrl,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
