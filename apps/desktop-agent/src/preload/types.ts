export interface DesktopAssetFolderSnapshot {
  readonly folderId: string;
  readonly deviceId: string;
  readonly scope: 'BRAND_SHARED' | 'STORE_ONLY';
  readonly storeId: string | null;
  readonly storeName: string | null;
  readonly displayName: string;
  readonly locationHint: string;
  readonly isDefaultDropBox: boolean;
  readonly autoWatchEnabled: boolean;
  readonly autoWatchEffective: boolean;
  readonly status: 'ACTIVE' | 'DIRECTORY_MISSING' | 'REMOVED';
  readonly lastSyncAt: string | null;
  readonly lastSyncStatus: string | null;
  readonly lastSyncSummary: {
    readonly uploaded: number;
    readonly dedupSkipped: number;
    readonly filterSkipped: number;
    readonly quotaBlocked: number;
    readonly failed: number;
  } | null;
}

export interface DesktopSyncQueueSnapshot {
  readonly activeBatchId: string | null;
  readonly activeFolderId: string | null;
  readonly running: boolean;
  readonly total: number;
  readonly uploaded: number;
  readonly dedupSkipped: number;
  readonly quotaBlocked: number;
  readonly failed: number;
  readonly currentFileName: string | null;
}

export interface FolderStageOnePreview {
  readonly realPath: string;
  readonly displayName: string;
  readonly locationHint: string;
  readonly totalCount: number;
  readonly recent30dCount: number;
  readonly totalBytes: number;
  readonly recent30dBytes: number;
  readonly truncated: boolean;
}

export interface DesktopStateSnapshot {
  readonly paired: boolean;
  readonly defaultDeviceName?: string;
  readonly deviceId: string | null;
  readonly deviceStoreId?: string | null;
  readonly tenantName: string | null;
  readonly storeName: string | null;
  readonly connected: boolean;
  readonly paused: boolean;
  readonly planCode?: string;
  readonly syncEntitlements?: {
    readonly maxFoldersPerDevice: number;
    readonly allowAutoWatch: boolean;
    readonly broadcastMode: 'NONE' | 'BASIC' | 'OPPORTUNITY';
  };
  readonly assetQuota?: {
    readonly usedBytes: number;
    readonly quotaBytes: number;
  };
  readonly folders?: ReadonlyArray<DesktopAssetFolderSnapshot>;
  readonly syncQueue?: DesktopSyncQueueSnapshot;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly slots: ReadonlyArray<{
    readonly slotId: string;
    readonly storeId: string | null;
    readonly platform: string;
    readonly accountLabel: string;
    readonly purpose: string;
    readonly health: string;
    readonly metadataVersion: number;
  }>;
  readonly activeExecutions: ReadonlyArray<{
    readonly executionId: string;
    readonly slotId: string;
    readonly actionCode: string;
    readonly taskTitle: string;
    readonly status: 'RUNNING' | 'NEED_HUMAN';
    readonly stepLabel: string;
    readonly humanHint?: string;
  }>;
}
