import type { DesktopActionDriver } from './types.js';
import { webProbeDriver } from './web-probe.driver.js';
import { zhihuArticleDriver } from './zhihu-article.driver.js';
import { geoProbeDoubaoDriver } from './geo-probe-doubao.driver.js';
import { geoProbeDeepSeekDriver } from './geo-probe-deepseek.driver.js';
import { geoProbeYuanbaoDriver } from './geo-probe-yuanbao.driver.js';
import { baijiahaoArticleDriver } from './baijiahao-article.driver.js';
import { wechatMpArticleDriver } from './wechat-mp-article.driver.js';
import { toutiaoArticleDriver } from './toutiao-article.driver.js';
import { sohuArticleDriver } from './sohu-article.driver.js';
import { xiaohongshuNoteDriver } from './xiaohongshu-note.driver.js';
import { douyinImageTextDriver } from './douyin-imagetext.driver.js';
import { xiaohongshuBackfillUrlDriver } from './xiaohongshu-backfill-url.driver.js';
import { douyinBackfillUrlDriver } from './douyin-backfill-url.driver.js';
import { douyinVideoDriver } from './douyin-video.driver.js';
import { wechatChannelsVideoDriver } from './wechat-channels-video.driver.js';
import { viralBenchmarkSweepDriver } from './viral-benchmark-sweep.driver.js';
import { viralMetricsCollectDriver } from './viral-metrics-collect.driver.js';
import { contentSearchDriver } from './content-search.driver.js';
import { contentInspectDriver } from './content-inspect.driver.js';
import { geoProbeBatchDriver } from './geo-probe-batch.driver.js';
import { commentsScanDriver } from './comments-scan.driver.js';
import { commentsPrefillReplyDriver } from './comments-prefill-reply.driver.js';
import { poiReviewsScanDriver } from './poi-reviews-scan.driver.js';

/** 标准化 DesktopActionDriver 注册表（供 GEO / 矩阵发布零侵入扩展） */
export class DesktopDriverRegistry {
  private readonly map = new Map<string, DesktopActionDriver<unknown, unknown>>();

  register<TArgs, TOutput>(driver: DesktopActionDriver<TArgs, TOutput>): this {
    this.map.set(driver.actionCode, driver as DesktopActionDriver<unknown, unknown>);
    return this;
  }

  get(actionCode: string): DesktopActionDriver<unknown, unknown> | undefined {
    return this.map.get(actionCode);
  }

  listCodes(): readonly string[] {
    return Array.from(this.map.keys());
  }
}

export function createDefaultDriverRegistry(): DesktopDriverRegistry {
  return new DesktopDriverRegistry()
    .register(webProbeDriver)
    .register(zhihuArticleDriver)
    .register(geoProbeDoubaoDriver)
    .register(geoProbeDeepSeekDriver)
    .register(geoProbeYuanbaoDriver)
    .register(baijiahaoArticleDriver)
    .register(wechatMpArticleDriver)
    .register(toutiaoArticleDriver)
    .register(sohuArticleDriver)
    .register(xiaohongshuNoteDriver)
    .register(douyinImageTextDriver)
    .register(xiaohongshuBackfillUrlDriver)
    .register(douyinBackfillUrlDriver)
    .register(douyinVideoDriver)
    .register(wechatChannelsVideoDriver)
    .register(viralBenchmarkSweepDriver)
    .register(viralMetricsCollectDriver)
    .register(contentSearchDriver)
    .register(contentInspectDriver)
    .register(geoProbeBatchDriver)
    .register(commentsScanDriver)
    .register(commentsPrefillReplyDriver)
    .register(poiReviewsScanDriver);
}
