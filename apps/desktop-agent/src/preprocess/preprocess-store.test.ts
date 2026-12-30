import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopPreprocessStore } from './preprocess-store.js';

describe('921 本机预处理持久化存储（preprocess-store）', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) await fsp.rm(d, { recursive: true, force: true });
    }
  });

  async function makeDir() {
    const d = await fsp.mkdtemp(path.join(os.tmpdir(), 'ls-pre-store-'));
    dirs.push(d);
    return d;
  }

  it('偏好读写、防重复转码映射、节省空间累加与失效持久化正确', async () => {
    const dir = await makeDir();
    const store = new DesktopPreprocessStore(dir);
    await store.load();
    expect(store.getPreferences()).toEqual({ compressVideo: true, compressImage: false });

    await store.updatePreferences({ compressImage: true });
    await store.recordSuccessMapping('src_sha:v1:t0', {
      processedSha256: 'proc_sha',
      processedSizeBytes: 30_000_000,
      originalSizeBytes: 180_000_000,
      outputFileName: 'demo.mp4',
      outputMimeType: 'video/mp4',
      trimSeconds: null,
      updatedAtMs: Date.now(),
    });
    expect(store.getTotalSavedBytes()).toBe(150_000_000);

    // 重新加载验证原子落盘
    const reloaded = new DesktopPreprocessStore(dir);
    await reloaded.load();
    expect(reloaded.getPreferences()).toEqual({ compressVideo: true, compressImage: true });
    expect(reloaded.getTotalSavedBytes()).toBe(150_000_000);
    expect(reloaded.lookupCache('src_sha:v1:t0')?.processedSha256).toBe('proc_sha');

    // 失效缓存
    await reloaded.invalidateCache('src_sha:v1:t0');
    expect(reloaded.lookupCache('src_sha:v1:t0')).toBeUndefined();
  });

  it('待确认队列脱敏输出不含 filePath，且支持去重、按目录解绑清理与吊销清空（F-08）', async () => {
    const dir = await makeDir();
    const folderA = path.join(dir, 'folderA');
    await fsp.mkdir(folderA, { recursive: true });
    const vidPath = path.join(folderA, 'long.mov');
    await fsp.writeFile(vidPath, 'fake-video');

    const store = new DesktopPreprocessStore(dir);
    await store.load();

    const added1 = await store.addPendingVideo({
      folderId: 'fld_a',
      filePath: vidPath,
      fileName: 'long.mov',
      sizeBytes: 250_000_000,
      durationSec: 500,
      maxDurationSec: 300,
      maxMinutes: 5,
    });
    // 同一路径重复加入按 folderId + filePath 去重保留同 id
    const added2 = await store.addPendingVideo({
      folderId: 'fld_a',
      filePath: vidPath,
      fileName: 'long.mov',
      sizeBytes: 250_000_000,
      durationSec: 500,
      maxDurationSec: 300,
      maxMinutes: 5,
    });
    expect(added2.id).toBe(added1.id);
    expect(store.getPendingVideos()).toHaveLength(1);

    // 传给 Renderer 的快照不含 filePath
    const snap = store.getRendererPendingSnapshot();
    expect(snap.videos).toHaveLength(1);
    expect('filePath' in (snap.videos[0] as Record<string, unknown>)).toBe(false);

    // 目录解绑清理
    await store.removePendingByFolder('fld_a');
    expect(store.getPendingVideos()).toHaveLength(0);

    // 加入图片并测试 clearAll（设备吊销）
    await store.addPendingImage({
      folderId: 'fld_b',
      filePath: vidPath,
      fileName: 'big.heic',
      sizeBytes: 25_000_000,
      mimeType: 'image/heic',
      isHeic: true,
    });
    await store.clearAll();
    expect(store.getPendingImages()).toHaveLength(0);
  });
});
