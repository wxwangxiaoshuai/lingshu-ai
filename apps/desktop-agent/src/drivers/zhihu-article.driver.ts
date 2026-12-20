import fs from 'node:fs/promises';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';

export interface ZhihuArticleArgs {
  readonly mode: 'DRAFT' | 'PUBLISH';
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly imageFileIds?: readonly string[];
}

export interface ZhihuArticleOutput {
  readonly articleUrl: string;
  readonly mode: 'DRAFT' | 'PUBLISH';
}

const MAX_TAKEOVER_ROUNDS = 5;
const LOGIN_SELECTORS = ['.SignFlow', 'form[action*="signin"]', '.Login-content'];
const CAPTCHA_SELECTORS = ['.Captcha-container', 'iframe[src*="captcha"]', '[data-za-detail-view-element_name="Captcha"]'];

/** 使用 DOM 选择器精准检测登录墙或安全验证（避免对整页 HTML 正则误报） */
async function detectLoginOrCaptcha(page: DesktopBrowserPageLike): Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null> {
  const url = page.url();
  if (/\/signin|\/login|account\.zhihu\.com/i.test(url)) {
    return 'LOGIN_EXPIRED';
  }
  if (page.locatorCount) {
    for (const sel of LOGIN_SELECTORS) {
      if ((await page.locatorCount(sel)) > 0) return 'LOGIN_EXPIRED';
    }
    for (const sel of CAPTCHA_SELECTORS) {
      if ((await page.locatorCount(sel)) > 0) return 'CAPTCHA_REQUIRED';
    }
    return null;
  }
  // 无 locatorCount 的轻量测试替身回退：仅检测可见验证提示而非宽松单词
  const html = page.content ? await page.content() : '';
  if (/请完成安全验证|滑动拼图验证|Captcha-container/i.test(html)) {
    return 'CAPTCHA_REQUIRED';
  }
  return null;
}

/** 标杆 Driver 2：知乎图文草稿/发布（zhihu.article），严禁破解滑块/验证码，命中即唤人接管 */
export const zhihuArticleDriver: DesktopActionDriver<ZhihuArticleArgs, ZhihuArticleOutput> = {
  actionCode: 'zhihu.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('ZHIHU_ARTICLE_MISSING_PAGE');
    if (typeof page.fill !== 'function' || typeof page.click !== 'function') {
      throw new Error('ZHIHU_ARTICLE_PAGE_UNSUPPORTED');
    }

    const onAbort = () => {
      void page.close().catch(() => {});
    };
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    const tempImagePaths: string[] = [];

    try {
      await ctx.reportProgress('RUNNING', '正在打开知乎写作页');
      await page.goto('https://zhuanlan.zhihu.com/write', {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });

      let takeoverRound = 0;
      while (true) {
        if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
        const blocker = await detectLoginOrCaptcha(page);
        if (!blocker) break;
        takeoverRound += 1;
        if (takeoverRound > MAX_TAKEOVER_ROUNDS) {
          throw new Error('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
        }
        const decision = await ctx.requestHumanTakeover(
          blocker,
          '请在弹出的浏览器窗口中完成知乎登录或安全验证，完成后点击「继续执行」',
        );
        if (decision !== 'RESUMED') {
          throw new Error(
            decision === 'TIMEOUT'
              ? 'DESKTOP_HUMAN_TAKEOVER_TIMEOUT'
              : 'DESKTOP_HUMAN_TAKEOVER_ABORTED',
          );
        }
        await page.waitForLoadState?.('domcontentloaded');
      }

      await ctx.reportProgress('RUNNING', '正在填充文章标题与正文');
      await page.fill('[placeholder*="请输入标题"]', args.title);
      await page.fill('[contenteditable="true"]', args.bodyMarkdown);

      if (args.imageFileIds && args.imageFileIds.length > 0) {
        if (!ctx.downloadTempFile || !page.setInputFiles) {
          throw new Error('ZHIHU_IMAGE_UPLOAD_UNSUPPORTED');
        }
        await ctx.reportProgress('RUNNING', `正在上传 ${args.imageFileIds.length} 张配图`);
        for (const fid of args.imageFileIds) {
          if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
          const localPath = await ctx.downloadTempFile(fid);
          tempImagePaths.push(localPath);
        }
        await page.setInputFiles('input[type="file"]', tempImagePaths);
        await page.waitForLoadState?.('networkidle');
      }

      if (args.mode === 'PUBLISH') {
        await ctx.reportProgress('RUNNING', '正在提交发布知乎文章');
        await page.click('button:has-text("发布")');
        if (page.waitForURL) {
          await page.waitForURL(/zhuanlan\.zhihu\.com\/p\/\d+/, { timeout: 15_000 });
        } else {
          await page.waitForLoadState?.('networkidle');
        }
      } else {
        await ctx.reportProgress('RUNNING', '正在保存知乎草稿箱');
        await page.waitForLoadState?.('networkidle');
      }

      const evidence = await ctx.captureAndUploadEvidence(
        args.mode === 'PUBLISH' ? 'zhihu_published' : 'zhihu_draft',
      );
      return {
        summary:
          args.mode === 'PUBLISH'
            ? '知乎文章已发布并完成全页存证'
            : '知乎图文已保存至草稿箱并完成存证',
        data: { articleUrl: page.url(), mode: args.mode },
        evidenceFileIds: [evidence.fileId],
      };
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      await Promise.allSettled(tempImagePaths.map((p) => fs.unlink(p)));
    }
  },
};
