import { matchPublishedLink } from './publication-confirmation.js';
import type { DesktopActionDriver } from './types.js';
import type { BackfillUrlArgs, BackfillUrlOutput } from './xiaohongshu-backfill-url.driver.js';

/** 933 驱动 6：抖音图文审核中作品直链二次回查（0 积分，登录过期静默跳过不弹窗不报 FAILED） */
export const douyinBackfillUrlDriver: DesktopActionDriver<BackfillUrlArgs, BackfillUrlOutput> = {
  actionCode: 'douyin.backfill_url',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    await page.goto('https://creator.douyin.com/creator-micro/content/manage', {
      waitUntil: 'domcontentloaded',
      timeout: 30_000,
    });
    if (/\/login|creator\.douyin\.com\/$/i.test(page.url()) || ((await page.locatorCount?.('.login-modal, .qrcode-login')) ?? 0) > 0) {
      return {
        summary: '抖音创作者后台登录态过期，已静默跳过本次直链回查',
        data: { found: false, publishedUrl: null, skippedReason: 'LOGIN_EXPIRED' },
        evidenceFileIds: [],
      };
    }

    const candidates = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('a[href*="douyin.com/note/"], a[href*="douyin.com/video/"]'));
      return links.map((a) => ({
        text: (a.textContent ?? '').trim(),
        href: a.getAttribute('href') ?? '',
      }));
    });
    const publishedUrl = matchPublishedLink(candidates, args.expectedTitle, 30);

    const evidenceFileIds = publishedUrl
      ? [(await ctx.captureAndUploadEvidence('douyin_backfill_hit')).fileId]
      : [];
    return {
      summary: publishedUrl ? '已回查到抖音审核通过图文链接' : '作品仍在审核中，暂未暴露直链',
      data: { found: Boolean(publishedUrl), publishedUrl },
      evidenceFileIds,
    };
  },
};
