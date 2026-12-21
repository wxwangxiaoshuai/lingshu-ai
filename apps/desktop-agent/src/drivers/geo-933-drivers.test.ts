import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createDefaultDriverRegistry, DesktopDriverRegistry } from './registry.js';
import { toutiaoArticleDriver } from './toutiao-article.driver.js';
import { sohuArticleDriver } from './sohu-article.driver.js';
import { xiaohongshuNoteDriver } from './xiaohongshu-note.driver.js';
import { douyinImageTextDriver } from './douyin-imagetext.driver.js';
import { xiaohongshuBackfillUrlDriver } from './xiaohongshu-backfill-url.driver.js';
import { douyinBackfillUrlDriver } from './douyin-backfill-url.driver.js';
import { createDesktopSlotManager } from '../main/slot-manager.js';
import type { DesktopActionDriver, DesktopBrowserPageLike, DesktopDriverContext } from './types.js';

function createStubPage(opts: {
  initialUrl?: string;
  finalUrl?: string;
  evalResult?: unknown;
  locatorCounts?: Record<string, number>;
}): DesktopBrowserPageLike {
  let currentUrl = opts.initialUrl ?? 'about:blank';
  return {
    async goto(url) {
      currentUrl = opts.initialUrl ?? url;
    },
    async waitForLoadState() {},
    async title() {
      return '测试页';
    },
    url: () => currentUrl,
    async evaluate() {
      return (opts.evalResult ?? []) as never;
    },
    async screenshot() {
      return Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    },
    async close() {},
    async fill() {},
    async click() {
      if (opts.finalUrl) currentUrl = opts.finalUrl;
    },
    async setInputFiles() {},
    async locatorCount(sel) {
      return opts.locatorCounts?.[sel] ?? 0;
    },
  };
}

function createStubCtx(page: DesktopBrowserPageLike, overrides?: Partial<DesktopDriverContext>): DesktopDriverContext {
  return {
    executionId: 'aldg_test_1',
    idempotencyKey: 'idem_test_1',
    slotId: 'dslot_test_1',
    signal: new AbortController().signal,
    page,
    reportProgress: vi.fn(async () => {}),
    requestHumanTakeover: vi.fn(async () => 'RESUMED' as const),
    captureAndUploadEvidence: vi.fn(async () => ({ fileId: 'file_ev_1', mimeType: 'image/png' as const, bytes: 128 })),
    downloadTempFile: vi.fn(async (fid) => `/tmp/${fid}.png`),
    ...overrides,
  };
}

describe('933 T7 / TC-07 & TC-10: 4 发布 + 2 回查驱动与 slot-manager 同步去重/临时目录清零', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lingshu-slot-mgr-test-'));

  afterAll(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('默认注册表包含全部 4 发布 + 2 回查新驱动', () => {
    const codes = createDefaultDriverRegistry().listCodes();
    expect(codes).toContain('toutiao.article');
    expect(codes).toContain('sohu.article');
    expect(codes).toContain('xiaohongshu.note');
    expect(codes).toContain('douyin.imagetext');
    expect(codes).toContain('xiaohongshu.backfill_url');
    expect(codes).toContain('douyin.backfill_url');
  });

  it('4 个发布驱动支持 PUBLISH/DRAFT 双模式、审核中 needsBackfillUrl 与 NEED_HUMAN 接管', async () => {
    // 头条 PUBLISH
    const ttRes = await toutiaoArticleDriver.execute(
      createStubCtx(createStubPage({ finalUrl: 'https://www.toutiao.com/article/7389123456789012345/' })),
      { mode: 'PUBLISH', title: '头条测试', bodyMarkdown: '正文' },
    );
    expect(ttRes.data.publishedUrl).toContain('7389123456789012345');
    expect(ttRes.data.draftSaved).toBe(false);

    // 搜狐 DRAFT
    const shRes = await sohuArticleDriver.execute(
      createStubCtx(createStubPage({})),
      { mode: 'DRAFT', title: '搜狐草稿', bodyMarkdown: '正文' },
    );
    expect(shRes.data.draftSaved).toBe(true);

    // 小红书 PUBLISH（审核中未出直链 -> needsBackfillUrl = true）+ 触发 NEED_HUMAN 恢复
    let captchaHits = 1;
    const xhsPage = createStubPage({ evalResult: '已提交审核', finalUrl: 'https://creator.xiaohongshu.com/publish/success' });
    xhsPage.locatorCount = async (sel) => (sel.includes('captcha') && captchaHits-- > 0 ? 1 : 0);
    const xhsCtx = createStubCtx(xhsPage);
    const xhsRes = await xiaohongshuNoteDriver.execute(xhsCtx, {
      mode: 'PUBLISH',
      title: '小红书笔记',
      bodyMarkdown: '干货正文',
      tags: ['口腔科普'],
      mediaFileIds: ['file_card_1', 'file_card_2'],
    });
    expect(xhsCtx.requestHumanTakeover).toHaveBeenCalledTimes(1);
    expect(xhsRes.data.publishedUrl).toBeNull();
    expect(xhsRes.data.needsBackfillUrl).toBe(true);

    // 抖音图文 DRAFT
    const dyRes = await douyinImageTextDriver.execute(
      createStubCtx(createStubPage({ evalResult: '草稿保存成功' })),
      { mode: 'DRAFT', title: '抖音图文', bodyMarkdown: '正文', mediaFileIds: ['file_card_1'] },
    );
    expect(dyRes.data.draftSaved).toBe(true);
  });

  it('2 个二次回查驱动：登录过期静默返回（不抛异常不弹窗），命中标题返回直链并存证', async () => {
    const loginExpiredRes = await xiaohongshuBackfillUrlDriver.execute(
      createStubCtx(createStubPage({ initialUrl: 'https://creator.xiaohongshu.com/login' })),
      { contentId: 'gsc_1', expectedTitle: '成都种植牙避坑', backfillAttempt: 1 },
    );
    expect(loginExpiredRes.data).toEqual({ found: false, publishedUrl: null, skippedReason: 'LOGIN_EXPIRED' });

    const hitRes = await douyinBackfillUrlDriver.execute(
      createStubCtx(
        createStubPage({
          initialUrl: 'https://creator.douyin.com/creator-micro/content/manage',
          evalResult: [{ text: '成都种植牙避坑指南', href: 'https://www.douyin.com/note/7390123456789012345' }],
        }),
      ),
      { contentId: 'gsc_2', expectedTitle: '成都种植牙避坑指南', backfillAttempt: 2 },
    );
    expect(hitRes.data).toEqual({
      found: true,
      publishedUrl: 'https://www.douyin.com/note/7390123456789012345',
    });
    expect(hitRes.evidenceFileIds).toEqual(['file_ev_1']);
  });

  it('slot-manager 同步 inFlight 去重、24h 持久化重放、backfill 不缓存与顶层 finally 物理清零 execTempDir', async () => {
    let releaseFirst!: () => void;
    let execCount = 0;
    let observedTempDir = '';

    const slowDriver: DesktopActionDriver<{ fail?: boolean }, { ok: boolean }> = {
      actionCode: 'xiaohongshu.note',
      scope: 'BROWSER_SLOT',
      async execute(ctx, args) {
        execCount += 1;
        const p = await ctx.downloadTempFile!('file_img_1');
        observedTempDir = path.dirname(p);
        expect(fs.existsSync(p)).toBe(true);
        if (execCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
        if (args.fail) throw new Error('SIMULATED_MID_ERROR');
        return { summary: 'ok', data: { ok: true }, evidenceFileIds: [] };
      },
    };

    const backfillDriver: DesktopActionDriver<Record<string, unknown>, { found: boolean }> = {
      actionCode: 'xiaohongshu.backfill_url',
      scope: 'BROWSER_SLOT',
      async execute() {
        execCount += 1;
        return { summary: 'backfill', data: { found: false }, evidenceFileIds: [] };
      },
    };

    const registry = new DesktopDriverRegistry().register(slowDriver).register(backfillDriver);
    const results: Array<{ executionId: string; status: string }> = [];

    const mgr = createDesktopSlotManager({
      profilesRootDir: tempRoot,
      apiBaseUrl: 'http://127.0.0.1:3000',
      getAuthHeader: () => 'Bearer test',
      registry,
      compressScreenshot: async (buf) => ({ buffer: buf, mimeType: 'image/png' }),
      onProgress: () => {},
      onResult: (r) => results.push({ executionId: r.executionId, status: r.status }),
      launchPageOverride: async () => ({ page: createStubPage({}), close: async () => {} }),
      downloadTempFileOverride: async (_execId, fid, dir) => {
        const filePath = path.join(dir, `${fid}.png`);
        fs.writeFileSync(filePath, Buffer.from('fake-png'));
        return filePath;
      },
    });

    // 1. 首次受理成功
    const r1 = mgr.acceptDispatch({
      executionId: 'aldg_run_1',
      idempotencyKey: 'idem_xhs_unique_1',
      slotId: 'dslot_1',
      actionCode: 'xiaohongshu.note',
      taskTitle: '测试发帖',
      args: {},
    });
    expect(r1.accepted).toBe(true);

    // 2. 在途重复同幂等键：同步返回 DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT（不 throw）
    const rDup = mgr.acceptDispatch({
      executionId: 'aldg_run_1_dup',
      idempotencyKey: 'idem_xhs_unique_1',
      slotId: 'dslot_2',
      actionCode: 'xiaohongshu.note',
      taskTitle: '重复发帖',
      args: {},
    });
    expect(rDup).toMatchObject({ accepted: false, errorCode: 'DESKTOP_EXECUTION_DUPLICATE_IN_FLIGHT' });

    // 等待第 1 次完成并校验 execTempDir 已被 finally 物理清空
    await vi.waitFor(() => expect(releaseFirst).toBeDefined());
    releaseFirst();
    await vi.waitFor(() => expect(results.length).toBe(1));
    expect(fs.existsSync(observedTempDir)).toBe(false);

    // 3. 24h 内重放相同幂等键：直接返回 accepted:true 并微任务补发终态，绝不二次执行驱动
    const rReplay = mgr.acceptDispatch({
      executionId: 'aldg_run_1_replay',
      idempotencyKey: 'idem_xhs_unique_1',
      slotId: 'dslot_1',
      actionCode: 'xiaohongshu.note',
      taskTitle: '重放发帖',
      args: {},
    });
    expect(rReplay.accepted).toBe(true);
    await vi.waitFor(() => expect(results.length).toBe(2));
    expect(execCount).toBe(1);

    // 4. 驱动中途抛错路径：同样物理清空 execTempDir
    mgr.acceptDispatch({
      executionId: 'aldg_run_fail',
      idempotencyKey: 'idem_xhs_fail_2',
      slotId: 'dslot_1',
      actionCode: 'xiaohongshu.note',
      taskTitle: '异常发帖',
      args: { fail: true },
    });
    await vi.waitFor(() => expect(results.length).toBe(3));
    expect(results[2]!.status).toBe('FAILED');
    expect(fs.existsSync(observedTempDir)).toBe(false);

    // 5. *.backfill_url 不写 24h 缓存：同键连续两次均会真实执行
    const beforeBackfill = execCount;
    mgr.acceptDispatch({
      executionId: 'aldg_bf_1',
      idempotencyKey: 'idem_bf_same',
      slotId: 'dslot_1',
      actionCode: 'xiaohongshu.backfill_url',
      taskTitle: '回查1',
      args: {},
    });
    await vi.waitFor(() => expect(execCount).toBe(beforeBackfill + 1));
    mgr.acceptDispatch({
      executionId: 'aldg_bf_2',
      idempotencyKey: 'idem_bf_same',
      slotId: 'dslot_1',
      actionCode: 'xiaohongshu.backfill_url',
      taskTitle: '回查2',
      args: {},
    });
    await vi.waitFor(() => expect(execCount).toBe(beforeBackfill + 2));
  });
});
