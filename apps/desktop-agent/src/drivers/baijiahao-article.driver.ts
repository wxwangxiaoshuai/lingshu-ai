import {waitPublication} from './publication-result.js';
import type { DesktopActionDriver } from './types.js';

export interface BaijiahaoArticleArgs {
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly publishMode: 'AUTO_PUBLISH' | 'DRAFT';
}

export interface BaijiahaoArticleOutput {
  readonly publishedUrl:string|null;
  readonly publishMode: 'AUTO_PUBLISH' | 'DRAFT';
}

/** 百家号图文系统内发布驱动（baijiahao.article，遇登录/验证码自动唤人接管） */
export const baijiahaoArticleDriver: DesktopActionDriver<BaijiahaoArticleArgs, BaijiahaoArticleOutput> = {
  actionCode: 'baijiahao.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BAIJIAHAO_MISSING_PAGE');

    await ctx.reportProgress('RUNNING', '正在打开百家号发文编辑器');
    await page.goto('https://baijiahao.baidu.com/builder/rc/edit?type=news', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });

    if (/login|passport\.baidu\.com/i.test(page.url())) {
      const decision = await ctx.requestHumanTakeover(
        'LOGIN_EXPIRED',
        '请在浏览器中完成百家号登录，完成后点击「继续执行」',
      );
      if (decision !== 'RESUMED') throw new Error(`BAIJIAHAO_TAKEOVER_${decision}`);
    }

    if (typeof page.fill === 'function') {
      await page.fill('input[placeholder*="标题"], textarea[placeholder*="标题"]', args.title);
      await page.fill('[contenteditable="true"], textarea[name="content"]', args.bodyMarkdown);
    }
    if (typeof page.click === 'function') {
      const selector = args.publishMode === 'AUTO_PUBLISH' ? 'button[data-action="publish"]' : 'button[data-action="draft"]';
      await page.click(selector);
    }

    if(!await waitPublication(ctx,args.publishMode==='AUTO_PUBLISH'?/发布成功|已发布成功/:/草稿保存成功|已存入草稿箱/))throw Error('PUBLISH_NOT_CONFIRMED');
    const evidence = await ctx.captureAndUploadEvidence('baijiahao_publish');
    return {
      summary: args.publishMode === 'AUTO_PUBLISH' ? `百家号已发布：${args.title}` : `百家号草稿已保存：${args.title}`,
      data: { publishedUrl:/^https:\/\/baijiahao\.baidu\.com\/s\?/.test(page.url())?page.url():null, publishMode: args.publishMode },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
