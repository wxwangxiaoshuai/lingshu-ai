import fsp from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, ipcMain, shell } from 'electron';
import type { OverlengthVideoDecision, PreprocessPreferences } from '@lingshu/shared';
import type { PreprocessBinaryManager } from '../preprocess/binary-manager.js';
import { computeSafeTrimSeconds } from '../preprocess/preprocess-policy.js';
import type { DesktopPreprocessStore } from '../preprocess/preprocess-store.js';
import { buildSafeLocationHint, validateAuthorizableFolder } from '../sync/path-guard.js';
import { scanFolderStageOne } from '../sync/scanner.js';
import type { DesktopSyncEngine } from '../sync/sync-engine.js';
import type { LocalFolderWhitelistStore } from '../sync/whitelist-store.js';

export interface AssetSyncIpcDeps {
  readonly apiBaseUrl: string;
  readonly getAuthHeader: () => string | null;
  readonly getDeviceStoreId?: () => string | null;
  readonly whitelistStore: LocalFolderWhitelistStore;
  readonly syncEngine: DesktopSyncEngine;
  readonly preprocessStore: DesktopPreprocessStore;
  readonly binaryManager: PreprocessBinaryManager;
  readonly broadcastState: () => void;
  readonly refreshBootstrap: () => Promise<void>;
}

/** 注册 922 本机授权目录与拖拽同步 IPC 处理器 */
export function registerAssetSyncIpcHandlers(deps: AssetSyncIpcDeps): void {
  ipcMain.handle(
    'desktop:create-default-dropbox',
    async (_ev, input: { storeId?: string | null; scope?: 'BRAND_SHARED' | 'STORE_ONLY' }) => {
      const authHeader = deps.getAuthHeader();
      if (!authHeader) throw new Error('尚未绑定企业账号');
      const existingDefault = deps.whitelistStore.list().find((entry) => entry.isDefaultDropBox);
      if (existingDefault) {
        return { ok: true, folderId: existingDefault.folderId };
      }
      const created = await deps.whitelistStore.ensureDesktopDropBoxDir(app.getPath('desktop'));
      const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: created.displayName,
          locationHint: created.locationHint,
          scope: input.scope ?? (input.storeId ? 'STORE_ONLY' : 'BRAND_SHARED'),
          storeId: input.storeId ?? null,
          isDefaultDropBox: true,
        }),
      });
      const json = (await res.json()) as { data?: { folder: { folderId: string } }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? '创建畅营家素材箱失败');
      await deps.whitelistStore.upsert({
        folderId: json.data.folder.folderId,
        realPath: created.realPath,
        displayName: created.displayName,
        locationHint: created.locationHint,
        isDefaultDropBox: true,
      });
      await deps.refreshBootstrap();
      return { ok: true, folderId: json.data.folder.folderId };
    },
  );

  // 主进程维护经原生系统弹窗选中的已授权预览目录集合，防止渲染进程伪造任意路径绑定（D-09 / P1-3）
  const approvedPreviewPaths = new Set<string>();

  ipcMain.handle('desktop:pick-preview-folder', async () => {
    const picked = await dialog.showOpenDialog({
      title: '选择门店实拍素材文件夹',
      properties: ['openDirectory'],
    });
    if (picked.canceled || !picked.filePaths[0]) {
      return { cancelled: true };
    }
    const existingRoots = deps.whitelistStore.list().map((e) => e.realPath);
    const guard = await validateAuthorizableFolder(picked.filePaths[0], existingRoots);
    if (!guard.ok) {
      return { cancelled: false, error: guard.reasonZh };
    }
    approvedPreviewPaths.add(guard.realPath);
    const scan = await scanFolderStageOne(guard.realPath);
    const displayName = path.basename(guard.realPath) || '素材文件夹';
    const locationHint = buildSafeLocationHint(guard.realPath, app.getPath('desktop'));
    return {
      cancelled: false,
      preview: {
        realPath: guard.realPath,
        displayName,
        locationHint,
        totalCount: scan.allCandidates.length,
        recent30dCount: scan.recent30dCount,
        totalBytes: scan.totalBytes,
        recent30dBytes: scan.recent30dBytes,
        truncated: scan.truncated,
        oversizeOrHeicImageCount: scan.oversizeOrHeicImageCount,
      },
    };
  });

  ipcMain.handle(
    'desktop:bind-folder',
    async (
      _ev,
      input: {
        realPath: string;
        displayName: string;
        locationHint: string;
        scope: 'BRAND_SHARED' | 'STORE_ONLY';
        storeId: string | null;
        autoWatchEnabled: boolean;
        onlyRecent30d: boolean;
        understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
        preprocessPrefs?: Partial<PreprocessPreferences>;
      },
    ) => {
      const authHeader = deps.getAuthHeader();
      if (!authHeader) throw new Error('尚未绑定企业账号');
      const guard = await validateAuthorizableFolder(
        input.realPath,
        deps.whitelistStore.list().map((e) => e.realPath),
      );
      if (!guard.ok) throw new Error(guard.reasonZh);
      if (!approvedPreviewPaths.has(guard.realPath)) {
        throw new Error('请通过系统文件夹选择器重新选择要授权的目录');
      }
      approvedPreviewPaths.delete(guard.realPath);

      const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: input.displayName,
          locationHint: input.locationHint,
          scope: input.scope,
          storeId: input.scope === 'BRAND_SHARED' ? null : input.storeId,
          isDefaultDropBox: deps.whitelistStore.list().length === 0,
          autoWatchEnabled: input.autoWatchEnabled,
        }),
      });
      const json = (await res.json()) as { data?: { folder: { folderId: string } }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? '添加授权目录失败');

      const folderId = json.data.folder.folderId;
      await deps.whitelistStore.upsert({
        folderId,
        realPath: guard.realPath,
        displayName: input.displayName,
        locationHint: input.locationHint,
        isDefaultDropBox: deps.whitelistStore.list().length === 0,
      });
      if (input.preprocessPrefs) {
        await deps.preprocessStore.updatePreferences(input.preprocessPrefs);
      }
      await deps.refreshBootstrap();
      deps.syncEngine.enqueueFolderSync({
        folderId,
        triggerSource: 'MANUAL',
        understandMode: input.understandMode,
        onlyRecent30d: input.onlyRecent30d,
      });
      return { ok: true, folderId };
    },
  );

  ipcMain.handle(
    'desktop:update-folder',
    async (_ev, input: { folderId: string; autoWatchEnabled?: boolean; isDefaultDropBox?: boolean }) => {
      const authHeader = deps.getAuthHeader();
      if (!authHeader) throw new Error('尚未绑定企业账号');
      if (!/^[a-zA-Z0-9_-]{4,80}$/.test(input.folderId)) throw new Error('非法目录标识');
      const res = await fetch(
        `${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${encodeURIComponent(input.folderId)}`,
        {
        method: 'PATCH',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(input.autoWatchEnabled !== undefined ? { autoWatchEnabled: input.autoWatchEnabled } : {}),
          ...(input.isDefaultDropBox !== undefined ? { isDefaultDropBox: input.isDefaultDropBox } : {}),
        }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) throw new Error(json.error?.message ?? '更新目录配置失败');
      await deps.refreshBootstrap();
      return { ok: true };
    },
  );

  ipcMain.handle('desktop:remove-folder', async (_ev, folderId: string) => {
    const authHeader = deps.getAuthHeader();
    if (!authHeader) throw new Error('尚未绑定企业账号');
    if (!/^[a-zA-Z0-9_-]{4,80}$/.test(folderId)) throw new Error('非法目录标识');
    const res = await fetch(
      `${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${encodeURIComponent(folderId)}`,
      {
      method: 'DELETE',
      headers: { Authorization: authHeader },
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(json.error?.message ?? '解除目录授权失败');
    }
    await deps.whitelistStore.remove(folderId);
    await deps.preprocessStore.removePendingByFolder(folderId);
    await deps.refreshBootstrap();
    return { ok: true };
  });

  ipcMain.handle('desktop:sync-folder-now', async (_ev, folderId: string) => {
    deps.syncEngine.enqueueFolderSync({
      folderId,
      triggerSource: 'MANUAL',
      understandMode: 'LATEST_20',
      onlyRecent30d: false,
    });
    return { ok: true };
  });

  ipcMain.handle('desktop:cancel-sync', () => {
    deps.syncEngine.cancelCurrent();
    return { ok: true };
  });

  ipcMain.handle('desktop:open-folder', async (_ev, folderId: string) => {
    const entry = deps.whitelistStore.get(folderId);
    if (!entry) return { ok: false };
    shell.showItemInFolder(entry.realPath);
    return { ok: true };
  });

  ipcMain.handle('desktop:rebuild-folder', async (_ev, folderId: string) => {
    const entry = deps.whitelistStore.get(folderId);
    const authHeader = deps.getAuthHeader();
    if (!entry || !authHeader) return { ok: false };
    await fsp.mkdir(entry.realPath, { recursive: true });
    await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'ACTIVE' }),
    });
    await deps.refreshBootstrap();
    return { ok: true };
  });

  ipcMain.handle('desktop:drop-files', async (_ev, input: { filePaths: readonly string[] }) => {
    const authHeader = deps.getAuthHeader();
    if (!authHeader) throw new Error('尚未绑定企业账号');
    let target = deps.whitelistStore.getDefaultDropBox();
    if (!target) {
      const created = await deps.whitelistStore.ensureDesktopDropBoxDir(app.getPath('desktop'));
      const deviceStoreId = deps.getDeviceStoreId?.() ?? null;
      const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders`, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: created.displayName,
          locationHint: created.locationHint,
          scope: deviceStoreId ? 'STORE_ONLY' : 'BRAND_SHARED',
          ...(deviceStoreId ? { storeId: deviceStoreId } : {}),
          isDefaultDropBox: true,
        }),
      });
      const json = (await res.json()) as { data?: { folder: { folderId: string } }; error?: { message: string } };
      if (!res.ok || !json.data) throw new Error(json.error?.message ?? '自动创建素材箱失败');
      target = {
        folderId: json.data.folder.folderId,
        realPath: created.realPath,
        displayName: created.displayName,
        locationHint: created.locationHint,
        isDefaultDropBox: true,
      };
      await deps.whitelistStore.upsert(target);
      await deps.refreshBootstrap();
    }
    const { copied, skipped } = await deps.whitelistStore.copyDroppedFilesToFolder(target.realPath, input.filePaths);
    if (copied.length > 0) {
      deps.syncEngine.enqueueFolderSync({
        folderId: target.folderId,
        triggerSource: 'DRAG_DROP',
        understandMode: 'LATEST_20',
        onlyRecent30d: false,
      });
    }
    return { ok: true, copiedCount: copied.length, skippedCount: skipped };
  });

  // 921 本机大文件预处理 IPC 通道
  ipcMain.handle('desktop:set-preprocess-prefs', async (_ev, patch: Partial<PreprocessPreferences>) => {
    const prefs = await deps.preprocessStore.updatePreferences(patch);
    deps.broadcastState();
    return { ok: true, prefs };
  });

  ipcMain.handle(
    'desktop:resolve-pending-videos',
    async (_ev, input: { decisions: ReadonlyArray<{ id: string; decision: OverlengthVideoDecision }> }) => {
      const pendingById = new Map(deps.preprocessStore.getPendingVideos().map((v) => [v.id, v]));
      const groupedByFolder = new Map<string, Array<{ pendingId: string; filePath: string; trimSeconds: number }>>();
      let skippedCount = 0;
      let queuedCount = 0;

      for (const item of input.decisions) {
        const target = pendingById.get(item.id);
        if (!target) continue;
        if (item.decision === 'SKIP') {
          await deps.preprocessStore.removePendingById(item.id);
          skippedCount += 1;
          continue;
        }
        // TRIM_HEAD：按 folderId 分组排入串行队列，不提前移出待确认项，待单条结清后再精准移除（F-03）
        const safeTrimSec = computeSafeTrimSeconds(target.maxDurationSec * 1000);
        const list = groupedByFolder.get(target.folderId) ?? [];
        list.push({ pendingId: target.id, filePath: target.filePath, trimSeconds: safeTrimSec });
        groupedByFolder.set(target.folderId, list);
        queuedCount += 1;
      }

      for (const [folderId, targetedFiles] of groupedByFolder.entries()) {
        deps.syncEngine.enqueueFolderSync({
          folderId,
          triggerSource: 'MANUAL',
          understandMode: 'LATEST_20',
          onlyRecent30d: false,
          targetedFiles,
        });
      }
      deps.broadcastState();
      return { ok: true, queuedCount, skippedCount };
    },
  );

  ipcMain.handle(
    'desktop:resolve-pending-images',
    async (_ev, input: { decision: 'ENABLE_AND_SYNC' | 'KEEP_ORIGINAL_SKIP' }) => {
      const pending = deps.preprocessStore.getPendingImages();
      if (input.decision === 'KEEP_ORIGINAL_SKIP') {
        const skippedCount = pending.length;
        await deps.preprocessStore.clearPendingImages();
        deps.broadcastState();
        return { ok: true, queuedCount: 0, skippedCount };
      }

      await deps.preprocessStore.updatePreferences({ compressImage: true });
      const groupedByFolder = new Map<string, Array<{ pendingId: string; filePath: string }>>();
      for (const img of pending) {
        const list = groupedByFolder.get(img.folderId) ?? [];
        list.push({ pendingId: img.id, filePath: img.filePath });
        groupedByFolder.set(img.folderId, list);
      }
      for (const [folderId, targetedFiles] of groupedByFolder.entries()) {
        deps.syncEngine.enqueueFolderSync({
          folderId,
          triggerSource: 'MANUAL',
          understandMode: 'LATEST_20',
          onlyRecent30d: false,
          targetedFiles,
        });
      }
      deps.broadcastState();
      return { ok: true, queuedCount: pending.length, skippedCount: 0 };
    },
  );

  ipcMain.handle('desktop:retry-preprocess-bin', async () => {
    try {
      await deps.binaryManager.ensureReady();
    } catch {
      // 错误状态已通过 onStatusChanged 广播至前端
    }
    deps.broadcastState();
    return { ok: true, status: deps.binaryManager.getStatus() };
  });
}
