import type { CommentPlatform, CommentScanMode, RawScannedComment } from '@lingshu/shared';
import {
  createJsonCaptureBuffer,
  getIntelPlatformLabel,
  guardLoginOrRisk,
  humanPause,
} from './intel-capture-kit.js';
import type { DesktopActionDriver, DesktopBrowserPageLike } from './types.js';

export interface CommentsScanArgs {
  readonly batchId?: string;
  readonly platform: CommentPlatform;
  readonly mode: CommentScanMode;
  readonly workUrl?: string | null;
  readonly maxComments?: number;
}

export interface CommentsScanOutput {
  readonly platform: CommentPlatform;
  readonly mode: CommentScanMode;
  readonly workId?: string;
  readonly workTitle?: string;
  readonly workAuthorName?: string;
  readonly riskCircuitOpen: boolean;
  readonly comments: readonly RawScannedComment[];
}

const CREATOR_COMMENT_URLS: Readonly<Record<CommentPlatform, string>> = {
  douyin: 'https://creator.douyin.com/creator-micro/interactive/comment',
  xiaohongshu: 'https://creator.xiaohongshu.com/creator/comment',
  wechat_channels: 'https://channels.weixin.qq.com/platform/comment',
  zhihu: 'https://www.zhihu.com/creator/manage/comment',
};

const PLATFORM_JSON_MATCHERS: Readonly<Record<CommentPlatform, readonly RegExp[]>> = {
  douyin: [/\/aweme\/v1\/web\/comment\/list/i, /\/creator\/.*comment/i],
  xiaohongshu: [/\/api\/sns\/web\/v2\/comment\/page/i, /\/api\/galaxy\/creator\/comment/i],
  zhihu: [/\/api\/v4\/(?:answers|articles)\/[^/]+\/root_comments/i, /\/api\/v4\/comment_v5\//i],
  wechat_channels: [/\/cgi-bin\/mmfinderassistant-bin\/comment/i],
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function pickStr(obj: Record<string, unknown> | null, ...keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return undefined;
}

function pickInt(obj: Record<string, unknown> | null, ...keys: string[]): number {
  if (!obj) return 0;
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.trunc(val);
    if (typeof val === 'string' && /^\d+$/.test(val.trim())) return Number(val.trim());
  }
  return 0;
}

/** 从四大平台评论接口 JSON 响应中提取标准化评论列表（容错解析） */
export function extractCommentsFromPackets(
  platform: CommentPlatform,
  packets: ReadonlyArray<{ readonly url: string; readonly data: unknown }>,
  fallbackWorkUrl: string,
): RawScannedComment[] {
  const out: RawScannedComment[] = [];
  for (const pkt of packets) {
    const root = asRecord(pkt.data);
    if (!root) continue;
    const dataNode = asRecord(root.data) ?? root;
    const listCandidate =
      dataNode.comments ??
      dataNode.comment_list ??
      dataNode.items ??
      root.comments ??
      root.data;
    if (!Array.isArray(listCandidate)) continue;

    for (const rawItem of listCandidate) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const userObj = asRecord(item.user) ?? asRecord(item.user_info) ?? asRecord(item.author) ?? null;
      const text = pickStr(item, 'text', 'content', 'comment_text', 'commentContent');
      const authorNickname =
        pickStr(userObj, 'nickname', 'name', 'nick_name') ??
        pickStr(item, 'authorNickname', 'author_nickname', 'nickname') ??
        '公域用户';
      if (!text) continue;

      out.push({
        externalCommentId: pickStr(item, 'cid', 'id', 'comment_id', 'commentId') ?? null,
        workId: pickStr(item, 'aweme_id', 'note_id', 'object_id', 'workId') ?? undefined,
        workUrl: pickStr(item, 'work_url', 'workUrl') ?? fallbackWorkUrl,
        workTitle: pickStr(item, 'work_title', 'workTitle', 'title') ?? undefined,
        authorNickname,
        externalAccountId:
          pickStr(userObj, 'sec_uid', 'uid', 'user_id', 'id') ??
          pickStr(item, 'externalAccountId') ??
          null,
        ipLocation:
          pickStr(item, 'ip_label', 'ip_location', 'ipLocation') ??
          pickStr(userObj, 'ip_location') ??
          null,
        commentText: text.slice(0, 1000),
        likeCount: pickInt(item, 'digg_count', 'like_count', 'likeCount', 'vote_count'),
        replyCount: pickInt(item, 'reply_comment_total', 'sub_comment_count', 'replyCount'),
      });
    }
  }
  return out;
}

/** DOM 兜底提取（网络拦截为空时执行只读读取） */
async function extractCommentsFromDomFallback(
  page: DesktopBrowserPageLike,
  fallbackWorkUrl: string,
): Promise<RawScannedComment[]> {
  try {
    const rawList = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll('[data-e2e="comment-item"], .comment-item, .CommentItemV2, [class*="comment-item"]'),
      ).slice(0, 60);
      return nodes
        .map((el) => {
          const author =
            el.querySelector('[class*="name"], [class*="author"], a')?.textContent?.trim() || '公域用户';
          const text =
            el.querySelector('[class*="content"], [class*="text"], p')?.textContent?.trim() ||
            el.textContent?.trim() ||
            '';
          const ip = el.querySelector('[class*="ip"], [class*="location"]')?.textContent?.trim() || null;
          return { authorNickname: author.slice(0, 80), commentText: text.slice(0, 600), ipLocation: ip };
        })
        .filter((x) => x.commentText.length > 0);
    });
    return (Array.isArray(rawList) ? rawList : []).map((r) => ({
      authorNickname: r.authorNickname,
      commentText: r.commentText,
      ipLocation: r.ipLocation,
      workUrl: fallbackWorkUrl,
      likeCount: 0,
      replyCount: 0,
    }));
  } catch {
    return [];
  }
}

/**
 * Feature 924：桌面端公域评论区只读巡检 Driver（comments.scan）
 * - 严守 BR-01/BR-02：纯只读，视频号强制仅允许 OWN_WORKS 创作者后台；
 * - 严守 BR-07：遇强风控立即熔断停手，保留已抓取样本正常回传（riskCircuitOpen: true）。
 */
export const commentsScanDriver: DesktopActionDriver<CommentsScanArgs, CommentsScanOutput> = {
  actionCode: 'comments.scan',
  scope: 'BROWSER_SLOT',
  async execute(ctx, args) {
    if (args.platform === 'wechat_channels' && args.mode === 'TARGET_WORK') {
      throw new Error('微信视频号暂仅支持在创作者后台只读巡检自家作品评论');
    }
    const page = ctx.page;
    if (!page) {
      throw new Error('当前桌面执行端未提供可用浏览器页面上下文');
    }

    const platformLabel = getIntelPlatformLabel(args.platform);
    const maxComments = Math.min(Math.max(args.maxComments ?? 50, 10), 300);
    const targetUrl = args.workUrl?.trim() || CREATOR_COMMENT_URLS[args.platform];
    const capture = createJsonCaptureBuffer(page, PLATFORM_JSON_MATCHERS[args.platform], 40);

    let riskCircuitOpen = false;
    let workTitle = args.mode === 'OWN_WORKS' ? `${platformLabel}自家近期作品评论区` : `${platformLabel}作品评论区`;

    try {
      await ctx.reportProgress('RUNNING', `正在打开${platformLabel}评论区（只读巡检）`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
      await humanPause(900, 1800, ctx.signal);

      const pageTitle = await page.title().catch(() => '');
      if (pageTitle.trim()) workTitle = pageTitle.trim().slice(0, 180);

      const maxScrollRounds = Math.min(10, Math.ceil(maxComments / 20));
      for (let round = 0; round < maxScrollRounds; round += 1) {
        if (ctx.signal.aborted) break;
        const riskState = await guardLoginOrRisk(ctx, page, args.platform);
        if (riskState === 'RISK_CIRCUIT_OPEN') {
          // 严守 BR-07：立即停手不抛异常，保留已抓样本正常结算
          riskCircuitOpen = true;
          break;
        }
        const capturedSoFar = extractCommentsFromPackets(args.platform, capture.getPackets(), targetUrl);
        if (capturedSoFar.length >= maxComments) break;

        if (page.scrollBy) {
          await page.scrollBy(720);
        }
        await humanPause(900, 2100, ctx.signal);
      }

      let collected = extractCommentsFromPackets(args.platform, capture.getPackets(), targetUrl);
      if (collected.length === 0) {
        collected = await extractCommentsFromDomFallback(page, targetUrl);
      }

      const trimmed = collected.slice(0, maxComments);
      const summary = riskCircuitOpen
        ? `${platformLabel}触发平台安全保护，已立即停手并为您保留已采集的 ${trimmed.length} 条评论`
        : `已完成${platformLabel}评论区只读巡检，共采集 ${trimmed.length} 条评论`;

      return {
        summary,
        data: {
          platform: args.platform,
          mode: args.mode,
          workTitle,
          riskCircuitOpen,
          comments: trimmed,
        },
        evidenceFileIds: [],
      };
    } finally {
      capture.dispose();
    }
  },
};
