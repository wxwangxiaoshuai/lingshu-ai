import { describe, expect, it, vi } from 'vitest';
import { poiReviewsScanDriver } from './poi-reviews-scan.driver.js';
import { createDefaultDriverRegistry } from './registry.js';
import type { DesktopDriverContext } from './types.js';

function createMockCtx(htmlPages: string[]): DesktopDriverContext {
  let idx = 0;
  return {
    executionId: 'dexec_test_923',
    idempotencyKey: 'idem_test_923',
    slotId: 'dslot_test_923',
    signal: new AbortController().signal,
    page: {
      goto: vi.fn().mockResolvedValue(undefined),
      title: vi.fn().mockResolvedValue('大众点评'),
      url: vi.fn().mockReturnValue('https://www.dianping.com/search'),
      evaluate: vi.fn().mockResolvedValue(null),
      screenshot: vi.fn().mockResolvedValue(Buffer.alloc(0)),
      close: vi.fn().mockResolvedValue(undefined),
      content: vi.fn().mockImplementation(async () => {
        const html = htmlPages[Math.min(idx, htmlPages.length - 1)] ?? '';
        idx += 1;
        return html;
      }),
      onResponse: vi.fn().mockReturnValue(() => {}),
    },
    reportProgress: vi.fn().mockResolvedValue(undefined),
    requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
    captureAndUploadEvidence: vi.fn().mockResolvedValue({
      fileId: 'file_1',
      mimeType: 'image/png',
      bytes: 10,
    }),
  };
}

describe('poiReviewsScanDriver (Feature 923 T8)', () => {
  it('已注册到默认驱动注册表且严格只读采集公开评价与评分', async () => {
    const registry = createDefaultDriverRegistry();
    expect(registry.get('poi.reviews.scan')).toBe(poiReviewsScanDriver);

    const html =
      '<div>灵枢口腔三里屯店 4.8分</div><p>环境干净整洁，医生很耐心讲解方案。</p><p>周末排队等太久了，预约了还要等半小时。</p>';
    const ctx = createMockCtx([html, html]);

    const res = await poiReviewsScanDriver.execute(ctx, {
      platform: 'dianping',
      targets: [
        {
          poiFingerprint: 'fp_own_1',
          storeName: '灵枢口腔三里屯店',
          city: '北京',
          address: '三里屯路19号',
        },
      ],
      maxReviewsPerStore: 10,
    });

    expect(res.data.items).toHaveLength(1);
    expect(res.data.items[0]?.found).toBe(true);
    expect(res.data.items[0]?.rating).toBe(4.8);
    expect(res.data.items[0]?.negativeSnippets.some((s: string) => s.includes('排队'))).toBe(true);
  });

  it('触发平台强风控时立即熔断并返回已采集部分保底结果与中文大众点评提示', async () => {
    const htmlOk = '<div>门店A 4.5分</div><p>性价比不错，交通方便。</p>';
    const htmlRisk = '<div>访问过于频繁，请求受限，已触发保护</div>';
    const ctx = createMockCtx([htmlOk, htmlOk, htmlRisk]);

    const res = await poiReviewsScanDriver.execute(ctx, {
      platform: 'dianping',
      targets: [
        { poiFingerprint: 'fp_1', storeName: '门店A', city: '北京' },
        { poiFingerprint: 'fp_2', storeName: '门店B', city: '北京' },
      ],
      maxReviewsPerStore: 5,
    });

    expect(res.data.riskCircuitOpen).toBe(true);
    expect(res.data.degradedReason).toContain('大众点评');
    expect(res.data.items).toHaveLength(1);
  });
});
