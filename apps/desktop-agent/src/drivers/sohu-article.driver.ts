import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';
import type { SyndicateArticleArgs, SyndicatePublishOutput } from './toutiao-article.driver.js';

const MAX_TAKEOVER_ROUNDS = 5;

async function detectSohuBlocker(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/mp\.sohu\.com\/.*login|passport\.sohu\.com/i.test(url)) return 'LOGIN_EXPIRED';
  if (page.locatorCount) {
    if ((await page.locatorCount('.login-box, .passport-login')) > 0) return 'LOGIN_EXPIRED';
    if ((await page.locatorCount('.captcha-modal, iframe[src*="captcha"]')) > 0) return 'CAPTCHA_REQUIRED';
    return null;
  }
  const html = page.content ? await page.content() : '';
  if (/安全验证|滑动验证|请登录搜狐号/i.test(html)) return 'CAPTCHA_REQUIRED';
  return null;
}

/** 933 驱动 2：搜狐号图文自动发布/存草稿（sohu.article，0 积分） */
export const sohuArticleDriver: DesktopActionDriver<SyndicateArticleArgs, SyndicatePublishOutput> = {
  actionCode: 'sohu.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');
    if (typeof page.fill !== 'function' || typeof page.click !== 'function') {
      throw new Error('SOHU_ARTICLE_PAGE_UNSUPPORTED');
    }

    await ctx.reportProgress('RUNNING', '正在打开搜狐号发文页面');
    await page.goto('https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    let round = 0;
    while (true) {
      if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
      const blocker = await detectSohuBlocker(page);
      if (!blocker) break;
      round += 1;
      if (round > MAX_TAKEOVER_ROUNDS) throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
      const decision = await ctx.requestHumanTakeover(
        blocker,
        '请在桌面端窗口完成搜狐号登录或安全验证后点击「继续执行」',
      );
      if (decision !== 'RESUMED') {
        throw new Error(decision === 'TIMEOUT' ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT' : 'DESKTOP_HUMAN_TAKEOVER_ABORTED');
      }
      await page.waitForLoadState?.('domcontentloaded');
    }

    await ctx.reportProgress('RUNNING', '正在填充搜狐号标题与正文');
    await page.fill('input[placeholder*="标题"], textarea[placeholder*="标题"]', args.title);
    await page.fill('[contenteditable="true"], .ql-editor', args.bodyMarkdown);

    let publishedUrl: string | null = null;
    if (args.mode === 'DRAFT') {
      await ctx.reportProgress('RUNNING', '正在保存搜狐号草稿');
      await page.click('button:has-text("存草稿"), button:has-text("保存草稿")');
      await page.waitForLoadState?.('networkidle');
    } else {
      await ctx.reportProgress('RUNNING', '正在提交发布搜狐号文章');
      await page.click('button:has-text("发布")');
      await page.waitForLoadState?.('networkidle');
      const currentUrl = page.url();
      if (/sohu\.com\/a\/\d+_\d+/i.test(currentUrl)) {
        publishedUrl = currentUrl;
      }
    }

    const evidence = await ctx.captureAndUploadEvidence(
      args.mode === 'DRAFT' ? 'sohu_draft' : 'sohu_published',
    );
    return {
      summary: args.mode === 'DRAFT' ? '已保存至搜狐号草稿箱' : '已提交搜狐号文章发布并存证',
      data: {
        draftSaved: args.mode === 'DRAFT',
        publishedUrl,
        needsBackfillUrl: false,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
