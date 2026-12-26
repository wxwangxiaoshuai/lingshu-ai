import {
  PoiReviewsScanArgsSchema,
  type PoiReviewsScanArgs,
  type PoiReviewsScanItemResult,
  type PoiReviewsScanResult,
} from '@lingshu/shared';
import {
  createJsonCaptureBuffer,
  formatRiskCircuitMessage,
  getIntelPlatformLabel,
  guardLoginOrRisk,
  humanPause,
} from './intel-capture-kit.js';
import type { DesktopActionDriver } from './types.js';

const PLATFORM_SEARCH_URLS: Readonly<Record<'dianping' | 'douyin', (city: string, storeName: string) => string>> = {
  dianping: (city, storeName) =>
    `https://www.dianping.com/search/keyword/0/0_${encodeURIComponent(`${city} ${storeName}`)}`,
  douyin: (city, storeName) =>
    `https://www.douyin.com/search/${encodeURIComponent(`${city} ${storeName} 门店 评价`)}?type=general`,
};

const PLATFORM_JSON_MATCHERS: Readonly<Record<'dianping' | 'douyin', readonly RegExp[]>> = {
  dianping: [/\/shop\/.*review/i, /\/review\/list/i, /\/search\/keyword/i],
  douyin: [/\/aweme\/v1\/web\/general\/search/i, /\/poi\/.*review/i],
};

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, '\n');
}

function extractReviewsFromText(rawText: string, maxReviews: number): {
  readonly rating: number | null;
  readonly reviewHighlights: string[];
  readonly negativeSnippets: string[];
} {
  const ratingMatch = /([1-4]\.\d|5\.0)\s*分/.exec(rawText);
  const rating = ratingMatch ? Number(ratingMatch[1]) : null;
  const lines = rawText
    .split(/[\n。！？]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8 && s.length <= 220);

  const negativeRe = /排队|等太久|服务差|态度|太贵|踩雷|推销|难吃|不推荐|敷衍|失望|一般|卫生/;
  const reviewHighlights: string[] = [];
  const negativeSnippets: string[] = [];

  for (const line of lines) {
    if (negativeRe.test(line)) {
      if (negativeSnippets.length < maxReviews) negativeSnippets.push(line);
    } else if (reviewHighlights.length < maxReviews) {
      reviewHighlights.push(line);
    }
    if (reviewHighlights.length >= maxReviews && negativeSnippets.length >= maxReviews) break;
  }

  return { rating, reviewHighlights, negativeSnippets };
}

/**
 * Feature 923（T8）桌面端门店 POI 基础信息与公开评价只读采集驱动（poi.reviews.scan）
 * 物理零写操作：仅只读访问大众点评/抖音公开搜索与门店评价页，单次上限 5 家；
 * 遇验证码或强风控立即中断并返回已采集部分保底结果 + riskCircuitOpen 标记，由服务端写入 15min 槽位冷却。
 */
export const poiReviewsScanDriver: DesktopActionDriver<
  PoiReviewsScanArgs,
  PoiReviewsScanResult & { readonly riskCircuitOpen?: boolean }
> = {
  actionCode: 'poi.reviews.scan',
  scope: 'BROWSER_SLOT',

  async execute(ctx, rawArgs) {
    const args = PoiReviewsScanArgsSchema.parse(rawArgs);
    const page = ctx.page;
    if (!page) {
      throw new Error('桌面端浏览器上下文未就绪，无法执行门店评价采集');
    }

    const platformLabel = getIntelPlatformLabel(args.platform);
    const items: PoiReviewsScanItemResult[] = [];
    let degradedReason: string | undefined;
    let riskCircuitOpen = false;

    const capture = createJsonCaptureBuffer(page, PLATFORM_JSON_MATCHERS[args.platform]);
    try {
      for (const target of args.targets.slice(0, 5)) {
        const targetUrl = PLATFORM_SEARCH_URLS[args.platform](target.city, target.storeName);
        await ctx.reportProgress('RUNNING', `正在只读核验「${target.storeName}」的${platformLabel}公开评价…`);
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        await humanPause(200, 400, ctx.signal);

        const riskCheck = await guardLoginOrRisk(ctx, page, args.platform);
        if (riskCheck === 'RISK_CIRCUIT_OPEN') {
          riskCircuitOpen = true;
          degradedReason = formatRiskCircuitMessage(args.platform);
          break;
        }

        const html = page.content ? await page.content().catch(() => '') : '';
        const bodyText = stripHtmlTags(html);
        const found = bodyText.includes(target.storeName.slice(0, 3));
        const extracted = extractReviewsFromText(bodyText, args.maxReviewsPerStore);

        items.push({
          poiFingerprint: target.poiFingerprint,
          found,
          officialName: found ? target.storeName : undefined,
          address: target.address,
          rating: extracted.rating,
          reviewHighlights: extracted.reviewHighlights,
          negativeSnippets: extracted.negativeSnippets,
        });
      }
    } finally {
      capture.dispose();
    }

    return {
      summary: riskCircuitOpen
        ? `${degradedReason}（已保底采集 ${items.length} 家）`
        : `已完成 ${items.length} 家门店的${platformLabel}公开评价只读核验`,
      data: {
        platform: args.platform,
        items,
        ...(degradedReason ? { degradedReason } : {}),
        ...(riskCircuitOpen ? { riskCircuitOpen: true } : {}),
      },
      evidenceFileIds: [],
    };
  },
};
