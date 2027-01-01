import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, Notification, safeStorage, Tray } from 'electron';
import { DesktopFolderSyncDispatchArgsSchema, type DesktopPreprocessBinStatus } from '@lingshu/shared';
import { createDefaultDriverRegistry } from '../drivers/registry.js';
import { createLadderScreenshotCompressor } from '../drivers/screenshot-compressor.js';
import { PreprocessBinaryManager, type BinaryManagerStatusEvent } from '../preprocess/binary-manager.js';
import { DesktopMediaProcessor } from '../preprocess/media-processor.js';
import { DesktopPreprocessStore } from '../preprocess/preprocess-store.js';
import type { DesktopAssetFolderSnapshot, DesktopSyncQueueSnapshot } from '../preload/types.js';
import { NativeFolderWatcherManager } from '../sync/folder-watcher.js';
import { DesktopSyncEngine } from '../sync/sync-engine.js';
import { LocalFolderWhitelistStore } from '../sync/whitelist-store.js';
import { registerAssetSyncIpcHandlers } from './asset-sync-ipc.js';
import { createDeviceCredentialStore, type StoredDeviceCredentials } from './credential-store.js';
import { createDesktopSlotManager } from './slot-manager.js';
import { cleanupDesktopTempDirsOnBoot, TerminalReceiptQueue } from './terminal-receipt-queue.js';
import { createDesktopWssClient, type DesktopWssClient } from './wss-client.js';

const API_BASE_URL = process.env.DESKTOP_CLOUD_API_BASE_URL ?? 'http://127.0.0.1:3000';
const WSS_URL = process.env.DESKTOP_CLOUD_WSS_URL ?? 'ws://127.0.0.1:3000/ws/v1/desktop';
const APP_VERSION = '0.2.0';

interface LocalSlotMeta {
  slotId: string;
  storeId: string | null;
  platform: string;
  accountLabel: string;
  purpose: string;
  health: string;
  metadataVersion: number;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let credentials: StoredDeviceCredentials | null = null;
let connected = false;
let paused = false;
let slots: LocalSlotMeta[] = [];
let stores: Array<{ id: string; name: string }> = [];
let deviceStoreId: string | null = null;
let planCode: string | undefined;
let syncEntitlements: { maxFoldersPerDevice: number; allowAutoWatch: boolean; broadcastMode: 'NONE' | 'BASIC' | 'OPPORTUNITY' } | undefined;
let assetQuota: { usedBytes: number; quotaBytes: number } | undefined;
let folders: DesktopAssetFolderSnapshot[] = [];
let syncQueue: DesktopSyncQueueSnapshot | undefined;
let wssClient: DesktopWssClient | null = null;
let folderWatcher: NativeFolderWatcherManager | null = null;
let whitelistStoreRef: LocalFolderWhitelistStore | null = null;
let preprocessStoreRef: DesktopPreprocessStore | null = null;
let preprocessBinStatus: BinaryManagerStatusEvent = { status: 'NOT_INSTALLED' as DesktopPreprocessBinStatus };

function getAuthHeader(): string | null {
  if (!credentials) return null;
  return `Device ${credentials.deviceId}:${credentials.deviceSecret}`;
}

function buildStatePayload(slotManager: ReturnType<typeof createDesktopSlotManager>) {
  return {
    paired: Boolean(credentials),
    defaultDeviceName: os.hostname(),
    deviceId: credentials?.deviceId ?? null,
    deviceStoreId,
    tenantName: credentials?.tenantName ?? null,
    storeName: credentials?.storeName ?? null,
    connected,
    paused,
    planCode,
    syncEntitlements,
    assetQuota,
    folders,
    syncQueue,
    preprocessPrefs: preprocessStoreRef?.getPreferences() ?? { compressVideo: true, compressImage: false },
    preprocessStats: { totalSavedBytes: preprocessStoreRef?.getTotalSavedBytes() ?? 0 },
    preprocessBinStatus,
    pendingDecisions: preprocessStoreRef?.getRendererPendingSnapshot() ?? { videos: [], images: [] },
    stores,
    slots,
    activeExecutions: slotManager.listActiveExecutions(),
  };
}

function broadcastState(slotManager: ReturnType<typeof createDesktopSlotManager>) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('desktop:state', buildStatePayload(slotManager));
}

function refreshWatchers() {
  if (!folderWatcher || !whitelistStoreRef) return;
  if (paused || !credentials) {
    folderWatcher.closeAll();
    return;
  }
  const merged = whitelistStoreRef.list().map((local) => {
    const remote = folders.find((f) => f.folderId === local.folderId);
    return { ...local, autoWatchEffective: Boolean(remote?.autoWatchEffective) };
  });
  folderWatcher.syncWatchedFolders(merged);
}

async function fetchBootstrap(slotManager: ReturnType<typeof createDesktopSlotManager>) {
  const authHeader = getAuthHeader();
  if (!authHeader) return;
  const res = await fetch(`${API_BASE_URL}/api/v1/public/desktop/bootstrap`, {
    headers: { Authorization: authHeader },
  });
  if (!res.ok) return;
  const json = (await res.json()) as {
    data?: {
      stores?: Array<{ id: string; name: string }>;
      slots?: LocalSlotMeta[];
      planCode?: string;
      deviceStoreId?: string | null;
      entitlements?: { desktopAssetSync?: typeof syncEntitlements };
      assetQuota?: typeof assetQuota;
      folders?: DesktopAssetFolderSnapshot[];
    };
  };
  stores = json.data?.stores ?? [];
  slots = json.data?.slots ?? [];
  deviceStoreId = json.data?.deviceStoreId ?? null;
  planCode = json.data?.planCode;
  syncEntitlements = json.data?.entitlements?.desktopAssetSync;
  assetQuota = json.data?.assetQuota;
  folders = json.data?.folders ?? [];
  refreshWatchers();
  if (connected && slots.length > 0) {
    wssClient?.sendSlotReport();
  }
  broadcastState(slotManager);
}

function createTrayWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 780,
    height: 560,
    minWidth: 680,
    minHeight: 500,
    resizable: true,
    show: false,
    title: '畅营家桌面助手',
    webPreferences: {
      preload: path.join(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  void win.loadFile(path.join(currentDir, '../renderer/index.html'));
  win.on('close', (ev) => {
    ev.preventDefault();
    win.hide();
  });
  return win;
}

async function bootstrapElectronApp() {
  const userDataDir = app.getPath('userData');
  await cleanupDesktopTempDirsOnBoot(os.tmpdir(), userDataDir);
  const receiptQueue = new TerminalReceiptQueue(userDataDir);
  const credStore = createDeviceCredentialStore({ userDataDir, safeStorage });
  const whitelistStore = new LocalFolderWhitelistStore(userDataDir);
  await whitelistStore.load();
  whitelistStoreRef = whitelistStore;
  const preprocessStore = new DesktopPreprocessStore(userDataDir);
  await preprocessStore.load();
  await preprocessStore.pruneInvalidPending((fid) => whitelistStore.get(fid)?.realPath);
  preprocessStoreRef = preprocessStore;
  const mediaProcessor = new DesktopMediaProcessor(userDataDir);
  const registry = createDefaultDriverRegistry();
  const compressScreenshot = createLadderScreenshotCompressor((buf) => nativeImage.createFromBuffer(buf));

  let syncEngine: DesktopSyncEngine;
  const slotManager = createDesktopSlotManager({
    profilesRootDir: path.join(userDataDir, 'profiles'),
    apiBaseUrl: API_BASE_URL,
    getAuthHeader,
    registry,
    compressScreenshot,
    onProgress: (payload) => {
      wssClient?.sendHandsProgress(payload);
      if (payload.stage === 'NEED_HUMAN') {
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    onResult: (payload) => {
      const executionId = String(payload['executionId'] ?? '');
      const status = payload['status'] === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
      void receiptQueue
        .enqueue({
          executionId,
          status,
          payload,
          createdAtIso: new Date().toISOString(),
        })
        .finally(() => {
          wssClient?.sendHandsResult(payload);
        });
    },
    onStateChanged: () => broadcastState(slotManager),
    onSlotHealthDetected: (slotId, health) => {
      slots = slots.map((s) => (s.slotId === slotId ? { ...s, health } : s));
      wssClient?.sendSlotReport();
      broadcastState(slotManager);
    },
  });

  const binaryManager = new PreprocessBinaryManager({
    userDataDir,
    onStatusChanged: (state) => {
      preprocessBinStatus = state;
      broadcastState(slotManager);
    },
  });
  void binaryManager.probeInstalledStatus();

  syncEngine = new DesktopSyncEngine({
    apiBaseUrl: API_BASE_URL,
    getAuthHeader,
    whitelistStore,
    getPlanCode: () => planCode,
    getAssetQuota: () => assetQuota,
    getFolderScope: (fid) => {
      const f = folders.find((item) => item.folderId === fid);
      return f ? { scope: f.scope, storeId: f.storeId } : undefined;
    },
    preprocessStore,
    binaryManager,
    mediaProcessor,
    onQueueChanged: (snap) => {
      syncQueue = snap;
      broadcastState(slotManager);
    },
    onPendingDecisionAdded: ({ triggerSource, addedCount }) => {
      broadcastState(slotManager);
      if ((triggerSource === 'AUTO_WATCH' || triggerSource === 'WEB_REMOTE' || triggerSource === 'AGENT_CHAT') && Notification.isSupported()) {
        const notice = new Notification({
          title: '畅营家素材投递有待确认项',
          body: `有 ${addedCount} 份超长视频或超大/HEIC 图片待您确认处理方式，点击打开桌面助手查看。`,
        });
        notice.on('click', () => {
          mainWindow?.show();
          mainWindow?.focus();
        });
        notice.show();
      }
    },
    onRemoteResult: (payload) => {
      const executionId = String(payload['executionId'] ?? '');
      const status = payload['status'] === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
      void receiptQueue
        .enqueue({ executionId, status, payload, createdAtIso: new Date().toISOString() })
        .finally(() => wssClient?.sendHandsResult(payload));
    },
    onSyncFinished: () => {
      void fetchBootstrap(slotManager);
    },
  });

  app.on('before-quit', () => {
    syncEngine.cancelCurrent();
  });

  folderWatcher = new NativeFolderWatcherManager({
    onDebounceTrigger: (folderId) => {
      if (!paused && connected) {
        void syncEngine.runFolderSync({
          folderId,
          triggerSource: 'AUTO_WATCH',
          understandMode: 'LATEST_20',
          onlyRecent30d: false,
        });
      }
    },
    onDirectoryMissing: (folderId) => {
      const authHeader = getAuthHeader();
      if (!authHeader) return;
      void fetch(`${API_BASE_URL}/api/v1/public/desktop/asset-folders/${encodeURIComponent(folderId)}`, {
        method: 'PATCH',
        headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'DIRECTORY_MISSING' }),
      }).then(() => fetchBootstrap(slotManager));
    },
  });

  wssClient = createDesktopWssClient({
    wssUrl: WSS_URL,
    appVersion: APP_VERSION,
    getAuthHeader,
    getPaused: () => paused,
    getSlotHealthSnapshot: () => slots.map((s) => ({ slotId: s.slotId, health: s.health })),
    onDispatch: (payload) => {
      if (paused) {
        return { accepted: false, errorCode: 'DESKTOP_PAUSED', errorMessage: '桌面端已暂停接单' };
      }
      const args = (payload['args'] as Record<string, unknown>) ?? {};
      if (args['actionScope'] === 'DEVICE_LOCAL' && args['actionCode'] === 'folder.sync') {
        const parsed = DesktopFolderSyncDispatchArgsSchema.safeParse({
          actionScope: args['actionScope'],
          actionCode: args['actionCode'],
          batchId: args['batchId'],
          folderId: args['folderId'] ?? null,
          understandMode: args['understandMode'] ?? 'LATEST_20',
          triggerSource: args['triggerSource'] ?? 'WEB_REMOTE',
        });
        if (!parsed.success) {
          return { accepted: false, errorCode: 'INVALID_DEVICE_LOCAL_ARGS', errorMessage: '同步指令参数不合法' };
        }
        return syncEngine.acceptRemoteDispatch({
          executionId: String(payload['executionId'] ?? ''),
          ...parsed.data,
        });
      }
      return slotManager.acceptDispatch({
        executionId: String(payload['executionId'] ?? ''),
        idempotencyKey: String(payload['idempotencyKey'] ?? ''),
        slotId: String(args['slotId'] ?? 'default'),
        actionCode: String(args['actionCode'] ?? payload['toolName'] ?? ''),
        taskTitle: String(args['taskTitle'] ?? '桌面端任务'),
        args,
      });
    },
    onQuery: (executionId) => ({ status: slotManager.getExecutionStatus(executionId) }),
    onRefreshVerifyMedia:(id)=>slotManager.refreshPublicationCode(id),
    onCancel: (executionId) => ({ status: slotManager.cancelExecution(executionId) ? 'CANCELLED' : 'UNREACHABLE' }),
    onSlotSync: (payload) => {
      const slotId = String(payload['slotId'] ?? '');
      slots = slots.map((s) =>
        s.slotId === slotId
          ? {
              ...s,
              storeId: (payload['storeId'] as string | null) ?? null,
              purpose: String(payload['purpose'] ?? s.purpose),
              metadataVersion: Number(payload['metadataVersion'] ?? s.metadataVersion),
            }
          : s,
      );
      broadcastState(slotManager);
    },
    onRevoked: () => {
      credentials = null;
      connected = false;
      slots = [];
      folders = [];
      folderWatcher?.closeAll();
      syncEngine.cancelCurrent();
      slotManager.abortAllAndCloseLoginContexts();
      void whitelistStore.clearAll();
      void preprocessStore.clearAll();
      void credStore.clear();
      broadcastState(slotManager);
    },
    onResultAck: (executionId) => {
      void receiptQueue.acknowledge(executionId);
    },
    onConnectionChanged: (isOnline) => {
      connected = isOnline;
      if (isOnline) {
        void fetchBootstrap(slotManager);
        void receiptQueue.list().then((pending) => {
          for (const receipt of pending) {
            wssClient?.sendHandsResult(receipt.payload);
          }
        });
      }
      broadcastState(slotManager);
    },
  });

  credentials = await credStore.load();
  if (credentials) {
    wssClient.start();
  }

  mainWindow = createTrayWindow();
  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });
  tray = new Tray(nativeImage.createEmpty());
  tray.setTitle('畅营家');
  tray.setToolTip('畅营家桌面执行端');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开桌面执行端', click: () => mainWindow?.show() },
      { label: '退出桌面执行端', click: () => app.exit(0) },
    ]),
  );
  tray.on('click', () => {
    if (mainWindow?.isVisible()) mainWindow.hide();
    else mainWindow?.show();
  });

  ipcMain.handle('desktop:get-state', () => buildStatePayload(slotManager));

  registerAssetSyncIpcHandlers({
    apiBaseUrl: API_BASE_URL,
    getAuthHeader,
    getDeviceStoreId: () => deviceStoreId ?? (stores.length === 1 ? stores[0]!.id : null),
    whitelistStore,
    syncEngine,
    preprocessStore,
    binaryManager,
    broadcastState: () => broadcastState(slotManager),
    refreshBootstrap: () => fetchBootstrap(slotManager),
  });

  ipcMain.handle('desktop:pair-claim', async (_ev, input: { code: string; deviceName?: string }) => {
    const platform = process.platform === 'darwin' ? 'macos' : 'windows';
    const res = await fetch(`${API_BASE_URL}/api/v1/public/desktop/pair/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: input.code,
        deviceName: input.deviceName?.trim() || os.hostname(),
        platform,
        osVersion: `${os.type()} ${os.release()}`,
        appVersion: APP_VERSION,
      }),
    });
    const json = (await res.json()) as { data?: { claimTicket: string; claimFingerprint: string }; error?: { message: string } };
    if (!res.ok || !json.data) throw new Error(json.error?.message ?? '配对码认领失败');
    return json.data;
  });

  ipcMain.handle('desktop:pair-poll', async (_ev, claimTicket: string) => {
    const res = await fetch(`${API_BASE_URL}/api/v1/public/desktop/pair/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ claimTicket }),
    });
    const json = (await res.json()) as {
      data?: { status: string; deviceId?: string; deviceSecret?: string; tenantName?: string; storeName?: string | null };
    };
    if (!res.ok || !json.data) return { status: 'EXPIRED' };
    if (json.data.status === 'CONFIRMED' && json.data.deviceId && json.data.deviceSecret) {
      credentials = {
        deviceId: json.data.deviceId,
        deviceSecret: json.data.deviceSecret,
        tenantName: json.data.tenantName ?? '畅营家商家',
        storeName: json.data.storeName ?? null,
      };
      await credStore.save(credentials);
      wssClient?.start();
      broadcastState(slotManager);
    }
    return { status: json.data.status };
  });

  ipcMain.handle('desktop:set-paused', (_ev, nextPaused: boolean) => {
    paused = Boolean(nextPaused);
    if (paused) {
      syncEngine.cancelCurrent();
    }
    refreshWatchers();
    wssClient?.sendPauseChanged(paused);
    broadcastState(slotManager);
    return { paused };
  });

  ipcMain.handle('desktop:create-slot', async (_ev, input: { platform: string; accountLabel: string; purpose?: string; storeId?: string | null }) => {
    const authHeader = getAuthHeader();
    if (!authHeader) throw new Error('设备尚未配对');
    const res = await fetch(`${API_BASE_URL}/api/v1/public/desktop/slots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: authHeader },
      body: JSON.stringify(input),
    });
    const json = (await res.json()) as { data?: unknown; error?: { message: string } };
    if (!res.ok) throw new Error(json.error?.message ?? '创建槽位失败');
    await fetchBootstrap(slotManager);
    wssClient?.sendSlotReport();
    return json.data;
  });

  ipcMain.handle('desktop:delete-slot', async (_ev, slotId: string) => {
    const authHeader = getAuthHeader();
    if (!authHeader) throw new Error('设备尚未配对');
    const res = await fetch(`${API_BASE_URL}/api/v1/public/desktop/slots/${encodeURIComponent(slotId)}`, {
      method: 'DELETE',
      headers: { Authorization: authHeader },
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { message: string } };
    if (!res.ok) throw new Error(json.error?.message ?? '删除槽位失败');
    await fetchBootstrap(slotManager);
    wssClient?.sendSlotReport();
    return { ok: true };
  });

  ipcMain.handle('desktop:open-slot', async (_ev, slotId: string) => {
    const slot = slots.find((s) => s.slotId === slotId);
    await slotManager.openSlotForLogin(slotId, slot?.platform ?? 'zhihu');
    return { ok: true };
  });

  ipcMain.handle('desktop:takeover-decision', (_ev, input: { executionId: string; decision: 'RESUMED' | 'ABORTED' }) => {
    return { ok: slotManager.resolveHumanTakeover(input.executionId, input.decision) };
  });
}

void app.whenReady().then(async () => {
  await cleanupDesktopTempDirsOnBoot(os.tmpdir(), app.getPath('userData'));
  await bootstrapElectronApp();
});
