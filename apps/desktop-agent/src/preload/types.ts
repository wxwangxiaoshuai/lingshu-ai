export interface DesktopStateSnapshot {
  readonly paired: boolean;
  readonly defaultDeviceName?: string;
  readonly deviceId: string | null;
  readonly tenantName: string | null;
  readonly storeName: string | null;
  readonly connected: boolean;
  readonly paused: boolean;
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
