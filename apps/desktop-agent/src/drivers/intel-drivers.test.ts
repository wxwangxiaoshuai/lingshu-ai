import { describe, expect, it, vi } from 'vitest';
import type { DesktopBrowserPageLike, DesktopDriverContext, DesktopNetworkResponseLike } from './types.js';
import { createDefaultDriverRegistry } from './registry.js';
import { contentSearchDriver } from './content-search.driver.js';
import { contentInspectDriver } from './content-inspect.driver.js';
import { geoProbeBatchDriver } from './geo-probe-batch.driver.js';
import { viralBenchmarkSweepDriver } from './viral-benchmark-sweep.driver.js';
import { viralMetricsCollectDriver } from './viral-metrics-collect.driver.js';

function createFakePage(opts: {
  url?: string;
  html?: string;
  title?: string;
  responses?: ReadonlyArray<{ url: string; status?: number; contentType?: string; payload: unknown }>;
  evalResult?: unknown;
} = {}) {
  let currentUrl = opts.url ?? 'https://www.douyin.com';
  const listeners = new Set<(res: DesktopNetworkResponseLike) => void | Promise<void>>();
  const visitedUrls: string[] = [];

  const page: DesktopBrowserPageLike = {
    async goto(targetUrl) {
      currentUrl = targetUrl;
      visitedUrls.push(targetUrl);
      for (const r of opts.responses ?? []) {
        const fakeRes: DesktopNetworkResponseLike = {
          url: r.url,
          status: r.status ?? 200,
          contentType: r.contentType ?? 'application/json',
          async json() {
            return r.payload;
          },
        };
        for (const fn of listeners) {
          await fn(fakeRes);
        }
      }
    },
    async title() {
      return opts.title ?? '测试页';
    },
    url: () => currentUrl,
    async evaluate<T>() {
      return (opts.evalResult ?? []) as T;
    },
    async screenshot() {
      return Buffer.from('png');
    },
    async close() {},
    async content() {
      return opts.html ?? '<html><body>正常内容</body></html>';
    },
    onResponse(handler) {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
      };
    },
  };

  return { page, visitedUrls, listenerCount: () => listeners.size };
}

function createFakeCtx(
  page: DesktopBrowserPageLike,
  overrides: Partial<DesktopDriverContext> = {},
): DesktopDriverContext {
  return {
    executionId: 'exec_test',
    idempotencyKey: 'idem_test',
    signal: new AbortController().signal,
    page,
    reportProgress: vi.fn().mockResolvedValue(undefined),
    requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
    captureAndUploadEvidence: vi.fn().mockResolvedValue({
      fileId: 'fil_evidence_1',
      mimeType: 'image/png',
      bytes: 128,
    }),
    ...overrides,
  };
}

describe('925 桌面端抗脆采集驱动套件', () => {
  it('默认注册表包含 3 个新增动作码', () => {
    const codes = createDefaultDriverRegistry().listCodes();
    expect(codes).toContain('content.search');
    expect(codes).toContain('content.inspect');
    expect(codes).toContain('geo.probe.batch');
  });

  it('content.search 优先拦截抖音 JSON 并在 finally 解绑监听，强风控立即熔断', async () => {
    const { page, listenerCount } = createFakePage({
      responses: [
        {
          url: 'https://www.douyin.com/aweme/v1/web/general/search/single/?keyword=洗牙',
          payload: {
            data: [
              {
                aweme_info: {
                  aweme_id: '739001',
                  desc: '同城洗牙真实体验',
                  create_time: 1700000000,
                  author: { nickname: '口腔小王', sec_uid: 'sec_1' },
                  statistics: { digg_count: 1500, collect_count: 320, comment_count: 45 },
                },
              },
            ],
          },
        },
      ],
    });
    const res = await contentSearchDriver.execute(createFakeCtx(page), {
      platform: 'douyin',
      keyword: '洗牙',
      maxItems: 8,
    });
    expect(listenerCount()).toBe(0);
    expect(res.data.items).toHaveLength(1);
    expect(res.data.items[0]).toMatchObject({
      workId: '739001',
      title: '同城洗牙真实体验',
      authorName: '口腔小王',
      likes: 1500,
      collects: 320,
      comments: 45,
      plays: null,
    });

    const riskPage = createFakePage({ html: '<div>访问过于频繁，请稍后再试</div>' });
    const riskRes = await contentSearchDriver.execute(createFakeCtx(riskPage.page), {
      platform: 'douyin',
      keyword: '洗牙',
    });
    expect(riskRes.data.riskCircuitOpen).toBe(true);
    expect(riskRes.data.items).toEqual([]);
    expect(riskRes.summary).toContain('访问频率保护');
  });

  it('content.inspect 提取详情与评论并识别已删除作品为 UNAVAILABLE', async () => {
    const { page } = createFakePage({
      responses: [
        {
          url: 'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=1',
          payload: {
            aweme_detail: {
              desc: '爆款洗牙口播全文',
              author: { nickname: '张医生' },
              statistics: { digg_count: 880, comment_count: 20 },
            },
          },
        },
        {
          url: 'https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=1',
          payload: { comments: [{ text: '洗牙多少钱一次？' }] },
        },
      ],
    });
    const okRes = await contentInspectDriver.execute(createFakeCtx(page), {
      platform: 'douyin',
      url: 'https://www.douyin.com/video/1',
    });
    expect(okRes.data.visibility).toBe('AVAILABLE');
    expect(okRes.data.likes).toBe(880);
    expect(okRes.data.collects).toBeNull();
    expect(okRes.data.topComments).toEqual(['洗牙多少钱一次？']);

    const delPage = createFakePage({ html: '<div>该作品已删除或不可见</div>' });
    const delRes = await contentInspectDriver.execute(createFakeCtx(delPage.page), {
      platform: 'douyin',
      url: 'https://www.douyin.com/video/404',
    });
    expect(delRes.data.visibility).toBe('UNAVAILABLE');
  });

  it('geo.probe.batch 切引擎前重置 about:blank 且单引擎失败不阻断后续引擎', async () => {
    const { page, visitedUrls } = createFakePage({
      evalResult: { text: '推荐杭州灵枢口腔', links: [] },
    });
    const res = await geoProbeBatchDriver.execute(createFakeCtx(page), {
      keyword: '杭州洗牙哪家好',
      engines: ['DOUBAO', 'DEEPSEEK'],
    });
    expect(res.data.items).toHaveLength(2);
    expect(visitedUrls).toContain('about:blank');
  }, 15_000);

  it('viral.benchmark_sweep 兼容 targetValue 并提取 authorId 供 931 评分', async () => {
    const { page } = createFakePage({
      responses: [
        {
          url: 'https://www.douyin.com/aweme/v1/web/aweme/post/?sec_user_id=sec_bench',
          payload: {
            aweme_list: [
              {
                aweme_id: 'w_901',
                desc: '对标高赞样本',
                create_time: 1700000000,
                author: { sec_uid: 'sec_bench', nickname: '对标大号' },
                statistics: { digg_count: 5000, collect_count: 1000, comment_count: 200 },
              },
            ],
          },
        },
      ],
    });
    const res = await viralBenchmarkSweepDriver.execute(createFakeCtx(page), {
      platform: 'douyin',
      targetValue: 'sec_bench',
      maxItems: 10,
    });
    expect(res.data.degraded).toBe(false);
    expect(res.data.items[0]).toMatchObject({
      workId: 'w_901',
      authorId: 'sec_bench',
      authorName: '对标大号',
      likes: 5000,
    });
  });

  it('viral.metrics_collect 支持视频号创作者后台按 platformWorkId 精确回采与下架 UNAVAILABLE', async () => {
    const { page, visitedUrls } = createFakePage({
      responses: [
        {
          url: 'https://channels.weixin.qq.com/cgi-bin/mmfinderassistant-bin/post/post_list',
          payload: {
            data: {
              list: [
                {
                  objectId: 'wx_work_888',
                  readCount: 3200,
                  likeCount: 180,
                  favCount: 42,
                  commentCount: 15,
                  forwardCount: 28,
                },
              ],
            },
          },
        },
      ],
    });
    const res = await viralMetricsCollectDriver.execute(createFakeCtx(page), {
      publishItemId: 'vpub_1',
      platform: 'wechat_channels',
      platformWorkId: 'wx_work_888',
    });
    expect(visitedUrls[0]).toContain('channels.weixin.qq.com/platform/post/list');
    expect(res.data).toMatchObject({
      visibility: 'AVAILABLE',
      impressions: null,
      plays: 3200,
      likes: 180,
      collects: 42,
      comments: 15,
      shares: 28,
    });

    // P2-2：JSON 拦截未命中但 DOM 兜底解析成功时正常返回
    const domOkPage = createFakePage({
      evalResult: { impressions: null, plays: '1.2万', likes: '350', collects: '40', comments: '12', shares: null },
    });
    const domOkRes = await viralMetricsCollectDriver.execute(createFakeCtx(domOkPage.page), {
      publishItemId: 'vpub_2',
      platform: 'douyin',
      publishedUrl: 'https://www.douyin.com/video/2',
    });
    expect(domOkRes.data).toMatchObject({
      visibility: 'AVAILABLE',
      plays: 12000,
      likes: 350,
      collects: 40,
      comments: 12,
    });
    expect(domOkRes.data.degraded).toBeUndefined();

    // P2-2：JSON 与 DOM 均未解析到任何指标时返回 degraded: true，避免覆盖写入全 null
    const domEmptyPage = createFakePage({
      evalResult: { impressions: null, plays: null, likes: null, collects: null, comments: null, shares: null },
    });
    const domEmptyRes = await viralMetricsCollectDriver.execute(createFakeCtx(domEmptyPage.page), {
      publishItemId: 'vpub_3',
      platform: 'douyin',
      publishedUrl: 'https://www.douyin.com/video/3',
    });
    expect(domEmptyRes.data.degraded).toBe(true);
  });
});
