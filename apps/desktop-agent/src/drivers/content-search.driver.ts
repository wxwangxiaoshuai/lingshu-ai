import type { DesktopActionDriver } from './types.js';
import {
  createJsonCaptureBuffer,
  formatRiskCircuitMessage,
  getIntelPlatformLabel,
  guardLoginOrRisk,
  humanPause,
  parseMetricCount,
  type CapturedJsonPacket,
} from './intel-capture-kit.js';

export interface ContentSearchArgs {
  readonly platform: 'douyin' | 'xiaohongshu' | 'zhihu';
  readonly keyword: string;
  readonly sortBy?: 'general' | 'latest' | 'most_liked';
  readonly maxItems?: number;
  readonly otherOnlinePlatforms?: readonly string[];
  readonly accountLabel?: string;
}

export interface ContentSearchWorkItem {
  readonly workId: string;
  readonly title: string;
  readonly url: string;
  readonly authorName: string;
  readonly authorProfileUrl?: string;
  readonly publishedAtIso: string | null;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly plays: number | null;
}

export interface ContentSearchOutput {
  readonly platform: 'douyin' | 'xiaohongshu' | 'zhihu';
  readonly keyword: string;
  readonly riskCircuitOpen?: boolean;
  readonly degradedNotice?: string;
  readonly items: readonly ContentSearchWorkItem[];
}

const SEARCH_URL_MATCHERS: Readonly<Record<ContentSearchArgs['platform'], readonly RegExp[]>> = {
  douyin: [/aweme\/v1\/web\/general\/search/i, /aweme\/v1\/web\/search\/item/i],
  xiaohongshu: [/api\/sns\/web\/v1\/search\/notes/i],
  zhihu: [/api\/v4\/search_v3/i],
};

function buildSearchEntryUrl(platform: ContentSearchArgs['platform'], keyword: string): string {
  const q = encodeURIComponent(keyword);
  if (platform === 'douyin') return `https://www.douyin.com/search/${q}?type=video`;
  if (platform === 'xiaohongshu') return `https://www.xiaohongshu.com/search_result?keyword=${q}`;
  return `https://www.zhihu.com/search?type=content&q=${q}`;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

/** 从拦截到的底层网络 JSON 报文提取标准化作品列表（优先于易变 DOM） */
export function extractSearchItemsFromPackets(
  platform: ContentSearchArgs['platform'],
  packets: readonly CapturedJsonPacket[],
  maxItems: number,
): ContentSearchWorkItem[] {
  const out: ContentSearchWorkItem[] = [];
  const seen = new Set<string>();

  for (const pkt of packets) {
    const root = asObj(pkt.data);
    if (!root) continue;

    if (platform === 'douyin') {
      const list = Array.isArray(root['data']) ? root['data'] : [];
      for (const entry of list) {
        const aweme = asObj(asObj(entry)?.['aweme_info']) ?? asObj(entry);
        const awemeId = String(aweme?.['aweme_id'] ?? '').trim();
        if (!aweme || !awemeId || seen.has(awemeId)) continue;
        seen.add(awemeId);
        const author = asObj(aweme['author']);
        const stats = asObj(aweme['statistics']);
        const createTime = typeof aweme['create_time'] === 'number' ? aweme['create_time'] * 1000 : null;
        out.push({
          workId: awemeId,
          title: String(aweme['desc'] ?? '抖音视频').trim().slice(0, 200) || '抖音视频',
          url: `https://www.douyin.com/video/${awemeId}`,
          authorName: String(author?.['nickname'] ?? '抖音作者').trim().slice(0, 80) || '抖音作者',
          ...(typeof author?.['sec_uid'] === 'string' && author['sec_uid']
            ? { authorProfileUrl: `https://www.douyin.com/user/${author['sec_uid']}` }
            : {}),
          publishedAtIso: createTime ? new Date(createTime).toISOString() : null,
          likes: parseMetricCount(stats?.['digg_count']),
          collects: parseMetricCount(stats?.['collect_count']),
          comments: parseMetricCount(stats?.['comment_count']),
          plays: parseMetricCount(stats?.['play_count']),
        });
      }
    } else if (platform === 'xiaohongshu') {
      const items = Array.isArray(asObj(root['data'])?.['items']) ? (asObj(root['data'])!['items'] as unknown[]) : [];
      for (const entry of items) {
        const obj = asObj(entry);
        const noteCard = asObj(obj?.['note_card']) ?? obj;
        const noteId = String(obj?.['id'] ?? noteCard?.['note_id'] ?? '').trim();
        if (!noteCard || !noteId || seen.has(noteId)) continue;
        seen.add(noteId);
        const user = asObj(noteCard['user']);
        const interact = asObj(noteCard['interact_info']);
        out.push({
          workId: noteId,
          title: String(noteCard['display_title'] ?? noteCard['title'] ?? '小红书笔记').trim().slice(0, 200),
          url: `https://www.xiaohongshu.com/explore/${noteId}`,
          authorName: String(user?.['nickname'] ?? '小红书博主').trim().slice(0, 80),
          ...(typeof user?.['user_id'] === 'string' && user['user_id']
            ? { authorProfileUrl: `https://www.xiaohongshu.com/user/profile/${user['user_id']}` }
            : {}),
          publishedAtIso: null,
          likes: parseMetricCount(interact?.['liked_count']),
          collects: parseMetricCount(interact?.['collected_count']),
          comments: parseMetricCount(interact?.['comment_count']),
          plays: null,
        });
      }
    } else if (platform === 'zhihu') {
      const list = Array.isArray(root['data']) ? root['data'] : [];
      for (const entry of list) {
        const obj = asObj(asObj(entry)?.['object']) ?? asObj(entry);
        const id = String(obj?.['id'] ?? '').trim();
        if (!obj || !id || seen.has(id)) continue;
        seen.add(id);
        const author = asObj(obj['author']);
        const rawTitle = String(obj['title'] ?? asObj(obj['question'])?.['name'] ?? '知乎内容')
          .replace(/<[^>]+>/g, '')
          .trim();
        const rawUrl = String(obj['url'] ?? '').replace('api.zhihu.com/articles', 'zhuanlan.zhihu.com/p');
        out.push({
          workId: id,
          title: rawTitle.slice(0, 200) || '知乎内容',
          url: /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://www.zhihu.com/question/${id}`,
          authorName: String(author?.['name'] ?? '知乎答主').trim().slice(0, 80),
          publishedAtIso: typeof obj['updated_time'] === 'number' ? new Date(obj['updated_time'] * 1000).toISOString() : null,
          likes: parseMetricCount(obj['voteup_count']),
          collects: null,
          comments: parseMetricCount(obj['comment_count']),
          plays: null,
        });
      }
    }
    if (out.length >= maxItems) break;
  }

  return out.slice(0, maxItems);
}

/** 925 站内搜爆款抗脆驱动（content.search：网络 JSON 拦截为主 + DOM 兜底） */
export const contentSearchDriver: DesktopActionDriver<ContentSearchArgs, ContentSearchOutput> = {
  actionCode: 'content.search',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    const platformLabel = getIntelPlatformLabel(args.platform);
    const maxItems = Math.min(10, Math.max(1, args.maxItems ?? 10));
    const capture = createJsonCaptureBuffer(page, SEARCH_URL_MATCHERS[args.platform]);

    try {
      await ctx.reportProgress('RUNNING', `正在${platformLabel}站内搜索「${args.keyword}」`);
      await page.goto(buildSearchEntryUrl(args.platform, args.keyword), {
        waitUntil: 'domcontentloaded',
        timeout: 30_000,
      });

      const riskState = await guardLoginOrRisk(ctx, page, args.platform);
      if (riskState === 'RISK_CIRCUIT_OPEN') {
        const notice = formatRiskCircuitMessage(args.platform);
        return {
          summary: notice,
          data: {
            platform: args.platform,
            keyword: args.keyword,
            riskCircuitOpen: true,
            degradedNotice: notice,
            items: [],
          },
          evidenceFileIds: [],
        };
      }

      await humanPause(800, 1_500, ctx.signal);
      if (page.scrollBy) {
        await page.scrollBy(600).catch(() => {});
      }

      let items = extractSearchItemsFromPackets(args.platform, capture.getPackets(), maxItems);

      // JSON 未命中时回退 DOM 提取
      if (items.length === 0) {
        const domItems = await page
          .evaluate(() => {
            const links = Array.from(document.querySelectorAll('a[href]')).slice(0, 40);
            return links
              .map((el, idx) => ({
                workId: `dom_${idx + 1}`,
                title: (el.textContent ?? '').trim().slice(0, 120),
                url: (el as HTMLAnchorElement).href,
                authorName: '站内作者',
                publishedAtIso: null,
                likes: null,
                collects: null,
                comments: null,
                plays: null,
              }))
              .filter((x) => x.title.length >= 6 && /^https?:\/\//i.test(x.url));
          })
          .catch(() => [] as ContentSearchWorkItem[]);
        items = Array.isArray(domItems) ? domItems.slice(0, maxItems) : [];
      }

      return {
        summary: `已在${platformLabel}站内检索到 ${items.length} 条相关爆款`,
        data: { platform: args.platform, keyword: args.keyword, items },
        evidenceFileIds: [],
      };
    } finally {
      capture.dispose();
    }
  },
};
