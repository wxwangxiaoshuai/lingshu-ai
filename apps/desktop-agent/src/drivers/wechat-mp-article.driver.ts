import {waitPublication} from './publication-result.js';
import type { DesktopActionDriver } from './types.js';

export interface WechatMpArticleArgs {
  readonly title: string;
  readonly bodyMarkdown: string;
  readonly publishMode: 'WECHAT_MASS_SEND' | 'WECHAT_DRAFT_ONLY';
}

export interface WechatMpArticleOutput {
  readonly publishedUrl: string|null;
  readonly publishMode: 'WECHAT_MASS_SEND' | 'WECHAT_DRAFT_ONLY';
  readonly draftSaved: boolean;
}

/**
 * 微信公众号系统内一键群发 / 仅存草稿驱动（wechat_mp.article）：
 * 遇微信官方管理员扫码验证时走 NEED_HUMAN 推送短效二维码至工作台内完成，不脱离灵枢系统。
 */
export const wechatMpArticleDriver: DesktopActionDriver<WechatMpArticleArgs, WechatMpArticleOutput> = {
  actionCode: 'wechat_mp.article',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('WECHAT_MP_MISSING_PAGE');

    await ctx.reportProgress('RUNNING', '正在打开微信公众号图文编辑器');
    await page.goto('https://mp.weixin.qq.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });

    const html = page.content ? await page.content() : '';
    if (/扫码登录|管理员扫码验证|qrcode/i.test(html)) {
      const decision = await ctx.requestHumanTakeover(
        'CAPTCHA_REQUIRED',
        '请在桌面端公众号页面完成管理员登录验证后继续',
      );
      if (decision !== 'RESUMED') throw new Error(`WECHAT_MP_TAKEOVER_${decision}`);
    }

    if (typeof page.fill === 'function') {
      await page.fill('#title, input[placeholder*="标题"]', args.title);
      await page.fill('[contenteditable="true"]', args.bodyMarkdown);
    }

    const isMassSend = args.publishMode === 'WECHAT_MASS_SEND';
    if (typeof page.click === 'function') {
      await page.click(isMassSend ? '#js_send, button[data-action="mass_send"]' : '#js_submit, button[data-action="save_draft"]');
    }

    const confirmed=await waitPublication(ctx,isMassSend?/群发成功|已群发/:/保存成功|已保存到草稿箱/);
    if(!confirmed)throw Error('PUBLISH_NOT_CONFIRMED');
    const evidence = await ctx.captureAndUploadEvidence(isMassSend ? 'wechat_mp_mass_send' : 'wechat_mp_draft');
    return {
      summary: isMassSend ? `微信公众号已完成正式群发：${args.title}` : `微信公众号已保存草稿：${args.title}`,
      data: {
        publishedUrl: /^https:\/\/mp\.weixin\.qq\.com\/s[/?]/.test(page.url())?page.url():null,
        publishMode: args.publishMode,
        draftSaved: !isMassSend,
      },
      evidenceFileIds: [evidence.fileId],
    };
  },
};
