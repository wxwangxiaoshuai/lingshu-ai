import { useState } from 'react';
import {
  Button,
  Card,
  DesktopSyncStatusCapsule,
  Heading,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { merchantFetch } from '../api-client';

export interface MerchantDesktopFolderItem {
  readonly folderId: string;
  readonly displayName: string;
  readonly locationHint: string;
  readonly storeName: string | null;
  readonly autoWatchEffective: boolean;
  readonly status: 'ACTIVE' | 'DIRECTORY_MISSING' | 'REMOVED';
  readonly lastSyncAt: string | null;
}

export interface MerchantDesktopDeviceItem {
  readonly deviceId: string;
  readonly deviceName: string;
  readonly storeName: string | null;
  readonly online: boolean;
  readonly paused: boolean;
  readonly appVersion: string;
  readonly folders: ReadonlyArray<MerchantDesktopFolderItem>;
}

export interface MerchantDesktopSyncOverview {
  readonly planCode: string;
  readonly devices: ReadonlyArray<MerchantDesktopDeviceItem>;
  readonly recentBatches: ReadonlyArray<{
    readonly batchId: string;
    readonly triggerSource: string;
    readonly status: string;
    readonly stats: { readonly uploaded: number; readonly dedupSkipped: number; readonly quotaBlocked: number };
    readonly startedAt: string;
  }>;
}

export interface DesktopSyncCapsuleModalProps {
  readonly overview: MerchantDesktopSyncOverview | null;
  readonly onGoDesktopSettings: () => void;
  readonly onSyncTriggered: () => void;
  readonly onViewSyncedAssets?: () => void;
}

const BATCH_STATUS_META: Readonly<Record<string, { readonly label: string; readonly tone: 'green' | 'blue' | 'orange' | 'red' | 'gray' }>> = {
  COMPLETED: { label: '已完成', tone: 'green' },
  SYNCING: { label: '同步中', tone: 'blue' },
  PARTIAL_BLOCKED: { label: '部分拦截', tone: 'orange' },
  FAILED: { label: '失败', tone: 'red' },
  CANCELLED: { label: '已取消', tone: 'gray' },
};

/** 922 素材库顶栏桌面素材箱状态胶囊 + 居中详情弹窗（零 Drawer、零裸 ID） */
export function DesktopSyncCapsuleModal({
  overview,
  onGoDesktopSettings,
  onSyncTriggered,
  onViewSyncedAssets,
}: DesktopSyncCapsuleModalProps) {
  const [open, setOpen] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const devices = overview?.devices ?? [];
  const onlineDevices = devices.filter((d) => d.online && !d.paused);
  const totalFolders = devices.reduce((sum, d) => sum + d.folders.length, 0);
  const status = devices.length === 0 ? 'UNBOUND' : onlineDevices.length > 0 ? 'ONLINE' : 'OFFLINE';

  const handleRemoteSync = async (deviceId: string, folderId?: string) => {
    const key = folderId ?? deviceId;
    setSyncingId(key);
    try {
      await merchantFetch('/api/v1/merchant/desktop/asset-folders/sync', {
        method: 'POST',
        body: JSON.stringify({ deviceId, ...(folderId ? { folderId } : {}) }),
      });
      toast.success('已通知桌面助手开始增量同步');
      onSyncTriggered();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '远程触发同步失败，请检查桌面端是否在线');
    } finally {
      setSyncingId(null);
    }
  };

  return (
    <>
      <DesktopSyncStatusCapsule
        status={status}
        onlineDeviceCount={onlineDevices.length}
        folderCount={totalFolders}
        onClick={() => setOpen(true)}
      />

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="桌面素材箱与本机同步"
        description="门店电脑本地授权目录单向只读入库，严禁云端随意扫盘。"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button variant="secondary" onClick={() => { setOpen(false); onGoDesktopSettings(); }}>
                管理桌面端绑定
              </Button>
              {onViewSyncedAssets && (
                <Button variant="ghost" onClick={() => { setOpen(false); onViewSyncedAssets(); }}>
                  查看桌面同步素材
                </Button>
              )}
            </div>
            <Button variant="primary" onClick={() => setOpen(false)}>
              完成
            </Button>
          </div>
        }
      >
        <div className="flex flex-col gap-4">
          {devices.length === 0 ? (
            <InlineCallout tone="info">
              <Text size="label">
                尚未绑定门店桌面助手。前往「企业设置 → 桌面执行端」完成配对后，即可在电脑桌面一键创建「畅营家素材箱」自动投递门店实拍。
              </Text>
            </InlineCallout>
          ) : (
            <div className="flex flex-col gap-3">
              {devices.map((dev) => (
                <Card key={dev.deviceId} padding="sm" className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <Heading level={3} size="section" className="truncate">{dev.deviceName}</Heading>
                        <StatusBadge tone={dev.online ? (dev.paused ? 'orange' : 'green') : 'gray'}>
                          {dev.online ? (dev.paused ? '已暂停' : '在线') : '离线'}
                        </StatusBadge>
                      </div>
                      <Text size="label" tone="muted">
                        {dev.storeName ?? '全品牌通用'} · 客户端 v{dev.appVersion}
                      </Text>
                    </div>
                    {dev.folders.length > 0 ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!dev.online || dev.paused || syncingId !== null}
                        loading={syncingId === dev.deviceId}
                        onClick={() => void handleRemoteSync(dev.deviceId)}
                      >
                        全部同步
                      </Button>
                    ) : null}
                  </div>

                  {dev.folders.length === 0 ? (
                    <Text size="label" tone="muted">
                      该电脑尚未授权素材文件夹，请在桌面端「素材投递」中一键创建畅营家素材箱。
                    </Text>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {dev.folders.map((folder) => (
                        <Surface key={folder.folderId} tone="subtle" padding="sm" radius="sm" className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Text size="label" weight="medium" className="truncate">{folder.displayName}</Text>
                              {folder.autoWatchEffective ? <StatusBadge tone="blue">自动监听</StatusBadge> : null}
                              {folder.status === 'DIRECTORY_MISSING' ? <StatusBadge tone="red">目录缺失</StatusBadge> : null}
                            </div>
                            <Text as="p" size="label" tone="muted" className="truncate">
                              {folder.locationHint}
                            </Text>
                          </div>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={!dev.online || dev.paused || folder.status !== 'ACTIVE' || syncingId !== null}
                            loading={syncingId === folder.folderId}
                            onClick={() => void handleRemoteSync(dev.deviceId, folder.folderId)}
                          >
                            立即同步
                          </Button>
                        </Surface>
                      ))}
                    </div>
                  )}
                </Card>
              ))}
            </div>
          )}

          {overview && overview.recentBatches.length > 0 ? (
            <div className="space-y-2">
              <Heading level={3} size="section">最近同步记录</Heading>
              <div className="flex flex-col gap-1.5">
                {overview.recentBatches.slice(0, 5).map((b) => {
                  const meta = BATCH_STATUS_META[b.status] ?? { label: b.status, tone: 'gray' as const };
                  return (
                    <Surface key={b.batchId} tone="subtle" padding="sm" radius="sm" className="flex items-center justify-between gap-2">
                      <Text size="label">
                        入库 <Text weight="semibold" mono>{b.stats.uploaded}</Text> 份 · 去重{' '}
                        <Text weight="semibold" mono>{b.stats.dedupSkipped}</Text> 份
                        {b.stats.quotaBlocked > 0 ? (
                          <>
                            {' '}· 空间拦截 <Text weight="semibold" mono>{b.stats.quotaBlocked}</Text> 份
                          </>
                        ) : null}
                      </Text>
                      <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                    </Surface>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
