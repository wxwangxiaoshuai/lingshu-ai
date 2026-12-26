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

export interface ContentInspectArgs {
  readonly platform: 'douyin' | 'xiaohongshu' | 'zhihu';
  readonly url: string;
}

export interface ContentInspectOutput {
  readonly platform: 'douyin' | 'xiaohongshu' | 'zhihu';
  readonly url: string;
  readonly visibility: 'AVAILABLE' | 'UNAVAILABLE';
  readonly riskCircuitOpen?: boolean;
  readonly title: string;
  readonly authorName: string;
  readonly authorProfileUrl?: string;
  readonly publishedAtLabel?: string;
  readonly plays: number | null;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly bodyText: string;
  readonly topComments: readonly string[];
}

const INSPECT_URL_MATCHERS: Readonly<Record<ContentInspectArgs['platform'], readonly RegExp[]>> = {
  douyin: [/aweme\/v1\/web\/aweme\/detail/i, /aweme\/v1\/web\/comment\/list/i],
  xiaohongshu: [/api\/sns\/web\/v1\/feed/i, /api\/sns\/web\/v2\/comment\/page/i],
  zhihu: [/api\/v4\/(articles|answers)/i, /comments/i],
};

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

function extractInspectFromPackets(
  platform: ContentInspectArgs['platform'],
  packets: readonly CapturedJsonPacket[],
): Partial<ContentInspectOutput> {
  const result: Record<string, unknown> = {};
  const topComments: string[] = [];

  for (const pkt of packets) {
    const root = asObj(pkt.data);
    if (!root) continue;

    if (platform === 'douyin') {
      const detail = asObj(root['aweme_detail']);
      if (detail) {
        const author = asObj(detail['author']);
        const stats = asObj(detail['statistics']);
        result.title = String(detail['desc'] ?? '').trim().slice(0, 200);
        result.bodyText = String(detail['desc'] ?? '').trim().slice(0, 4000);
        result.authorName = String(author?.['nickname'] ?? '').trim().slice(0, 80);
        result.plays = parseMetricCount(stats?.['play_count']);
        result.likes = parseMetricCount(stats?.['digg_count']);
        result.collects = parseMetricCount(stats?.['collect_count']);
        result.comments = parseMetricCount(stats?.['comment_count']);
      }
      const comments = Array.isArray(root['comments']) ? root['comments'] : [];
      for (const c of comments) {
        const txt = String(asObj(c)?.['text'] ?? '').trim();
        if (txt && topComments.length < 10) topComments.push(txt.slice(0, 200));
      }
    } else if (platform === 'xiaohongshu') {
      const items = Array.isArray(asObj(root['data'])?.['items']) ? (asObj(root['data'])!['items'] as unknown[]) : [];
      const first = asObj(asObj(items[0])?.['note_card']);
      if (first) {
        const user = asObj(first['user']);
        const interact = asObj(first['interact_info']);
        result.title = String(first['title'] ?? '').trim().slice(0, 200);
        result.bodyText = String(first['desc'] ?? '').trim().slice(0, 4000);
        result.authorName = String(user?.['nickname'] ?? '').trim().slice(0, 80);
        result.likes = parseMetricCount(interact?.['liked_count']);
        result.collects = parseMetricCount(interact?.['collected_count']);
        result.comments = parseMetricCount(interact?.['comment_count']);
      }
      const comments = Array.isArray(asObj(root['data'])?.['comments'])
        ? (asObj(root['data'])!['comments'] as unknown[])
        : [];
      for (const c of comments) {
        const txt = String(asObj(c)?.['content'] ?? '').trim();
        if (txt && topComments.length < 10) topComments.push(txt.slice(0, 200));
      }
    } else if (platform === 'zhihu') {
      if (typeof root['content'] === 'string') {
        result.title = String(root['title'] ?? '').trim().slice(0, 200);
        result.bodyText = root['content'].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
        result.authorName = String(asObj(root['author'])?.['name'] ?? '').trim().slice(0, 80);
        result.likes = parseMetricCount(root['voteup_count']);
        result.comments = parseMetricCount(root['comment_count']);
      }
    }
  }

  return {
    ...(result as Partial<ContentInspectOutput>),
    ...(topComments.length > 0 ? { topComments } : {}),
  };
}

/** 925 单条爆款深度采集驱动（content.inspect：拦截详情与评论 JSON + DOM 兜底） */
export const contentInspectDriver: DesktopActionDriver<ContentInspectArgs, ContentInspectOutput> = {
  actionCode: 'content.inspect',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    const platformLabel = getIntelPlatformLabel(args.platform);
    const capture = createJsonCaptureBuffer(page, INSPECT_URL_MATCHERS[args.platform]);

    try {
      await ctx.reportProgress('RUNNING', `正在打开${platformLabel}作品详情与评论区`);
      await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 30_000 });

      const riskState = await guardLoginOrRisk(ctx, page, args.platform);
      if (riskState === 'RISK_CIRCUIT_OPEN') {
        const notice = formatRiskCircuitMessage(args.platform);
        return {
          summary: notice,
          data: {
            platform: args.platform,
            url: args.url,
            visibility: 'UNAVAILABLE',
            riskCircuitOpen: true,
            title: `${platformLabel}作品`,
            authorName: '未知作者',
            plays: null,
            likes: null,
            collects: null,
            comments: null,
            bodyText: '',
            topComments: [],
          },
          evidenceFileIds: [],
        };
      }

      const html = page.content ? await page.content() : '';
      if (/作品已删除|内容不可见|已设为私密|笔记不见了|404/i.test(html)) {
        return {
          summary: '该作品已删除或设为私密，暂无法读取详情',
          data: {
            platform: args.platform,
            url: args.url,
            visibility: 'UNAVAILABLE',
            title: `${platformLabel}作品`,
            authorName: '未知作者',
            plays: null,
            likes: null,
            collects: null,
            comments: null,
            bodyText: '',
            topComments: [],
          },
          evidenceFileIds: [],
        };
      }

      await humanPause(800, 1_500, ctx.signal);
      const fromPackets = extractInspectFromPackets(args.platform, capture.getPackets());
      const pageTitle = await page.title().catch(() => '');
      const domBody = fromPackets.bodyText
        ? fromPackets.bodyText
        : await page
            .evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 3000))
            .catch(() => '');

      const output: ContentInspectOutput = {
        platform: args.platform,
        url: args.url,
        visibility: 'AVAILABLE',
        title: (fromPackets.title || pageTitle || `${platformLabel}爆款作品`).slice(0, 200),
        authorName: (fromPackets.authorName || '站内作者').slice(0, 80),
        plays: fromPackets.plays ?? null,
        likes: fromPackets.likes ?? null,
        collects: fromPackets.collects ?? null,
        comments: fromPackets.comments ?? null,
        bodyText: domBody,
        topComments: fromPackets.topComments ?? [],
      };

      return {
        summary: `已完成${platformLabel}作品详情采集：${output.title.slice(0, 40)}`,
        data: output,
        evidenceFileIds: [],
      };
    } finally {
      capture.dispose();
    }
  },
};
