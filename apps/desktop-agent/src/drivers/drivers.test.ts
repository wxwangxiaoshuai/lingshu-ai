import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createDeviceCredentialStore } from '../main/credential-store.js';
import { createDesktopWssClient, type WssSocketLike } from '../main/wss-client.js';
import { createDefaultDriverRegistry } from './registry.js';
import { createLadderScreenshotCompressor } from './screenshot-compressor.js';
import { assertSafeProbeUrl, webProbeDriver } from './web-probe.driver.js';
import { zhihuArticleDriver } from './zhihu-article.driver.js';
import type { DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

function createMockCtx(page: DesktopBrowserPageLike, signal?: AbortSignal): DesktopDriverContext {
  return {
    executionId: 'aldg_test',
    idempotencyKey: 'idem_test',
    slotId: 'dslot_test',
    signal: signal ?? new AbortController().signal,
    page,
    reportProgress: vi.fn(async () => {}),
    requestHumanTakeover: vi.fn(async () => 'RESUMED' as const),
    captureAndUploadEvidence: vi.fn(async () => ({
      fileId: 'file_test_evidence',
      mimeType: 'image/png' as const,
      bytes: 1024,
    })),
  };
}

describe('desktop-agent drivers & runtime', () => {
  it('默认注册表包含 web.probe 与 zhihu.article', () => {
    const reg = createDefaultDriverRegistry();
    expect(reg.listCodes()).toEqual([
      'web.probe',
      'zhihu.article',
      'geo.probe.doubao',
      'geo.probe.deepseek',
      'geo.probe.yuanbao',
      'baijiahao.article',
      'wechat_mp.article',
      'toutiao.article',
      'sohu.article',
      'xiaohongshu.note',
      'douyin.imagetext',
      'xiaohongshu.backfill_url',
      'douyin.backfill_url',
      'douyin.video',
      'wechat_channels.video',
      'viral.benchmark_sweep',
      'viral.metrics_collect',
    ]);
  });

  it('web.probe 提取标题、正文摘要并完成存证，且拦截 file:// 与内网 SSRF 地址', async () => {
    expect(() => assertSafeProbeUrl('file:///etc/passwd')).toThrow('WEB_PROBE_UNSAFE_PROTOCOL');
    expect(() => assertSafeProbeUrl('http://127.0.0.1:8080/admin')).toThrow('WEB_PROBE_PRIVATE_HOST_BLOCKED');
    expect(() => assertSafeProbeUrl('http://169.254.169.254/latest')).toThrow('WEB_PROBE_PRIVATE_HOST_BLOCKED');
    expect(() => assertSafeProbeUrl('http://localhost:3001')).toThrow('WEB_PROBE_PRIVATE_HOST_BLOCKED');

    const page: DesktopBrowserPageLike = {
      goto: vi.fn(async () => {}),
      title: vi.fn(async () => '灵枢官网'),
      url: () => 'https://example.com',
      evaluate: vi.fn(async () => '正文内容' as never),
      screenshot: vi.fn(async () => Buffer.from('png')),
      close: vi.fn(async () => {}),
    };
    const ctx = createMockCtx(page);
    const res = await webProbeDriver.execute(ctx, { url: 'https://example.com' });
    expect(res.data.title).toBe('灵枢官网');
    expect(res.evidenceFileIds).toEqual(['file_test_evidence']);
  });

  it('zhihu.article 使用 DOM 选择器检测验证码、限制接管轮次并清理配图临时文件', async () => {
    let checks = 0;
    const tmpImg = path.join(os.tmpdir(), `lingshu_test_img_${Date.now()}.png`);
    await fs.writeFile(tmpImg, Buffer.from('img'));
    const setInputFiles = vi.fn(async () => {});
    const waitForURL = vi.fn(async () => {});
    const page: DesktopBrowserPageLike = {
      goto: vi.fn(async () => {}),
      waitForLoadState: vi.fn(async () => {}),
      waitForURL,
      title: vi.fn(async () => '写文章'),
      url: () => 'https://zhuanlan.zhihu.com/p/12345',
      locatorCount: vi.fn(async (sel: string) => {
        if (sel === '.Captcha-container') {
          checks += 1;
          return checks === 1 ? 1 : 0;
        }
        return 0;
      }),
      evaluate: vi.fn(async () => '' as never),
      screenshot: vi.fn(async () => Buffer.from('png')),
      close: vi.fn(async () => {}),
      fill: vi.fn(async () => {}),
      click: vi.fn(async () => {}),
      setInputFiles,
    };
    const ctx: DesktopDriverContext = {
      ...createMockCtx(page),
      downloadTempFile: vi.fn(async () => tmpImg),
    };
    const res = await zhihuArticleDriver.execute(ctx, {
      mode: 'PUBLISH',
      title: '测试标题',
      bodyMarkdown: '测试正文',
      imageFileIds: ['file_img_1'],
    });
    expect(ctx.requestHumanTakeover).toHaveBeenCalledWith('CAPTCHA_REQUIRED', expect.any(String));
    expect(setInputFiles).toHaveBeenCalledWith('input[type="file"]', [tmpImg]);
    expect(waitForURL).toHaveBeenCalled();
    expect(res.data.mode).toBe('PUBLISH');
    await expect(fs.access(tmpImg)).rejects.toThrow();
  });

  it('zhihu.article 持续触发验证码超过 MAX_TAKEOVER_ROUNDS 时主动终止防死循环', async () => {
    const page: DesktopBrowserPageLike = {
      goto: vi.fn(async () => {}),
      waitForLoadState: vi.fn(async () => {}),
      title: vi.fn(async () => '写文章'),
      url: () => 'https://zhuanlan.zhihu.com/write',
      locatorCount: vi.fn(async (sel: string) => (sel === '.Captcha-container' ? 1 : 0)),
      evaluate: vi.fn(async () => '' as never),
      screenshot: vi.fn(async () => Buffer.from('png')),
      close: vi.fn(async () => {}),
      fill: vi.fn(async () => {}),
      click: vi.fn(async () => {}),
    };
    const ctx = createMockCtx(page);
    await expect(
      zhihuArticleDriver.execute(ctx, { mode: 'DRAFT', title: 't', bodyMarkdown: 'b' }),
    ).rejects.toThrow('DESKTOP_HUMAN_TAKEOVER_LIMIT_EXCEEDED');
  });

  it('阶梯压缩器对超限 PNG 自动降质并支持窄长图缩放至 320px', async () => {
    let currentWidth = 500;
    const makeImg = (w: number) => ({
      toJPEG: (q: number) => Buffer.alloc(w <= 375 && q <= 60 ? 6 : 20),
      resize: ({ width }: { width: number }) => {
        currentWidth = width;
        return makeImg(width);
      },
      getSize: () => ({ width: currentWidth, height: 4000 }),
    });
    const compressor = createLadderScreenshotCompressor(() => makeImg(currentWidth));
    const out = await compressor(Buffer.alloc(30), 10);
    expect(out.mimeType).toBe('image/jpeg');
    expect(out.buffer.byteLength).toBeLessThanOrEqual(10);
  });

  it('AbortSignal 触发时立即关闭页面', async () => {
    const ctrl = new AbortController();
    const closeFn = vi.fn(async () => {});
    const page: DesktopBrowserPageLike = {
      goto: vi.fn(async () => {
        ctrl.abort();
      }),
      title: vi.fn(async () => '测试'),
      url: () => 'https://example.com',
      evaluate: vi.fn(async () => '' as never),
      screenshot: vi.fn(async () => Buffer.from('png')),
      close: closeFn,
    };
    const ctx = createMockCtx(page, ctrl.signal);
    await expect(webProbeDriver.execute(ctx, { url: 'https://example.com' })).rejects.toThrow(
      'DESKTOP_EXECUTION_ABORTED',
    );
    expect(closeFn).toHaveBeenCalled();
  });

  it('safeStorage 凭证存取与 WSS 收到 4001 立即触发撤销清理', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lingshu-cred-'));
    try {
      const store = createDeviceCredentialStore({
        userDataDir: tmpDir,
        safeStorage: {
          isEncryptionAvailable: () => true,
          encryptString: (s) => Buffer.from(s, 'utf8'),
          decryptString: (b) => b.toString('utf8'),
        },
      });
      await store.save({ deviceId: 'ddev_1', deviceSecret: 'sec_1234567890123456', tenantName: '测试店', storeName: null });
      expect((await store.load())?.deviceId).toBe('ddev_1');

      const listeners = new Map<string, Array<(ev: { data?: unknown; code?: number }) => void>>();
      const fakeWs: WssSocketLike = {
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        addEventListener: (type, fn) => {
          const arr = listeners.get(type) ?? [];
          arr.push(fn);
          listeners.set(type, arr);
        },
      };
      const onRevoked = vi.fn();
      const client = createDesktopWssClient({
        wssUrl: 'ws://localhost:3001/ws/v1/desktop',
        appVersion: '0.1.0',
        getAuthHeader: () => 'Device ddev_1:sec_1234567890123456',
        getPaused: () => false,
        getSlotHealthSnapshot: () => [],
        onDispatch: () => ({ accepted: true }),
        onQuery: () => ({ status: 'NOT_FOUND' }),
        onCancel: () => ({ status: 'UNREACHABLE' }),
        onSlotSync: () => {},
        onRevoked,
        createSocket: () => fakeWs,
      });
      client.start();
      for (const fn of listeners.get('close') ?? []) fn({ code: 4001 });
      expect(onRevoked).toHaveBeenCalledTimes(1);
      await store.clear();
      expect(await store.load()).toBeNull();
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

import { confirmSubmission, matchPublishedLink } from './publication-confirmation.js';

it('回查跳过空标题，重名或仅前缀相同不能自动归因', () => {
  const rows = [{ text: '', href: 'wrong' }, { text: '目标', href: 'correct' }];
  expect(matchPublishedLink(rows, '目标', 20)).toBe('correct');
  expect(matchPublishedLink(rows, '目标详情', 20)).toBeNull();
  expect(matchPublishedLink([...rows, { text: '目标', href: 'other' }], '目标', 20)).toBeNull();
});

it('提交后验证码需接管，平台拒绝不能误报成功', async () => {
  const page = { evaluate: async () => '发布失败' } as unknown as DesktopBrowserPageLike;
  const ctx = createMockCtx(page);
  let blocked = true;
  await expect(confirmSubmission(ctx, page, false, async () => {
    if (!blocked) return null;
    blocked = false;
    return 'CAPTCHA_REQUIRED';
  }, null)).rejects.toThrow('未确认');
  expect(ctx.requestHumanTakeover).toHaveBeenCalledOnce();
  await expect(confirmSubmission(ctx, page, true, async () => null, null)).rejects.toThrow('未确认');
});
