import type { CommentPlatform, CommentScanMode } from '@lingshu/shared';

/** 四大平台合法域名后缀白名单（防 douyin.com.evil.com 伪造域名） */
export const COMMENT_PLATFORM_DOMAIN_SUFFIXES: Readonly<Record<CommentPlatform, readonly string[]>> = {
  douyin: ['douyin.com', 'iesdouyin.com'],
  xiaohongshu: ['xiaohongshu.com', 'xhslink.com'],
  zhihu: ['zhihu.com'],
  wechat_channels: ['channels.weixin.qq.com'],
};

const CREATOR_COMMENT_FALLBACK_URLS: Readonly<Record<CommentPlatform, string>> = {
  douyin: 'https://creator.douyin.com/creator-micro/interactive/comment',
  xiaohongshu: 'https://creator.xiaohongshu.com/creator/comment',
  wechat_channels: 'https://channels.weixin.qq.com/platform/comment',
  zhihu: 'https://www.zhihu.com/creator/manage/comment',
};

function matchesSuffix(hostname: string, suffix: string): boolean {
  return hostname === suffix || hostname.endsWith(`.${suffix}`);
}

export type CommentTargetValidationResult =
  | { readonly ok: true; readonly platform: CommentPlatform; readonly normalizedUrl: string | null }
  | {
      readonly ok: false;
      readonly code: 'WECHAT_CHANNELS_TARGET_UNSUPPORTED' | 'UNSUPPORTED_URL';
      readonly messageZh: string;
    };

/**
 * 校验评论区巡检目标（域名白名单 + 微信视频号仅支持自家创作者后台边界 BR-02）
 */
export function validateCommentScanTarget(input: {
  readonly mode: CommentScanMode;
  readonly platform?: CommentPlatform;
  readonly workUrl?: string | null;
}): CommentTargetValidationResult {
  const rawUrl = input.workUrl?.trim();
  if (input.mode === 'OWN_WORKS' && !rawUrl) {
    return { ok: true, platform: input.platform ?? 'douyin', normalizedUrl: null };
  }
  if (!rawUrl) {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '请提供有效的抖音、小红书或知乎作品链接。' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '链接格式无效，仅支持抖音、小红书、知乎公开作品链接。' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'UNSUPPORTED_URL', messageZh: '仅支持 http 或 https 协议的作品链接。' };
  }

  const host = parsed.hostname.toLowerCase();
  const detected = (Object.keys(COMMENT_PLATFORM_DOMAIN_SUFFIXES) as CommentPlatform[]).find((p) =>
    COMMENT_PLATFORM_DOMAIN_SUFFIXES[p].some((s) => matchesSuffix(host, s)),
  );
  if (!detected) {
    return {
      ok: false,
      code: 'UNSUPPORTED_URL',
      messageZh: '该域名不在支持白名单内，仅支持抖音、小红书、知乎作品链接。',
    };
  }

  if (detected === 'wechat_channels' && input.mode === 'TARGET_WORK') {
    return {
      ok: false,
      code: 'WECHAT_CHANNELS_TARGET_UNSUPPORTED',
      messageZh:
        '微信视频号暂仅支持在创作者后台只读巡检自家作品评论，您可以让总管家直接扫描您最近发布的视频号作品。',
    };
  }

  return { ok: true, platform: detected, normalizedUrl: parsed.toString() };
}

/** 构造安全外链跳转地址（自家作品优先创作者后台评论页，确保合法 http/https） */
export function resolveSafeCommentTargetUrl(input: {
  readonly platform: CommentPlatform;
  readonly scanMode: CommentScanMode;
  readonly workUrl?: string | null;
}): string {
  const raw = input.workUrl?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        return u.toString();
      }
    } catch {
      // 忽略无效链接，回落平台创作者后台安全链接
    }
  }
  return CREATOR_COMMENT_FALLBACK_URLS[input.platform];
}
