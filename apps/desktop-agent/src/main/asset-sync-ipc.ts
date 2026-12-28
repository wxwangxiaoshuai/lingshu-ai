import fsp from 'node:fs/promises';
import path from 'node:path';
import { app, dialog, ipcMain, shell } from 'electron';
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
      },
    ) => {
      const authHeader = deps.getAuthHeader();
      if (!authHeader) throw new Error('尚未绑定企业账号');
      const guard = await validateAuthorizableFolder(
        input.realPath,
        deps.whitelistStore.list().map((e) => e.realPath),
      );
      if (!guard.ok) throw new Error(guard.reasonZh);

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
      await deps.refreshBootstrap();
      void deps.syncEngine.runFolderSync({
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
      const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${input.folderId}`, {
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
    const res = await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${folderId}`, {
      method: 'DELETE',
      headers: { Authorization: authHeader },
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(json.error?.message ?? '解除目录授权失败');
    }
    await deps.whitelistStore.remove(folderId);
    await deps.refreshBootstrap();
    return { ok: true };
  });

  ipcMain.handle('desktop:sync-folder-now', async (_ev, folderId: string) => {
    void deps.syncEngine.runFolderSync({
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
    await fetch(`${deps.apiBaseUrl}/api/v1/public/desktop/asset-folders/${folderId}`, {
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
      void deps.syncEngine.runFolderSync({
        folderId: target.folderId,
        triggerSource: 'DRAG_DROP',
        understandMode: 'LATEST_20',
        onlyRecent30d: false,
      });
    }
    return { ok: true, copiedCount: copied.length, skippedCount: skipped };
  });
}
