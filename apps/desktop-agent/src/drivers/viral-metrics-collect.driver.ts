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

export interface ViralMetricsCollectArgs {
  readonly publishItemId: string;
  readonly platform: string;
  /** 931 规范字段：publishedUrl / platformWorkId（同时兼容旧版 workUrl） */
  readonly publishedUrl?: string;
  readonly platformWorkId?: string;
  readonly workUrl?: string;
}

export interface ViralMetricsCollectOutput {
  readonly visibility: 'AVAILABLE' | 'UNAVAILABLE';
  readonly riskCircuitOpen?: boolean;
  readonly degraded?: boolean;
  readonly impressions: number | null;
  readonly plays: number | null;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly shares: number | null;
}

const WECHAT_CHANNELS_POST_LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';

const METRICS_URL_MATCHERS: readonly RegExp[] = [
  /aweme\/v1\/web\/aweme\/detail/i,
  /api\/sns\/web\/v1\/feed/i,
  /api\/v4\/(articles|answers)/i,
  /cgi-bin\/mmfinderassistant-bin\/post\/post_list/i,
];

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

function emptyMetrics(
  visibility: 'AVAILABLE' | 'UNAVAILABLE',
  riskCircuitOpen?: boolean,
): ViralMetricsCollectOutput {
  return {
    visibility,
    ...(riskCircuitOpen ? { riskCircuitOpen: true } : {}),
    impressions: null,
    plays: null,
    likes: null,
    collects: null,
    comments: null,
    shares: null,
  };
}

function extractMetricsFromPackets(
  platform: string,
  packets: readonly CapturedJsonPacket[],
  platformWorkId?: string,
): ViralMetricsCollectOutput | null {
  for (const pkt of packets) {
    const root = asObj(pkt.data);
    if (!root) continue;

    if (platform === 'wechat_channels') {
      const list = Array.isArray(asObj(root['data'])?.['list'])
        ? (asObj(root['data'])!['list'] as unknown[])
        : [];
      const matched = list.find((entry) => {
        const obj = asObj(entry);
        const oid = String(obj?.['objectId'] ?? obj?.['exportId'] ?? '').trim();
        return Boolean(platformWorkId && oid && oid === platformWorkId);
      });
      if (matched) {
        const obj = asObj(matched)!;
        return {
          visibility: 'AVAILABLE',
          impressions: parseMetricCount(obj['exposeCount']),
          plays: parseMetricCount(obj['readCount'] ?? obj['playCount']),
          likes: parseMetricCount(obj['likeCount']),
          collects: parseMetricCount(obj['favCount']),
          comments: parseMetricCount(obj['commentCount']),
          shares: parseMetricCount(obj['forwardCount']),
        };
      }
    } else if (platform === 'douyin') {
      const stats = asObj(asObj(root['aweme_detail'])?.['statistics']);
      if (stats) {
        return {
          visibility: 'AVAILABLE',
          impressions: null,
          plays: parseMetricCount(stats['play_count']),
          likes: parseMetricCount(stats['digg_count']),
          collects: parseMetricCount(stats['collect_count']),
          comments: parseMetricCount(stats['comment_count']),
          shares: parseMetricCount(stats['share_count']),
        };
      }
    } else if (platform === 'xiaohongshu') {
      const items = Array.isArray(asObj(root['data'])?.['items'])
        ? (asObj(root['data'])!['items'] as unknown[])
        : [];
      const interact = asObj(asObj(asObj(items[0])?.['note_card'])?.['interact_info']);
      if (interact) {
        return {
          visibility: 'AVAILABLE',
          impressions: null,
          plays: null,
          likes: parseMetricCount(interact['liked_count']),
          collects: parseMetricCount(interact['collected_count']),
          comments: parseMetricCount(interact['comment_count']),
          shares: parseMetricCount(interact['share_count']),
        };
      }
    } else if (platform === 'zhihu') {
      if (root['voteup_count'] !== undefined || root['comment_count'] !== undefined) {
        return {
          visibility: 'AVAILABLE',
          impressions: null,
          plays: null,
          likes: parseMetricCount(root['voteup_count']),
          collects: null,
          comments: parseMetricCount(root['comment_count']),
          shares: null,
        };
      }
    }
  }
  return null;
}

/** 931 驱动 4：四大平台已发作品衰减窗口真实互动数据回采（viral.metrics_collect） */
export const viralMetricsCollectDriver: DesktopActionDriver<ViralMetricsCollectArgs, ViralMetricsCollectOutput> = {
  actionCode: 'viral.metrics_collect',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    const targetUrl =
      args.platform === 'wechat_channels'
        ? WECHAT_CHANNELS_POST_LIST_URL
        : (args.publishedUrl ?? args.workUrl ?? '');

    if (!targetUrl) {
      return {
        summary: '缺少已发布作品链接，暂无法回采互动数据',
        data: emptyMetrics('UNAVAILABLE'),
        evidenceFileIds: [],
      };
    }

    const capture = createJsonCaptureBuffer(page, METRICS_URL_MATCHERS);
    try {
      await ctx.reportProgress('RUNNING', `正在回采${getIntelPlatformLabel(args.platform)}已发布作品互动数据`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

      const riskState = await guardLoginOrRisk(ctx, page, args.platform);
      if (riskState === 'RISK_CIRCUIT_OPEN') {
        return {
          summary: formatRiskCircuitMessage(args.platform),
          data: emptyMetrics('AVAILABLE', true),
          evidenceFileIds: [],
        };
      }

      const html = page.content ? await page.content() : '';
      if (/作品已删除|内容不可见|已设为私密|笔记不见了|404/i.test(html)) {
        return {
          summary: '作品已删除或设为私密，已停止后续自动回采',
          data: emptyMetrics('UNAVAILABLE'),
          evidenceFileIds: [],
        };
      }

      await humanPause(800, 1_500, ctx.signal);
      const fromPackets = extractMetricsFromPackets(args.platform, capture.getPackets(), args.platformWorkId);
      if (fromPackets) {
        return {
          summary: '已完成作品真实互动数据回采',
          data: fromPackets,
          evidenceFileIds: [],
        };
      }

      // JSON 拦截未命中时，执行四大平台最小化 DOM 兜底读取（由浏览器端 location.hostname 识别平台，避免跨上下文闭包捕获）
      const domMetrics = await page
        .evaluate(() => {
          const textOf = (selectors: readonly string[]): string | null => {
            for (const sel of selectors) {
              const el = document.querySelector(sel);
              const txt = el?.textContent?.trim();
              if (txt) return txt;
            }
            return null;
          };
          const host = window.location.hostname.toLowerCase();
          if (host === 'douyin.com' || host.endsWith('.douyin.com') || host.endsWith('.iesdouyin.com')) {
            return {
              impressions: null as string | number | null,
              plays: textOf(['[data-e2e="video-play-count"]', '[data-e2e="browse-play-count"]']),
              likes: textOf(['[data-e2e="like-count"]', '[data-e2e="browse-like-count"]']),
              collects: textOf(['[data-e2e="collect-count"]', '[data-e2e="browse-collect-count"]']),
              comments: textOf(['[data-e2e="comment-count"]', '[data-e2e="browse-comment-count"]']),
              shares: textOf(['[data-e2e="share-count"]', '[data-e2e="browse-share-count"]']),
            };
          }
          if (host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')) {
            return {
              impressions: null as string | number | null,
              plays: null as string | number | null,
              likes: textOf(['.like-wrapper .count', '[class*="like"] .count']),
              collects: textOf(['.collect-wrapper .count', '[class*="collect"] .count']),
              comments: textOf(['.chat-wrapper .count', '[class*="comment"] .count']),
              shares: textOf(['.share-wrapper .count']),
            };
          }
          if (host === 'zhihu.com' || host.endsWith('.zhihu.com')) {
            const buttons = Array.from(document.querySelectorAll('button'));
            const commentBtn = buttons.find((b) => /评论/.test(b.textContent ?? ''));
            return {
              impressions: null as string | number | null,
              plays: null as string | number | null,
              likes: textOf(['button.VoteButton--up', '[aria-label*="赞同"]']),
              collects: null as string | number | null,
              comments: commentBtn?.textContent?.trim() ?? null,
              shares: null as string | number | null,
            };
          }
          // wechat_channels 创作者后台兜底读取当前页可见首条指标
          return {
            impressions: textOf(['[data-metric="expose"]', '.expose-count']),
            plays: textOf(['[data-metric="read"]', '.read-count', '.play-count']),
            likes: textOf(['[data-metric="like"]', '.like-count']),
            collects: textOf(['[data-metric="fav"]', '.fav-count']),
            comments: textOf(['[data-metric="comment"]', '.comment-count']),
            shares: textOf(['[data-metric="forward"]', '.forward-count']),
          };
        })
        .catch(() => null);

      const parsed = {
        impressions: parseMetricCount(domMetrics?.impressions),
        plays: parseMetricCount(domMetrics?.plays),
        likes: parseMetricCount(domMetrics?.likes),
        collects: parseMetricCount(domMetrics?.collects),
        comments: parseMetricCount(domMetrics?.comments),
        shares: parseMetricCount(domMetrics?.shares),
      };
      const hasAnyMetric = Object.values(parsed).some((v) => v !== null);
      if (!hasAnyMetric) {
        return {
          summary: '未能从当前页面解析到作品互动数据，已跳过本次写入',
          data: {
            visibility: 'AVAILABLE',
            degraded: true,
            ...parsed,
          },
          evidenceFileIds: [],
        };
      }

      return {
        summary: '已完成作品互动数据回采',
        data: {
          visibility: 'AVAILABLE',
          ...parsed,
        },
        evidenceFileIds: [],
      };
    } finally {
      capture.dispose();
    }
  },
};
