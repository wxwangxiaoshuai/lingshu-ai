import type { DesktopActionDriver } from './types.js';

export interface ViralBenchmarkSweepArgs {
  readonly platform: string;
  readonly profileUrl: string;
  readonly maxItems?: number;
}

export interface ViralBenchmarkSweepOutput {
  readonly degraded: boolean;
  readonly items: ReadonlyArray<{
    readonly workId: string;
    readonly title: string;
    readonly url: string;
    readonly likes: number | null;
    readonly collects: number | null;
    readonly comments: number | null;
    readonly publishedAtIso: string | null;
  }>;
}

/** 931 驱动 3：对标账号低频拟人巡检（viral.benchmark_sweep） */
export const viralBenchmarkSweepDriver: DesktopActionDriver<ViralBenchmarkSweepArgs, ViralBenchmarkSweepOutput> = {
  actionCode: 'viral.benchmark_sweep',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    await ctx.reportProgress('RUNNING', '正在低频巡检对标账号近 7 天作品');
    await page.goto(args.profileUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const html = page.content ? await page.content() : '';
    if (/验证码|访问受限|请先登录/i.test(html)) {
      return {
        summary: '对标主页触发平台风控，已立即停止采集并降级',
        data: { degraded: true, items: [] },
        evidenceFileIds: [],
      };
    }

    const extracted = await page.evaluate(() => {
      return [] as ViralBenchmarkSweepOutput['items'];
    });
    const maxItems = Math.min(20, Math.max(1, args.maxItems ?? 12));
    const sliced = Array.isArray(extracted) ? extracted.slice(0, maxItems) : [];
    return {
      summary: `已完成对标账号巡检，采集 ${sliced.length} 条作品样本`,
      data: { degraded: false, items: sliced },
      evidenceFileIds: [],
    };
  },
};
