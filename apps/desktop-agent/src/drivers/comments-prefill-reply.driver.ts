import type { CommentPlatform } from '@lingshu/shared';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';

export interface CommentsPrefillArgs {
  readonly platform: CommentPlatform;
  readonly targetCommentUrl: string;
  readonly authorNickname: string;
  readonly commentSnippet: string;
  readonly replyText: string;
}

export interface CommentsPrefillOutput {
  readonly prefilled: boolean;
  readonly fallbackReasonZh?: string;
}

const REPLY_BOX_SELECTORS: Readonly<Record<CommentPlatform, readonly string[]>> = {
  douyin: ['[data-e2e="comment-input"] [contenteditable="true"]', 'textarea[placeholder*="回复"]', 'div[contenteditable="true"]'],
  xiaohongshu: ['#content-textarea', 'p.content-input[contenteditable="true"]', 'textarea[placeholder*="回复"]'],
  zhihu: ['.CommentEditorV2 [contenteditable="true"]', 'textarea[placeholder*="回复"]'],
  wechat_channels: ['textarea[placeholder*="回复"]', '[contenteditable="true"]'],
};

async function findVisibleReplyInputSelector(
  page: DesktopBrowserPageLike,
  platform: CommentPlatform,
): Promise<string | null> {
  const candidates = REPLY_BOX_SELECTORS[platform];
  for (const sel of candidates) {
    if (page.locatorCount) {
      const count = await page.locatorCount(sel).catch(() => 0);
      if (count > 0) return sel;
    } else {
      return sel;
    }
  }
  return null;
}

/**
 * Feature 924：桌面端辅助定位预填草稿 Driver（comments.prefill_reply）
 *
 * 【绝对安全红线 BR-01】：
 * 本文件仅负责打开目标评论页并向草稿输入框填充话术（page.fill），
 * 物理上严禁包含任何发送/提交按钮选择器、click('发送') 或键盘 Enter 提交动作，
 * 必须由商家肉眼核对后人工点击发送。定位或填充失败时无感回退轻路径。
 */
export const commentsPrefillReplyDriver: DesktopActionDriver<CommentsPrefillArgs, CommentsPrefillOutput> = {
  actionCode: 'comments.prefill_reply',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    const page = ctx.page;
    if (!page || !page.fill) {
      return {
        summary: '当前桌面端页面上下文不可用，已自动回退为复制话术',
        data: {
          prefilled: false,
          fallbackReasonZh: '桌面端页面上下文不可用，已自动复制话术供手动粘贴',
        },
        evidenceFileIds: [],
      };
    }

    try {
      await ctx.reportProgress('RUNNING', '正在打开评论页并定位草稿输入框');
      await page.goto(args.targetCommentUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 });

      const inputSelector = await findVisibleReplyInputSelector(page, args.platform);
      if (!inputSelector) {
        return {
          summary: '未能在当前页面找到回复输入框，已自动回退轻路径',
          data: {
            prefilled: false,
            fallbackReasonZh: '页面结构变化或评论已沉底，已自动复制话术供手动粘贴',
          },
          evidenceFileIds: [],
        };
      }

      // 仅填入草稿框，绝不触发任何发送或提交动作
      await page.fill(inputSelector, args.replyText);

      return {
        summary: '已为您定位评论并填入草稿，请肉眼核对后手动点击发送',
        data: { prefilled: true },
        evidenceFileIds: [],
      };
    } catch {
      return {
        summary: '桌面端定位异常，已自动回退轻路径',
        data: {
          prefilled: false,
          fallbackReasonZh: '页面结构变化或网络波动，已自动复制话术供手动粘贴',
        },
        evidenceFileIds: [],
      };
    }
  },
};
