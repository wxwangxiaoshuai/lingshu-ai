import { describe, expect, it, vi } from 'vitest';
import { createDefaultDriverRegistry } from './registry.js';
import type { DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

function createMockCtx(overrides?: Partial<DesktopBrowserPageLike>): DesktopDriverContext {
  const page: DesktopBrowserPageLike = {
    goto: vi.fn().mockResolvedValue(undefined),
    title: vi.fn().mockResolvedValue('Mock Page'),
    url: vi.fn().mockReturnValue('https://example.com/published/123'),
    evaluate: vi.fn().mockResolvedValue({
      text: '推荐春熙路口腔旗舰店',
      links: [{ title: '知乎评测', url: 'https://zhihu.com/p/1', domain: 'zhihu.com' }],
    }),
    screenshot: vi.fn().mockResolvedValue(Buffer.from('png')),
    close: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    click: vi.fn().mockResolvedValue(undefined),
    content: vi.fn().mockResolvedValue('<html><body>normal editor</body></html>'),
    ...overrides,
  };
  return {
    executionId: 'aldg_1',
    idempotencyKey: 'idem_1',
    slotId: 'dslot_1',
    signal: new AbortController().signal,
    page,
    reportProgress: vi.fn().mockResolvedValue(undefined),
    requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
    captureAndUploadEvidence: vi.fn().mockResolvedValue({
      fileId: 'file_ev_1',
      mimeType: 'image/png',
      bytes: 128,
    }),
  };
}

describe('GEO 934 Desktop Drivers (T6)', () => {
  it('registers all 5 new GEO & syndicate drivers in default registry', () => {
    const registry = createDefaultDriverRegistry();
    const codes = registry.listCodes();
    expect(codes).toContain('geo.probe.doubao');
    expect(codes).toContain('geo.probe.deepseek');
    expect(codes).toContain('geo.probe.yuanbao');
    expect(codes).toContain('baijiahao.article');
    expect(codes).toContain('wechat_mp.article');
  });

  it('executes doubao probe driver and captures evidence', async () => {
    const registry = createDefaultDriverRegistry();
    const driver = registry.get('geo.probe.doubao')!;
    const ctx = createMockCtx();
    const res = await driver.execute(ctx, { keyword: '成都种植牙哪家好', probeResultId: 'gpres_1' });
    expect(res.evidenceFileIds).toEqual(['file_ev_1']);
    expect((res.data as { engine: string; citedDomains: string[] }).engine).toBe('DOUBAO');
    expect((res.data as { citedDomains: string[] }).citedDomains).toEqual(['zhihu.com']);
  });

  it('扫码取消时只发起一次群发，不上报成功凭证', async () => {
    const driver = createDefaultDriverRegistry().get('wechat_mp.article')!;
    const ctx = createMockCtx({ evaluate: vi.fn().mockResolvedValue('管理员扫码确认') });
    vi.mocked(ctx.requestHumanTakeover).mockResolvedValue('ABORTED');
    await expect(driver.execute(ctx, {
      title: '测试群发稿',
      bodyMarkdown: '# 正文',
      publishMode: 'WECHAT_MASS_SEND',
    })).rejects.toThrow('PUBLISH_NOT_CONFIRMED');
    expect(ctx.page?.click).toHaveBeenCalledTimes(1);
    expect(ctx.captureAndUploadEvidence).not.toHaveBeenCalled();
  });

  it('triggers NEED_HUMAN takeover when wechat_mp detects admin QR verification', async () => {
    const registry = createDefaultDriverRegistry();
    const driver = registry.get('wechat_mp.article')!;
    const ctx = createMockCtx({
      content: vi.fn().mockResolvedValue('<div>请使用管理员扫码验证</div>'),
      evaluate:vi.fn().mockResolvedValue('群发成功'),
    });
    const res = await driver.execute(ctx, {
      title: '测试群发稿',
      bodyMarkdown: '# 正文',
      publishMode: 'WECHAT_MASS_SEND',
    });
    expect(ctx.requestHumanTakeover).toHaveBeenCalledTimes(1);
    expect((res.data as { draftSaved: boolean }).draftSaved).toBe(false);
  });
});
