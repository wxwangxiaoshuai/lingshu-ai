import { Button, Card, Heading, StatusBadge, Surface, Text } from '@lingshu/ui';
import type { DesktopStateSnapshot } from '../preload/types.js';

export interface DesktopSyncQueuePaneProps {
  readonly state: DesktopStateSnapshot;
  readonly onCancelSync: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(i >= 2 ? 1 : 0)} ${units[i]}`;
}

/** 922 右栏：932 空间水位条、实时同步队列进度与最近同步统计 */
export function DesktopSyncQueuePane({ state, onCancelSync }: DesktopSyncQueuePaneProps) {
  const quota = state.assetQuota;
  const queue = state.syncQueue;
  const usedPct =
    quota && quota.quotaBytes > 0 ? Math.min(100, Math.round((quota.usedBytes / quota.quotaBytes) * 100)) : 0;

  return (
    <div className="flex flex-col gap-3">
      <Card padding="sm" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Heading level={3} size="section">创意素材库空间</Heading>
          <Text size="label" tone="muted" mono>
            {quota ? `${formatBytes(quota.usedBytes)} / ${formatBytes(quota.quotaBytes)}` : '加载中…'}
          </Text>
        </div>
        <Text size="label" tone="muted">
          当前已用 <Text size="label" tone="muted" mono>{usedPct}%</Text>，超限前将自动拦截并保留原件在电脑本地。
        </Text>
      </Card>

      <Card padding="sm" className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <Heading level={3} size="section">投递同步队列</Heading>
          {queue?.running ? (
            <StatusBadge tone="blue">同步中</StatusBadge>
          ) : (
            <StatusBadge tone="gray">空闲</StatusBadge>
          )}
        </div>

        {queue?.running ? (
          <div className="space-y-2">
            <Text as="p" size="label" className="truncate">
              正在处理：{queue.currentFileName ?? '扫描比对指纹…'}
            </Text>
            <div className="grid grid-cols-3 gap-2">
              <Surface tone="subtle" padding="sm" radius="sm">
                <Text as="p" size="label" tone="muted">已入库</Text>
                <Text as="p" size="body" weight="semibold" mono>{queue.uploaded}</Text>
              </Surface>
              <Surface tone="subtle" padding="sm" radius="sm">
                <Text as="p" size="label" tone="muted">已去重</Text>
                <Text as="p" size="body" weight="semibold" mono>{queue.dedupSkipped}</Text>
              </Surface>
              <Surface tone="subtle" padding="sm" radius="sm">
                <Text as="p" size="label" tone="muted">待处理</Text>
                <Text as="p" size="body" weight="semibold" mono>
                  {Math.max(0, queue.total - queue.uploaded - queue.dedupSkipped - queue.quotaBlocked - queue.failed)}
                </Text>
              </Surface>
            </div>
            <Button size="sm" variant="secondary" onClick={onCancelSync}>
              取消本轮同步
            </Button>
          </div>
        ) : (
          <Text as="p" size="label" tone="muted">
            把门店实拍图或短视频拖入窗口任意位置，即可无感去重投递至创意素材库。
          </Text>
        )}
      </Card>
    </div>
  );
}
