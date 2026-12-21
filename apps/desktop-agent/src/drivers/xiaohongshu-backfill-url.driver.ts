import { matchPublishedLink } from './publication-confirmation.js';
import type { DesktopActionDriver } from './types.js';

export interface BackfillUrlArgs {
  readonly contentId: string;
  readonly expectedTitle: string;
  readonly backfillAttempt: 1 | 2 | 3;
}

export interface BackfillUrlOutput {
  readonly found: boolean;
  readonly publishedUrl: string | null;
  readonly skippedReason?: 'LOGIN_EXPIRED';
}

/** 933 驱动 5：小红书审核中作品直链二次回查（0 积分，登录过期静默跳过不弹窗不报 FAILED） */
export const xiaohongshuBackfillUrlDriver: DesktopActionDriver<BackfillUrlArgs, BackfillUrlOutput> = {
  actionCode: 'xiaohongshu.backfill_url',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    await page.goto('https://creator.xiaohongshu.com/new/note-manager', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    if (/\/login/i.test(page.url()) || ((await page.locatorCount?.('.login-box, .login-container')) ?? 0) > 0) {
      // 正常静默返回，绝不抛异常不弹窗打扰商家，交由 onBackfillUrlSettled 推进下一档
      return {
        summary: '小红书创作者后台登录态过期，已静默跳过本次直链回查',
        data: { found: false, publishedUrl: null, skippedReason: 'LOGIN_EXPIRED' },
        evidenceFileIds: [],
      };
    }

    const candidates = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href*="xiaohongshu.com/explore/"], a[href*="discovery/item/"]'));
      return links.map((a) => ({
        text: (a.textContent ?? '').trim(),
        href: a.getAttribute('href') ?? '',
      }));
    });
    const publishedUrl = matchPublishedLink(candidates, args.expectedTitle, 20);

    const evidenceFileIds = publishedUrl
      ? [(await ctx.captureAndUploadEvidence('xhs_backfill_hit')).fileId]
      : [];
    return {
      summary: publishedUrl ? '已回查到小红书审核通过笔记链接' : '作品仍在审核中，暂未暴露直链',
      data: { found: Boolean(publishedUrl), publishedUrl },
      evidenceFileIds,
    };
  },
};
