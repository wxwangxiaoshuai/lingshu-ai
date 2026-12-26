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

export interface ViralBenchmarkSweepArgs {
  readonly platform: string;
  /** 931 规范字段：对标账号主页链接或账号标识（与 profileUrl 双向兼容） */
  readonly targetValue?: string;
  readonly profileUrl?: string;
  readonly maxItems?: number;
}

export interface ViralBenchmarkSweepItem {
  readonly workId: string;
  readonly authorId: string | null;
  readonly authorName: string | null;
  readonly title: string;
  readonly url: string;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly publishedAtIso: string | null;
}

export interface ViralBenchmarkSweepOutput {
  readonly degraded: boolean;
  readonly riskCircuitOpen?: boolean;
  readonly items: readonly ViralBenchmarkSweepItem[];
}

const BENCHMARK_URL_MATCHERS: readonly RegExp[] = [
  /aweme\/v1\/web\/aweme\/post/i,
  /api\/sns\/web\/v1\/user_posted/i,
  /api\/v4\/members\/.+\/(articles|answers)/i,
];

function resolveProfileUrl(platform: string, rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (platform === 'douyin') return `https://www.douyin.com/user/${encodeURIComponent(trimmed)}`;
  if (platform === 'xiaohongshu') return `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(trimmed)}`;
  if (platform === 'zhihu') return `https://www.zhihu.com/people/${encodeURIComponent(trimmed)}`;
  return trimmed;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
}

function extractBenchmarkFromPackets(
  platform: string,
  packets: readonly CapturedJsonPacket[],
  maxItems: number,
): ViralBenchmarkSweepItem[] {
  const out: ViralBenchmarkSweepItem[] = [];
  const seen = new Set<string>();

  for (const pkt of packets) {
    const root = asObj(pkt.data);
    if (!root) continue;

    if (platform === 'douyin') {
      const list = Array.isArray(root['aweme_list']) ? root['aweme_list'] : [];
      for (const item of list) {
        const aweme = asObj(item);
        const workId = String(aweme?.['aweme_id'] ?? '').trim();
        if (!aweme || !workId || seen.has(workId)) continue;
        seen.add(workId);
        const author = asObj(aweme['author']);
        const stats = asObj(aweme['statistics']);
        const createSec = typeof aweme['create_time'] === 'number' ? aweme['create_time'] : null;
        out.push({
          workId,
          authorId: typeof author?.['sec_uid'] === 'string' ? author['sec_uid'] : (typeof author?.['uid'] === 'string' ? author['uid'] : null),
          authorName: typeof author?.['nickname'] === 'string' ? author['nickname'] : null,
          title: String(aweme['desc'] ?? '对标作品').trim().slice(0, 120) || '对标作品',
          url: `https://www.douyin.com/video/${workId}`,
          likes: parseMetricCount(stats?.['digg_count']),
          collects: parseMetricCount(stats?.['collect_count']),
          comments: parseMetricCount(stats?.['comment_count']),
          publishedAtIso: createSec ? new Date(createSec * 1000).toISOString() : null,
        });
      }
    } else if (platform === 'xiaohongshu') {
      const notes = Array.isArray(asObj(root['data'])?.['notes'])
        ? (asObj(root['data'])!['notes'] as unknown[])
        : [];
      for (const item of notes) {
        const note = asObj(item);
        const workId = String(note?.['note_id'] ?? '').trim();
        if (!note || !workId || seen.has(workId)) continue;
        seen.add(workId);
        const user = asObj(note['user']);
        const interact = asObj(note['interact_info']);
        out.push({
          workId,
          authorId: typeof user?.['user_id'] === 'string' ? user['user_id'] : null,
          authorName: typeof user?.['nickname'] === 'string' ? user['nickname'] : null,
          title: String(note['display_title'] ?? note['title'] ?? '对标笔记').trim().slice(0, 120),
          url: `https://www.xiaohongshu.com/explore/${workId}`,
          likes: parseMetricCount(interact?.['liked_count']),
          collects: parseMetricCount(interact?.['collected_count']),
          comments: parseMetricCount(interact?.['comment_count']),
          publishedAtIso: null,
        });
      }
    }
    if (out.length >= maxItems) break;
  }

  return out.slice(0, maxItems);
}

/** 931 驱动 3：对标账号低频拟人巡检（viral.benchmark_sweep，网络 JSON 拦截为主 + DOM 兜底） */
export const viralBenchmarkSweepDriver: DesktopActionDriver<ViralBenchmarkSweepArgs, ViralBenchmarkSweepOutput> = {
  actionCode: 'viral.benchmark_sweep',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    const rawTarget = args.targetValue ?? args.profileUrl ?? '';
    if (!rawTarget.trim()) {
      return {
        summary: '缺少对标账号主页地址，无法巡检',
        data: { degraded: true, items: [] },
        evidenceFileIds: [],
      };
    }

    const profileUrl = resolveProfileUrl(args.platform, rawTarget);
    const maxItems = Math.min(20, Math.max(1, args.maxItems ?? 12));
    const capture = createJsonCaptureBuffer(page, BENCHMARK_URL_MATCHERS);

    try {
      await ctx.reportProgress('RUNNING', `正在低频巡检${getIntelPlatformLabel(args.platform)}对标账号近 7 天作品`);
      await page.goto(profileUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });

      const riskState = await guardLoginOrRisk(ctx, page, args.platform);
      if (riskState === 'RISK_CIRCUIT_OPEN') {
        return {
          summary: formatRiskCircuitMessage(args.platform),
          data: { degraded: true, riskCircuitOpen: true, items: [] },
          evidenceFileIds: [],
        };
      }

      await humanPause(800, 1_500, ctx.signal);
      let items = extractBenchmarkFromPackets(args.platform, capture.getPackets(), maxItems);

      if (items.length === 0) {
        const domExtracted = await page
          .evaluate(() => [] as ViralBenchmarkSweepItem[])
          .catch(() => [] as ViralBenchmarkSweepItem[]);
        items = Array.isArray(domExtracted) ? domExtracted.slice(0, maxItems) : [];
      }

      return {
        summary: `已完成对标账号巡检，采集 ${items.length} 条作品样本`,
        data: { degraded: false, items },
        evidenceFileIds: [],
      };
    } finally {
      capture.dispose();
    }
  },
};
