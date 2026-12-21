import { confirmSubmission } from './publication-confirmation.js';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';
import type { SyndicatePublishOutput } from './toutiao-article.driver.js';

export interface XhsNoteArgs {
  readonly mode: 'DRAFT' | 'PUBLISH';
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly tags?: readonly string[];
  readonly mediaFileIds: readonly string[];
}

const MAX_TAKEOVER_ROUNDS = 5;

async function detectXhsBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/creator\.xiaohongshu\.com\/login/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-box, .login-container')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.red-captcha, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
    return null;
  }
  const html = page.content ? await page.content() : '';
  if (/请完成验证|滑动拼图|扫码登录/i.test(html)) return 'CAPTCHA_REQUIRED';
  return null;
}

/** 933 驱动 3：小红书图文笔记自动发布/存草稿（xiaohongshu.note，0 积分，支持 1~9 张 3:4 信息卡/实拍图） */
export const xiaohongshuNoteDriver: DesktopActionDriver<XhsNoteArgs, SyndicatePublishOutput> = {
  actionCode: 'xiaohongshu.note',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (!ctx.downloadTempFile) throw new Error('DESKTOP_TEMP_DOWNLOAD_UNAVAILABLE');
    if (!args.mediaFileIds || args.mediaFileIds.length === 0 || args.mediaFileIds.length > 9) {
      throw new Error('XHS_MEDIA_REQUIRED: 小红书图文需提供 1~9 张 3:4 图片');
    }

    const localPaths: string[] = [];
    for (const fileId of args.mediaFileIds) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      localPaths.push(await ctx.downloadTempFile(fileId));
    }

    await ctx.reportProgress('RUNNING', '正在打开小红书创作者图文发布页');
    await page.goto('https://creator.xiaohongshu.com/publish/publish?target=image', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    let round = 0;
    while (true) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const blocker = await detectXhsBlocker(page);
      if (!blocker) break;
      round += 1;
      if (round > MAX_TAKEOVER_ROUNDS) throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
      const decision = await ctx.requestHumanTakeover(
        blocker,
        '请在桌面端完成小红书扫码或滑块验证后点击「继续执行」',
      );
      if (decision !== 'RESUMED') {
        throw new Error(decision === 'TIMEOUT' ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT' : 'DESKTOP_HUMAN_TAKEOVER_ABORTED');
      }
      await page.waitForLoadState?.('domcontentloaded');
    }

    await ctx.reportProgress('RUNNING', `正在上传 ${localPaths.length} 张小红书图文配图`);
    await page.setInputFiles?.('input[type="file"]', localPaths);
    await page.waitForLoadState?.('networkidle');

    const tagsSuffix =
      args.tags && args.tags.length > 0
        ? `\n\n${args.tags.map((t) => `#${t.replace(/^#/, '')}`).join(' ')}`
        : '';
    await ctx.reportProgress('RUNNING', '正在填充小红书标题与正文');
    await page.fill?.('input[placeholder*="填写标题"], input[placeholder*="标题"]', args.title.slice(0, 20));
    await page.fill?.('[contenteditable="true"], textarea[placeholder*="正文"]', `${args.bodyMarkdown}${tagsSuffix}`);

    let publishedUrl: string | null = null;
    if (args.mode === 'DRAFT') {
      await ctx.reportProgress('RUNNING', '正在保存至小红书草稿箱');
      await page.click?.('button:has-text("暂存离开"), button:has-text("存草稿")');
      await page.waitForLoadState?.('networkidle');
    } else {
      await ctx.reportProgress('RUNNING', '正在提交发布小红书图文笔记');
      await page.click?.('button:has-text("发布")');
      await page.waitForLoadState?.('networkidle');
      const currentUrl = page.url();
      if (/xiaohongshu\.com\/(?:explore|discovery\/item)\/[a-zA-Z0-9]{16,32}/i.test(currentUrl)) {
        publishedUrl = currentUrl;
      }
    }

    await confirmSubmission(ctx, page, args.mode === 'DRAFT', detectXhsBlocker, publishedUrl);
    const evidence = await ctx.captureAndUploadEvidence('xiaohongshu_publish_result');
    return {
      summary:
        args.mode === 'DRAFT'
          ? '已保存至小红书草稿箱'
          : publishedUrl
            ? '已发布小红书图文笔记'
            : '已提交小红书发布（审核中，待自动回查直链）',
      data: {
        draftSaved: args.mode === 'DRAFT',
        publishedUrl,
        needsBackfillUrl: args.mode === 'PUBLISH' && !publishedUrl,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
