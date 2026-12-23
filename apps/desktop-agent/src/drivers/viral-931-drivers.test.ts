import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultDriverRegistry } from './registry.js';
import { douyinVideoDriver } from './douyin-video.driver.js';
import { wechatChannelsVideoDriver } from './wechat-channels-video.driver.js';
import { viralBenchmarkSweepDriver } from './viral-benchmark-sweep.driver.js';
import { viralMetricsCollectDriver } from './viral-metrics-collect.driver.js';
import { cleanupDesktopTempDirsOnBoot, TerminalReceiptQueue } from '../main/terminal-receipt-queue.js';
import type { DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

function createStubPage(overrides: Partial<DesktopBrowserPageLike> = {}): DesktopBrowserPageLike {
  return {
    goto: vi.fn().mockResolvedValue(undefined),
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
    title: vi.fn().mockResolvedValue('创作者中心'),
    url: vi.fn().mockReturnValue('https://creator.douyin.com/video/99887766'),
    evaluate: vi.fn().mockResolvedValue({ plays: 1200, likes: 88, collects: 30, comments: 12, shares: 5 }),
    screenshot: vi.fn().mockResolvedValue(Buffer.from('png')),
    close: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    click: vi.fn().mockResolvedValue(undefined),
    setInputFiles: vi.fn().mockResolvedValue(undefined),
    locatorCount: vi.fn().mockResolvedValue(0),
    content: vi.fn().mockResolvedValue('<html>正常页面</html>'),
    ...overrides,
  };
}

describe('Feature 931 desktop drivers & safety guards (T6 / AC-08 / AC-09)', () => {
  it('registers all 4 new 931 action drivers in default registry', () => {
    const codes = createDefaultDriverRegistry().listCodes();
    expect(codes).toContain('douyin.video');
    expect(codes).toContain('wechat_channels.video');
    expect(codes).toContain('viral.benchmark_sweep');
    expect(codes).toContain('viral.metrics_collect');
  });

  it('douyin.video enforces preSubmitCheck Fail-Closed and cleans temp video in finally', async () => {
    const tmpFile = path.join(os.tmpdir(), `lingshu-test-vid-${Date.now()}.mp4`);
    await fs.writeFile(tmpFile, 'dummy-mp4');
    const page = createStubPage();
    const ctx: DesktopDriverContext = {
      executionId: 'dexec_1',
      idempotencyKey: 'idem_1',
      signal: new AbortController().signal,
      page,
      reportProgress: vi.fn().mockResolvedValue(undefined),
      requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
      captureAndUploadEvidence: vi.fn().mockResolvedValue({ fileId: 'file_ev_1', mimeType: 'image/png', bytes: 100 }),
      downloadTempFile: vi.fn().mockResolvedValue(tmpFile),
      preSubmitCheck: vi.fn().mockRejectedValue(new Error('503 Network Timeout')),
    };

    const res = await douyinVideoDriver.execute(ctx, {
      publishItemId: 'vpub_1',
      videoFileId: 'file_vid_1',
      title: '静安店真实探店',
      hashtags: ['同城好店'],
    });
    expect(res.data.status).toBe('PRE_SUBMIT_ABORTED');
    expect(res.data.submitAttempted).toBe(false);
    expect(page.click).not.toHaveBeenCalled();
    // 临时视频文件必须在 finally 中被删除
    await expect(fs.stat(tmpFile)).rejects.toThrow();

    // 未注入 preSubmitCheck 时同样严格 Fail-Closed，严禁静默放行点击发布
    const tmpFile2 = path.join(os.tmpdir(), `lingshu-test-vid-missing-${Date.now()}.mp4`);
    await fs.writeFile(tmpFile2, 'dummy-mp4');
    const page2 = createStubPage();
    const resMissing = await douyinVideoDriver.execute(
      {
        ...ctx,
        page: page2,
        downloadTempFile: vi.fn().mockResolvedValue(tmpFile2),
        preSubmitCheck: undefined,
      },
      {
        publishItemId: 'vpub_missing',
        videoFileId: 'file_vid_missing',
        title: '未注入复核通道不应发布',
      },
    );
    expect(resMissing.data.status).toBe('PRE_SUBMIT_ABORTED');
    expect(resMissing.data.reason).toBe('PRE_SUBMIT_CHECK_UNAVAILABLE');
    expect(page2.click).not.toHaveBeenCalled();
    await expect(fs.stat(tmpFile2)).rejects.toThrow();
  });

  it('wechat_channels.video publishes when preSubmitCheck allows and cleans temp video', async () => {
    const tmpFile = path.join(os.tmpdir(), `lingshu-test-wc-${Date.now()}.mp4`);
    await fs.writeFile(tmpFile, 'dummy-mp4');
    const page = createStubPage({ url: vi.fn().mockReturnValue('https://channels.weixin.qq.com/post/123') });
    const ctx: DesktopDriverContext = {
      executionId: 'dexec_2',
      idempotencyKey: 'idem_2',
      signal: new AbortController().signal,
      page,
      reportProgress: vi.fn().mockResolvedValue(undefined),
      requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
      captureAndUploadEvidence: vi.fn().mockResolvedValue({ fileId: 'file_ev_2', mimeType: 'image/png', bytes: 100 }),
      downloadTempFile: vi.fn().mockResolvedValue(tmpFile),
      preSubmitCheck: vi.fn().mockResolvedValue({ allowed: true }),
    };

    const res = await wechatChannelsVideoDriver.execute(ctx, {
      publishItemId: 'vpub_2',
      videoFileId: 'file_vid_2',
      title: '门店体验分享',
    });
    expect(res.data.status).toBe('PUBLISHED');
    expect(res.data.submitAttempted).toBe(true);
    expect(res.evidenceFileIds).toEqual(['file_ev_2']);
    await expect(fs.stat(tmpFile)).rejects.toThrow();
  });

  it('viral.metrics_collect marks deleted works UNAVAILABLE and viral.benchmark_sweep degrades on anti-bot', async () => {
    const unavailablePage = createStubPage({ content: vi.fn().mockResolvedValue('作品已删除或已设为私密') });
    const baseCtx = (page: DesktopBrowserPageLike): DesktopDriverContext => ({
      executionId: 'dexec_3',
      idempotencyKey: 'idem_3',
      signal: new AbortController().signal,
      page,
      reportProgress: vi.fn().mockResolvedValue(undefined),
      requestHumanTakeover: vi.fn().mockResolvedValue('RESUMED'),
      captureAndUploadEvidence: vi.fn().mockResolvedValue({ fileId: 'file_ev', mimeType: 'image/png', bytes: 10 }),
    });

    const metricsRes = await viralMetricsCollectDriver.execute(baseCtx(unavailablePage), {
      publishItemId: 'vpub_3',
      workUrl: 'https://www.douyin.com/video/1',
      platform: 'douyin',
    });
    expect(metricsRes.data.visibility).toBe('UNAVAILABLE');

    const blockedPage = createStubPage({ content: vi.fn().mockResolvedValue('请完成验证码后访问') });
    const sweepRes = await viralBenchmarkSweepDriver.execute(baseCtx(blockedPage), {
      platform: 'douyin',
      profileUrl: 'https://www.douyin.com/user/1',
    });
    expect(sweepRes.data.degraded).toBe(true);
  });

  it('TerminalReceiptQueue persists until ACK and cleanupDesktopTempDirsOnBoot cleans both temp dirs', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'ls-931-q-'));
    const userData = path.join(tmpBase, 'userData');
    const fakeTmp = path.join(tmpBase, 'osTmp');
    await fs.mkdir(path.join(userData, 'tmp-viral'), { recursive: true });
    await fs.mkdir(path.join(fakeTmp, 'lingshu-exec-abc'), { recursive: true });

    const queue = new TerminalReceiptQueue(userData);
    await queue.enqueue({
      executionId: 'dexec_q1',
      publishItemId: 'vpub_q1',
      status: 'COMPLETED',
      payload: { workId: 'w1' },
      createdAtIso: new Date().toISOString(),
    });
    expect(await queue.list()).toHaveLength(1);
    await queue.acknowledge('dexec_q1');
    expect(await queue.list()).toHaveLength(0);

    await cleanupDesktopTempDirsOnBoot(fakeTmp, userData);
    await expect(fs.stat(path.join(userData, 'tmp-viral'))).rejects.toThrow();
    await expect(fs.stat(path.join(fakeTmp, 'lingshu-exec-abc'))).rejects.toThrow();
    await fs.rm(tmpBase, { recursive: true, force: true });
  });
});
