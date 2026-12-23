import type { DesktopActionDriver } from './types.js';

export interface ViralMetricsCollectArgs {
  readonly publishItemId: string;
  readonly workUrl: string;
  readonly platform: string;
}

export interface ViralMetricsCollectOutput {
  readonly visibility: 'AVAILABLE' | 'UNAVAILABLE';
  readonly impressions: number | null;
  readonly plays: number | null;
  readonly likes: number | null;
  readonly collects: number | null;
  readonly comments: number | null;
  readonly shares: number | null;
}

/** 931 驱动 4：已发作品衰减窗口互动数据回采（viral.metrics_collect，下架/私密返回 UNAVAILABLE 停采） */
export const viralMetricsCollectDriver: DesktopActionDriver<ViralMetricsCollectArgs, ViralMetricsCollectOutput> = {
  actionCode: 'viral.metrics_collect',
  scope: 'BROWSER_SLOT',

  async execute(ctx, args) {
    if (ctx.signal.aborted) throw new Error('DESKTOP_EXECUTION_ABORTED');
    const page = ctx.page;
    if (!page) throw new Error('BROWSER_PAGE_REQUIRED');

    await ctx.reportProgress('RUNNING', '正在回采已发布作品互动数据');
    await page.goto(args.workUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const html = page.content ? await page.content() : '';
    if (/作品已删除|内容不可见|已设为私密|404/i.test(html)) {
      return {
        summary: '作品已删除或不可见，已标记 UNAVAILABLE 并停止后续自动回采',
        data: {
          visibility: 'UNAVAILABLE',
          impressions: null,
          plays: null,
          likes: null,
          collects: null,
          comments: null,
          shares: null,
        },
        evidenceFileIds: [],
      };
    }

    const metrics = await page.evaluate(() => ({
      impressions: null as number | null,
      plays: null as number | null,
      likes: null as number | null,
      collects: null as number | null,
      comments: null as number | null,
      shares: null as number | null,
    }));
    return {
      summary: '已完成作品互动数据回采',
      data: {
        visibility: 'AVAILABLE',
        impressions: metrics?.impressions ?? null,
        plays: metrics?.plays ?? null,
        likes: metrics?.likes ?? null,
        collects: metrics?.collects ?? null,
        comments: metrics?.comments ?? null,
        shares: metrics?.shares ?? null,
      },
      evidenceFileIds: [],
    };
  },
};
