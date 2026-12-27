import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
});
