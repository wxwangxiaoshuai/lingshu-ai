import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';

export interface SyndicateArticleArgs {
  readonly mode: 'DRAFT' | 'PUBLISH';
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly tags?: readonly string[];
  readonly mediaFileIds?: readonly string[];
}

export interface SyndicatePublishOutput {
  readonly draftSaved: boolean;
  readonly publishedUrl: string | null;
  readonly needsBackfillUrl: boolean;
}

const MAX_TAKEOVER_ROUNDS = 5;

async function detectToutiaoBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/sso\.toutiao\.com|\/auth\/login|\/login/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-modal, .sso-login')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.captcha_verify_container, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
    return null;
  }
  const html = page.content ? await page.content() : '';
  if (/安全验证|滑动验证|captcha_verify_container/i.test(html)) return 'CAPTCHA_REQUIRED';
  return null;
}

/** 933 驱动 1：今日头条图文自动发布/存草稿（toutiao.article，0 积分） */
export const toutiaoArticleDriver: DesktopActionDriver<SyndicateArticleArgs, SyndicatePublishOutput> = {
  actionCode: 'toutiao.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (typeof page.fill !== 'function' || typeof page.click !== 'function') {
      throw new Error('TOUTIAO_ARTICLE_PAGE_UNSUPPORTED');
    }

    await ctx.reportProgress('RUNNING', '正在打开今日头条创作平台');
    await page.goto('https://mp.toutiao.com/profile_v4/graphic/publish', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    let round = 0;
    while (true) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const blocker = await detectToutiaoBlocker(page);
      if (!blocker) break;
      round += 1;
      if (round > MAX_TAKEOVER_ROUNDS) throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
      const decision = await ctx.requestHumanTakeover(
        blocker,
        '请在桌面端窗口完成今日头条登录或安全验证后点击「继续执行」',
      );
      if (decision !== 'RESUMED') {
        throw new Error(decision === 'TIMEOUT' ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT' : 'DESKTOP_HUMAN_TAKEOVER_ABORTED');
      }
      await page.waitForLoadState?.('domcontentloaded');
    }

    await ctx.reportProgress('RUNNING', '正在填充头条文章标题与正文');
    await page.fill('textarea[placeholder*="标题"], input[placeholder*="标题"]', args.title);
    await page.fill('.ProseMirror, [contenteditable="true"]', args.bodyMarkdown);

    if (args.mediaFileIds && args.mediaFileIds.length > 0 && ctx.downloadTempFile && page.setInputFiles) {
      const localPaths: string[] = [];
      for (const fid of args.mediaFileIds.slice(0, 9)) {
        localPaths.push(await ctx.downloadTempFile(fid));
      }
      await page.setInputFiles('input[type="file"]', localPaths);
      await page.waitForLoadState?.('networkidle');
    }

    let publishedUrl: string | null = null;
    if (args.mode === 'DRAFT') {
      await ctx.reportProgress('RUNNING', '正在保存今日头条草稿');
      await page.click('button:has-text("存草稿"), button:has-text("保存草稿")');
      await page.waitForLoadState?.('networkidle');
    } else {
      await ctx.reportProgress('RUNNING', '正在提交发布今日头条文章');
      await page.click('button:has-text("预览并发布"), button:has-text("发布")');
      await page.waitForLoadState?.('networkidle');
      const currentUrl = page.url();
      if (/toutiao\.com\/(?:article\/|i)\d+/i.test(currentUrl)) {
        publishedUrl = currentUrl;
      }
    }

    const evidence = await ctx.captureAndUploadEvidence(
      args.mode === 'DRAFT' ? 'toutiao_draft' : 'toutiao_published',
    );
    return {
      summary: args.mode === 'DRAFT' ? '已保存至今日头条草稿箱' : '已提交今日头条文章发布并存证',
      data: {
        draftSaved: args.mode === 'DRAFT',
        publishedUrl,
        needsBackfillUrl: false,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
