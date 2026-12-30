import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopStateSnapshot, FolderStageOnePreview } from './types.js';

contextBridge.exposeInMainWorld('lingshuDesktop', {
  getState: (): Promise<DesktopStateSnapshot> => ipcRenderer.invoke('desktop:get-state'),
  pairClaim: (input: { code: string; deviceName?: string }) => ipcRenderer.invoke('desktop:pair-claim', input),
  pairPoll: (claimTicket: string) => ipcRenderer.invoke('desktop:pair-poll', claimTicket),
  setPaused: (paused: boolean) => ipcRenderer.invoke('desktop:set-paused', paused),
  createSlot: (input: { platform: string; accountLabel: string; purpose?: string; storeId?: string | null }) =>
    ipcRenderer.invoke('desktop:create-slot', input),
  deleteSlot: (slotId: string) => ipcRenderer.invoke('desktop:delete-slot', slotId),
  openSlot: (slotId: string) => ipcRenderer.invoke('desktop:open-slot', slotId),
  resolveTakeover: (input: { executionId: string; decision: 'RESUMED' | 'ABORTED' }) =>
    ipcRenderer.invoke('desktop:takeover-decision', input),
  onStateChanged: (listener: (state: DesktopStateSnapshot) => void) => {
    const wrapped = (_ev: unknown, state: DesktopStateSnapshot) => listener(state);
    ipcRenderer.on('desktop:state', wrapped);
    return () => ipcRenderer.removeListener('desktop:state', wrapped);
  },

  // 922 Electron 35 拖拽路径桥接（严禁使用已移除的 File.path）
  getDroppedFilePaths: (files: readonly File[]): string[] =>
    files.map((f) => webUtils.getPathForFile(f)).filter((p): p is string => p.length > 0),
  dropFiles: (filePaths: readonly string[]) => ipcRenderer.invoke('desktop:drop-files', { filePaths }),
  createDefaultDropBox: (input?: { storeId?: string | null; scope?: 'BRAND_SHARED' | 'STORE_ONLY' }) =>
    ipcRenderer.invoke('desktop:create-default-dropbox', input ?? {}),
  pickAndPreviewFolder: (): Promise<{ cancelled: boolean; preview?: FolderStageOnePreview; error?: string }> =>
    ipcRenderer.invoke('desktop:pick-preview-folder'),
  bindFolderAndSync: (input: {
    realPath: string;
    displayName: string;
    locationHint: string;
    scope: 'BRAND_SHARED' | 'STORE_ONLY';
    storeId: string | null;
    autoWatchEnabled: boolean;
    onlyRecent30d: boolean;
    understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
    preprocessPrefs?: { compressVideo?: boolean; compressImage?: boolean };
  }) => ipcRenderer.invoke('desktop:bind-folder', input),
  updateFolder: (input: { folderId: string; autoWatchEnabled?: boolean; isDefaultDropBox?: boolean }) =>
    ipcRenderer.invoke('desktop:update-folder', input),
  removeFolder: (folderId: string) => ipcRenderer.invoke('desktop:remove-folder', folderId),
  syncFolderNow: (folderId: string) => ipcRenderer.invoke('desktop:sync-folder-now', folderId),
  cancelSync: () => ipcRenderer.invoke('desktop:cancel-sync'),
  openFolderInExplorer: (folderId: string) => ipcRenderer.invoke('desktop:open-folder', folderId),
  rebuildMissingFolder: (folderId: string) => ipcRenderer.invoke('desktop:rebuild-folder', folderId),

  // 921 本机大文件预处理 IPC 桥接
  setPreprocessPrefs: (patch: { compressVideo?: boolean; compressImage?: boolean }) =>
    ipcRenderer.invoke('desktop:set-preprocess-prefs', patch),
  resolvePendingVideos: (decisions: ReadonlyArray<{ id: string; decision: 'TRIM_HEAD' | 'SKIP' }>) =>
    ipcRenderer.invoke('desktop:resolve-pending-videos', { decisions }),
  resolvePendingImages: (decision: 'ENABLE_AND_SYNC' | 'KEEP_ORIGINAL_SKIP') =>
    ipcRenderer.invoke('desktop:resolve-pending-images', { decision }),
  retryPreprocessBin: () => ipcRenderer.invoke('desktop:retry-preprocess-bin'),
});
