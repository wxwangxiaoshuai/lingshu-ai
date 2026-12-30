import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PreprocessBinaryManager } from '../preprocess/binary-manager.js';
import type { DesktopMediaProcessor } from '../preprocess/media-processor.js';
import { DesktopPreprocessStore } from '../preprocess/preprocess-store.js';
import { DesktopSyncEngine } from './sync-engine.js';
import { LocalFolderWhitelistStore } from './whitelist-store.js';

describe('DesktopSyncEngine (P1-2 pendingRetry & DEFER_NEXT_CHUNK)', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  async function setupFolder() {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'lingshu-sync-engine-'));
    tempDirs.push(tmp);
    const dataDir = path.join(tmp, 'userdata');
    const folderDir = path.join(tmp, 'photos');
    await fsp.mkdir(folderDir, { recursive: true });
    const store = new LocalFolderWhitelistStore(dataDir);
    await store.load();
    await store.upsert({
      folderId: 'df_test_01',
      realPath: await fsp.realpath(folderDir),
      displayName: '门店实拍',
      locationHint: '电脑桌面 → 门店实拍',
      isDefaultDropBox: true,
    });
    return { folderDir, store };
  }

  it('写入中文件首轮未稳进入 pendingRetry，次轮写稳后正常上传入库', async () => {
    const { folderDir, store } = await setupFolder();
    const filePath = path.join(folderDir, 'fresh.jpg');
    await fsp.writeFile(filePath, Buffer.from([1, 2, 3, 4]));

    // 模拟首轮复核期间仍在追加写入，25ms 后停止写入
    setTimeout(() => {
      void fsp.appendFile(filePath, Buffer.from([5, 6, 7, 8]));
    }, 15);

    const uploadedFileNames: string[] = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/asset-sync/precheck')) {
        const body = JSON.parse(String(init?.body)) as {
          items: Array<{ clientItemId: string; fileName: string }>;
        };
        return new Response(
          JSON.stringify({
            data: {
              batchId: 'dsb_01',
              decisions: body.items.map((it) => ({
                clientItemId: it.clientItemId,
                action: 'UPLOAD',
                ticket: {
                  fileId: 'file_01',
                  presignIdempotencyKey: 'pk_01',
                  uploadUrl: 'https://cos.local/upload/1',
                  headers: {},
                },
              })),
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://cos.local/upload/')) {
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/asset-sync/confirm')) {
        uploadedFileNames.push('fresh.jpg');
        return new Response(JSON.stringify({ data: { analysis: 'QUEUED' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: () => undefined,
      stableRetryIntervalMs: 40,
    });

    await engine.runFolderSync({
      folderId: 'df_test_01',
      triggerSource: 'MANUAL',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });

    expect(uploadedFileNames).toEqual(['fresh.jpg']);
    expect(engine.getSnapshot().uploaded).toBe(1);
    expect(fetchMock).toHaveBeenCalled();
  });

  it('服务端返回 DEFER_NEXT_CHUNK 时自动重新入队续传，超重试上限计入 failed', async () => {
    const { folderDir, store } = await setupFolder();
    const okFile = path.join(folderDir, 'ok.jpg');
    const stuckFile = path.join(folderDir, 'stuck.jpg');
    const oldTime = new Date(Date.now() - 60_000);
    await fsp.writeFile(okFile, Buffer.from('ok-image-bytes'));
    await fsp.writeFile(stuckFile, Buffer.from('stuck-image-bytes'));
    await fsp.utimes(okFile, oldTime, oldTime);
    await fsp.utimes(stuckFile, oldTime, oldTime);

    const precheckCallsByName = new Map<string, number>();
    const completePayloads: Array<{ stats?: { uploaded: number; failed: number } }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/asset-sync/precheck')) {
        const body = JSON.parse(String(init?.body)) as {
          items: Array<{ clientItemId: string; fileName: string }>;
        };
        const decisions = body.items.map((it) => {
          const count = (precheckCallsByName.get(it.fileName) ?? 0) + 1;
          precheckCallsByName.set(it.fileName, count);
          if (it.fileName === 'ok.jpg' && count === 1) {
            return { clientItemId: it.clientItemId, action: 'DEFER_NEXT_CHUNK', reasonZh: '分片票据上限延后' };
          }
          if (it.fileName === 'stuck.jpg') {
            return { clientItemId: it.clientItemId, action: 'DEFER_NEXT_CHUNK', reasonZh: '持续限流' };
          }
          return {
            clientItemId: it.clientItemId,
            action: 'UPLOAD',
            ticket: {
              fileId: 'file_ok',
              presignIdempotencyKey: 'pk_ok',
              uploadUrl: 'https://cos.local/upload/ok',
              headers: {},
            },
          };
        });
        return new Response(JSON.stringify({ data: { batchId: 'dsb_02', decisions } }), { status: 200 });
      }
      if (url.startsWith('https://cos.local/upload/')) {
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/asset-sync/confirm')) {
        return new Response(JSON.stringify({ data: { analysis: 'STORED_ONLY' } }), { status: 200 });
      }
      if (url.endsWith('/complete')) {
        completePayloads.push(JSON.parse(String(init?.body)) as { stats?: { uploaded: number; failed: number } });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: () => undefined,
      stableRetryIntervalMs: 10,
    });

    await engine.runFolderSync({
      folderId: 'df_test_01',
      triggerSource: 'MANUAL',
      understandMode: 'STORED_ONLY',
      onlyRecent30d: false,
    });

    // ok.jpg 第 1 次 DEFER 后第 2 次成功上传
    expect(precheckCallsByName.get('ok.jpg')).toBe(2);
    // stuck.jpg 初次 + 3 次重试后计入 failed（防死循环）
    expect(precheckCallsByName.get('stuck.jpg')).toBe(4);
    expect(completePayloads[0]?.stats?.uploaded).toBe(1);
    expect(completePayloads[0]?.stats?.failed).toBe(1);
  });

  it('921：空间满最前置拦截（零转码）并正常执行远程 complete 与 hands.result（BR-05 / F-06）', async () => {
    const { folderDir, store } = await setupFolder();
    const vidPath = path.join(folderDir, 'demo.mov');
    const oldTime = new Date(Date.now() - 60_000);
    await fsp.writeFile(vidPath, Buffer.alloc(1024));
    await fsp.utimes(vidPath, oldTime, oldTime);

    const dataDir = path.join(path.dirname(folderDir), 'userdata');
    const preprocessStore = new DesktopPreprocessStore(dataDir);
    await preprocessStore.load();

    const ensureReady = vi.fn();
    const fakeBin = { isReady: () => true, ensureReady, abortDownload: vi.fn() } as unknown as PreprocessBinaryManager;
    const fakeProc = { abortAll: vi.fn() } as unknown as DesktopMediaProcessor;

    const completePayloads: Array<{ status: string; stats: { quotaBlocked: number } }> = [];
    const remoteResults: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/complete')) {
        completePayloads.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: () => undefined,
      onRemoteResult: (p) => remoteResults.push(p),
      getPlanCode: () => 'TRIAL',
      getAssetQuota: () => ({ usedBytes: 2_000, quotaBytes: 2_000 }),
      preprocessStore,
      binaryManager: fakeBin,
      mediaProcessor: fakeProc,
      stableRetryIntervalMs: 10,
    });

    await engine.runFolderSync({
      folderId: 'df_test_01',
      batchId: 'dsb_full',
      executionId: 'exec_full',
      triggerSource: 'AGENT_CHAT',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });

    expect(ensureReady).not.toHaveBeenCalled();
    expect(completePayloads[0]?.status).toBe('PARTIAL_BLOCKED');
    expect(completePayloads[0]?.stats.quotaBlocked).toBe(1);
    expect(remoteResults).toHaveLength(1);
  });

  it('921：.mov 压缩改写 .mp4 + 流式 PUT 带 Content-Length + 二次同步 preview-dedup 0 转码跳过（AC-01 / AC-05）', async () => {
    const { folderDir, store } = await setupFolder();
    const movPath = path.join(folderDir, 'shoot.mov');
    const oldTime = new Date(Date.now() - 60_000);
    await fsp.writeFile(movPath, Buffer.alloc(4096, 7));
    await fsp.utimes(movPath, oldTime, oldTime);

    const dataDir = path.join(path.dirname(folderDir), 'userdata');
    const preprocessStore = new DesktopPreprocessStore(dataDir);
    await preprocessStore.load();

    const tempOut = path.join(dataDir, 'preprocess-tmp', 'shoot-out.mp4');
    const compressVideo = vi.fn(async () => {
      await fsp.mkdir(path.dirname(tempOut), { recursive: true });
      await fsp.writeFile(tempOut, Buffer.alloc(1024, 3));
      return {
        usedOriginal: false,
        outputPath: tempOut,
        outputFileName: 'shoot.mp4',
        outputMimeType: 'video/mp4',
        outputSizeBytes: 1024,
        outputDurationSec: 45,
      };
    });
    const fakeBin = {
      isReady: () => true,
      ensureReady: vi.fn(async () => ({ ffmpegPath: 'ff', ffprobePath: 'fp' })),
      abortDownload: vi.fn(),
    } as unknown as PreprocessBinaryManager;
    const fakeProc = {
      probeMedia: vi.fn(async () => ({ durationSec: 45, width: 3840, height: 2160, codecName: 'hevc', hasAlpha: false })),
      compressVideo,
      abortAll: vi.fn(),
    } as unknown as DesktopMediaProcessor;

    const uploadedMeta: Array<{ fileName: string; mimeType: string; sha256: string }> = [];
    const putHeaders: Array<Record<string, string>> = [];
    let cloudFingerprints: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/asset-sync/preview-dedup')) {
        const body = JSON.parse(String(init?.body)) as { fingerprints: string[] };
        const existingFingerprints = body.fingerprints.filter((fp) => cloudFingerprints.includes(fp));
        return new Response(JSON.stringify({ data: { existingFingerprints } }), { status: 200 });
      }
      if (url.endsWith('/asset-sync/precheck')) {
        const body = JSON.parse(String(init?.body)) as {
          items: Array<{ clientItemId: string; fileName: string; mimeType: string; sha256: string }>;
        };
        for (const it of body.items) uploadedMeta.push({ fileName: it.fileName, mimeType: it.mimeType, sha256: it.sha256 });
        return new Response(
          JSON.stringify({
            data: {
              batchId: 'dsb_921',
              decisions: body.items.map((it) => ({
                clientItemId: it.clientItemId,
                action: 'UPLOAD',
                ticket: {
                  fileId: 'file_921',
                  presignIdempotencyKey: 'pk_921',
                  uploadUrl: 'https://cos.local/upload/921',
                  headers: {},
                },
              })),
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://cos.local/upload/')) {
        putHeaders.push((init?.headers as Record<string, string>) ?? {});
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/asset-sync/confirm')) {
        cloudFingerprints = uploadedMeta.map((m) => m.sha256);
        return new Response(JSON.stringify({ data: { analysis: 'QUEUED' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: () => undefined,
      getPlanCode: () => 'GROWTH',
      getAssetQuota: () => ({ usedBytes: 0, quotaBytes: 100_000_000 }),
      preprocessStore,
      binaryManager: fakeBin,
      mediaProcessor: fakeProc,
      stableRetryIntervalMs: 10,
    });

    // 首次同步：触发压缩、后缀/MIME 改写 .mp4、流式 PUT 带 Content-Length、清理临时产物
    await engine.runFolderSync({
      folderId: 'df_test_01',
      triggerSource: 'MANUAL',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });
    expect(compressVideo).toHaveBeenCalledTimes(1);
    expect(uploadedMeta[0]?.fileName).toBe('shoot.mp4');
    expect(uploadedMeta[0]?.mimeType).toBe('video/mp4');
    expect(putHeaders[0]?.['Content-Length']).toBe('1024');
    expect(await fsp.stat(tempOut).catch(() => null)).toBeNull();
    expect(preprocessStore.getTotalSavedBytes()).toBe(3072);

    // 二次同步：经 preview-dedup 零写入核验直接 0 秒跳过，不再触发 compressVideo
    await engine.runFolderSync({
      folderId: 'df_test_01',
      triggerSource: 'MANUAL',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });
    expect(compressVideo).toHaveBeenCalledTimes(1);
    expect(engine.getSnapshot().dedupSkipped).toBe(1);
  });

  it('921：超长视频非阻塞挂起待确认队列，同批正常文件正常结批并返回 pendingDecisionCount（AC-04）', async () => {
    const { folderDir, store } = await setupFolder();
    const longPath = path.join(folderDir, 'long.mov');
    const oldTime = new Date(Date.now() - 60_000);
    await fsp.writeFile(longPath, Buffer.alloc(2048));
    await fsp.utimes(longPath, oldTime, oldTime);

    const dataDir = path.join(path.dirname(folderDir), 'userdata');
    const preprocessStore = new DesktopPreprocessStore(dataDir);
    await preprocessStore.load();

    const fakeBin = {
      isReady: () => true,
      ensureReady: vi.fn(async () => ({ ffmpegPath: 'ff', ffprobePath: 'fp' })),
      abortDownload: vi.fn(),
    } as unknown as PreprocessBinaryManager;
    const fakeProc = {
      probeMedia: vi.fn(async () => ({ durationSec: 500, width: 1920, height: 1080, codecName: 'h264', hasAlpha: false })),
      abortAll: vi.fn(),
    } as unknown as DesktopMediaProcessor;

    const completePayloads: Array<{ status: string }> = [];
    const remoteResults: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/complete')) {
        completePayloads.push(JSON.parse(String(init?.body)));
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: () => undefined,
      onRemoteResult: (p) => remoteResults.push(p),
      getPlanCode: () => 'GROWTH',
      preprocessStore,
      binaryManager: fakeBin,
      mediaProcessor: fakeProc,
      stableRetryIntervalMs: 10,
    });

    await engine.runFolderSync({
      folderId: 'df_test_01',
      batchId: 'dsb_over',
      executionId: 'exec_over',
      triggerSource: 'AGENT_CHAT',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });

    expect(preprocessStore.getPendingVideos()).toHaveLength(1);
    expect(preprocessStore.getPendingVideos()[0]?.maxMinutes).toBe(5);
    expect(completePayloads[0]?.status).toBe('COMPLETED');
    const parsedOut = JSON.parse(String(remoteResults[0]?.['output'])) as {
      data: { pendingDecisionCount: number; summaryZh: string };
    };
    expect(parsedOut.data.pendingDecisionCount).toBe(1);
    expect(parsedOut.data.summaryZh).toContain('需桌面端确认');
  });

  it('921：cancelCurrent 清空 pendingRuns 串行排队队列，取消后后续目录不幽灵续跑（C-03）', async () => {
    const { folderDir, store } = await setupFolder();
    const folderDir2 = path.join(path.dirname(folderDir), 'photos2');
    await fsp.mkdir(folderDir2, { recursive: true });
    await store.upsert({
      folderId: 'df_test_02',
      realPath: await fsp.realpath(folderDir2),
      displayName: '门店实拍2',
      locationHint: '电脑桌面 → 门店实拍2',
      isDefaultDropBox: false,
    });

    const oldTime = new Date(Date.now() - 60_000);
    const f1 = path.join(folderDir, 'a.jpg');
    const f2 = path.join(folderDir2, 'b.jpg');
    await fsp.writeFile(f1, Buffer.from('file-1'));
    await fsp.writeFile(f2, Buffer.from('file-2'));
    await fsp.utimes(f1, oldTime, oldTime);
    await fsp.utimes(f2, oldTime, oldTime);

    const syncedFolders: string[] = [];
    let releaseFirstPrecheck: (() => void) | null = null;
    const firstStarted = new Promise<void>((resolve) => {
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/asset-sync/precheck')) {
          const body = JSON.parse(String(init?.body)) as { folderId: string };
          syncedFolders.push(body.folderId);
          if (body.folderId === 'df_test_01') {
            resolve();
            await new Promise<void>((r) => {
              releaseFirstPrecheck = r;
              init?.signal?.addEventListener('abort', () => r(), { once: true });
            });
          }
          return new Response('', { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });
    });

    const finished = new Promise<void>((resolve) => {
      const engine = new DesktopSyncEngine({
        apiBaseUrl: 'http://api.local',
        getAuthHeader: () => 'Device d1:s1',
        whitelistStore: store,
        onQueueChanged: () => undefined,
        onSyncFinished: () => resolve(),
        stableRetryIntervalMs: 10,
      });

      engine.enqueueFolderSync({
        folderId: 'df_test_01',
        triggerSource: 'MANUAL',
        understandMode: 'LATEST_20',
        onlyRecent30d: false,
      });
      void firstStarted.then(() => {
        // 第一个目录运行中时排队第二个目录，随后立即取消
        engine.enqueueFolderSync({
          folderId: 'df_test_02',
          triggerSource: 'MANUAL',
          understandMode: 'LATEST_20',
          onlyRecent30d: false,
        });
        engine.cancelCurrent();
        releaseFirstPrecheck?.();
      });
    });

    await finished;
    await new Promise((r) => setTimeout(r, 30));
    expect(syncedFolders).toEqual(['df_test_01']);
  });

  it('921：有界并发 SHA-256 + 分块流水化边压边传边删 + 组件就绪时不闪烁 DOWNLOADING_BIN（C-05 / C-06）', async () => {
    const { folderDir, store } = await setupFolder();
    const oldTime = new Date(Date.now() - 60_000);
    for (let i = 1; i <= 6; i++) {
      const p = path.join(folderDir, `v${i}.mov`);
      await fsp.writeFile(p, Buffer.alloc(2048, i));
      await fsp.utimes(p, oldTime, oldTime);
    }

    // 验证 SHA-256 并发上限 ≤ 4
    let activeHash = 0;
    let maxHashConcurrency = 0;
    const origSha = store.getOrComputeSha256.bind(store);
    vi.spyOn(store, 'getOrComputeSha256').mockImplementation(async (fp, size, mtime) => {
      activeHash += 1;
      maxHashConcurrency = Math.max(maxHashConcurrency, activeHash);
      await new Promise((r) => setTimeout(r, 10));
      try {
        return await origSha(fp, size, mtime);
      } finally {
        activeHash -= 1;
      }
    });

    const dataDir = path.join(path.dirname(folderDir), 'userdata');
    const preprocessStore = new DesktopPreprocessStore(dataDir);
    await preprocessStore.load();

    const timeline: string[] = [];
    const stagesSeen: string[] = [];
    let outSeq = 0;
    const fakeBin = {
      isReady: () => true,
      ensureReady: vi.fn(async () => ({ ffmpegPath: 'ff', ffprobePath: 'fp' })),
      abortDownload: vi.fn(),
    } as unknown as PreprocessBinaryManager;
    const fakeProc = {
      probeMedia: vi.fn(async () => ({ durationSec: 30, width: 1920, height: 1080, codecName: 'hevc', hasAlpha: false })),
      compressVideo: vi.fn(async (_bin, opts: { sourceFileName: string }) => {
        timeline.push(`compress:${opts.sourceFileName}`);
        const tempOut = path.join(dataDir, 'preprocess-tmp', `out-${++outSeq}.mp4`);
        await fsp.mkdir(path.dirname(tempOut), { recursive: true });
        await fsp.writeFile(tempOut, Buffer.alloc(512, outSeq));
        return {
          usedOriginal: false,
          outputPath: tempOut,
          outputFileName: opts.sourceFileName.replace('.mov', '.mp4'),
          outputMimeType: 'video/mp4',
          outputSizeBytes: 512,
          outputDurationSec: 30,
        };
      }),
      abortAll: vi.fn(),
    } as unknown as DesktopMediaProcessor;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/asset-sync/precheck')) {
        const body = JSON.parse(String(init?.body)) as { items: Array<{ clientItemId: string; fileName: string }> };
        timeline.push(`precheck:${body.items.length}`);
        return new Response(
          JSON.stringify({
            data: {
              batchId: 'dsb_pipe',
              decisions: body.items.map((it) => ({
                clientItemId: it.clientItemId,
                action: 'UPLOAD',
                ticket: {
                  fileId: `f_${it.clientItemId}`,
                  presignIdempotencyKey: `pk_${it.clientItemId}`,
                  uploadUrl: `https://cos.local/upload/${it.clientItemId}`,
                  headers: {},
                },
              })),
            },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith('https://cos.local/upload/')) {
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/asset-sync/confirm')) {
        return new Response(JSON.stringify({ data: { analysis: 'QUEUED' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const engine = new DesktopSyncEngine({
      apiBaseUrl: 'http://api.local',
      getAuthHeader: () => 'Device d1:s1',
      whitelistStore: store,
      onQueueChanged: (snap) => {
        if (snap.stage) stagesSeen.push(snap.stage);
      },
      getPlanCode: () => 'GROWTH',
      getAssetQuota: () => ({ usedBytes: 0, quotaBytes: 100_000_000 }),
      preprocessStore,
      binaryManager: fakeBin,
      mediaProcessor: fakeProc,
      stableRetryIntervalMs: 10,
    });

    await engine.runFolderSync({
      folderId: 'df_test_01',
      triggerSource: 'MANUAL',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });

    expect(maxHashConcurrency).toBeLessThanOrEqual(4);
    expect(engine.getSnapshot().uploaded).toBe(6);
    // 组件已就绪时不应闪烁 DOWNLOADING_BIN（C-06）
    expect(stagesSeen).not.toContain('DOWNLOADING_BIN');
    // 流水化验证：前 4 个文件压缩完即先触发 precheck:4，早于第 5 个文件压缩（C-05）
    const firstPrecheckIdx = timeline.indexOf('precheck:4');
    expect(firstPrecheckIdx).toBe(4);
    expect(timeline.slice(firstPrecheckIdx + 1).filter((e) => e.startsWith('compress:'))).toHaveLength(2);
    expect(timeline.at(-1)).toBe('precheck:2');
    // 临时目录全部清理
    expect(await fsp.readdir(path.join(dataDir, 'preprocess-tmp'))).toEqual([]);
  });
});
