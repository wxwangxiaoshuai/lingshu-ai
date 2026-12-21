import type { DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

/** 同名或无标题的作品不能作为归因凭证。 */
export function matchPublishedLink(rows: readonly { text: string; href: string }[], title: string, limit: number) {
  const expected = title.trim().slice(0, limit);
  if (!expected || !Array.isArray(rows)) return null;
  const urls = new Set(rows.filter(row => row.href && row.text.trim() === expected).map(row => row.href));
  return urls.size === 1 ? [...urls][0] ?? null : null;
}

export async function confirmSubmission(
  ctx: DesktopDriverContext, page: DesktopBrowserPageLike, draft: boolean,
  detect: (page: DesktopBrowserPageLike) => Promise<'LOGIN_EXPIRED' | 'CAPTCHA_REQUIRED' | null>,
  directUrl: string | null,
) {
  const blocker = await detect(page);
  if (blocker) {
    const result = await ctx.requestHumanTakeover(blocker, '请完成平台验证并确认提交结果');
    if (result !== 'RESUMED' || await detect(page)) throw new Error('平台验证未完成');
  }
  // 仅接受可见反馈区域的明确回执，避免把编辑正文里的成功字样当作凭证。
  const receipt = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>(
    '[role="alert"],[role="status"],[role="dialog"],.toast,.message,.publish-result,.success-tip',
  )).filter(el => el.getClientRects().length).map(el => el.innerText).join('\n'));
  const success = draft ? /草稿保存成功|已保存至?草稿箱|保存草稿成功/ : /发布成功|提交成功|已提交审核/;
  if (/失败|拒绝|未通过|违规/.test(receipt) || (!directUrl && !success.test(receipt))) {
    throw new Error('平台未确认提交成功，请核对作品状态');
  }
}
