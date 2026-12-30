import type { DesktopPreprocessStage } from '@lingshu/shared';
import { Button, DesktopIcon, Icon, Progress, Tag, Text } from '@lingshu/ui';
import type { DesktopStateSnapshot, DesktopSyncQueueSnapshot } from '../preload/types.js';

const quantity = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${quantity.format(bytes)} ${units[unit]}`;
}

export function DesktopCapacity({ quota }: { quota: DesktopStateSnapshot['assetQuota'] }) {
  // 初次连接时额度尚未下发，不能将未知空间显示成零占用或已满。
  const percent = quota && quota.quotaBytes > 0 ? quota.usedBytes / quota.quotaBytes * 100 : undefined;
  const full = percent !== undefined && percent >= 100;
  return <section className="space-y-2" aria-label="创意素材库空间">
    <div className="flex items-center gap-1.5">
      <Icon tone="muted"><DesktopIcon name="cloud" /></Icon>
      <Text weight="medium" size="label">素材库空间</Text>
      {percent !== undefined && <Text size="label" tone={full ? 'danger' : 'subtle'} className="ml-auto">
        {percent > 0 && percent < 1 ? '<1' : Math.floor(percent)}%
      </Text>}
    </div>
    {quota && percent !== undefined ? <>
      <Progress value={percent} aria-label="素材库已用空间" tone={full ? 'danger' : percent >= 85 ? 'warning' : 'brand'} />
      <Text as="p" size="label" tone="subtle">
        <Text weight="medium" tone="default">{formatBytes(quota.usedBytes)}</Text> / {formatBytes(quota.quotaBytes)}
      </Text>
      {full && <Text as="p" size="label" tone="danger">空间已满，请在网页端清理素材。原件保留在本机。</Text>}
    </> : <Text as="p" size="label" tone="subtle">{quota ? '暂无可用空间' : '正在获取…'}</Text>}
  </section>;
}

function syncSummary(queue: DesktopSyncQueueSnapshot) {
  const { uploaded, dedupSkipped, quotaBlocked, failed, batchSavedBytes } = queue;
  return [
    `入库 ${uploaded}`,
    `重复 ${dedupSkipped}`,
    batchSavedBytes && batchSavedBytes > 0 ? `已省 ${formatBytes(batchSavedBytes)}` : '',
    quotaBlocked ? `空间不足 ${quotaBlocked}` : '',
    failed ? `失败 ${failed}` : '',
  ].filter(Boolean).join(' · ');
}

function stageLabel(stage?: DesktopPreprocessStage): string {
  switch (stage) {
    case 'DOWNLOADING_BIN':
      return '下载组件';
    case 'PROBING':
      return '探测中';
    case 'COMPRESSING':
      return '压缩中';
    case 'UPLOADING':
      return '上传中';
    default:
      return '同步中';
  }
}

interface QueueProps {
  queue?: DesktopSyncQueueSnapshot;
  pendingCount?: number;
  onCancelSync: () => void;
  onOpenPendingDecisions?: () => void;
}

export function DesktopSyncQueuePane({ queue, pendingCount = 0, onCancelSync, onOpenPendingDecisions }: QueueProps) {
  if (!queue?.running) {
    const warning = queue && (queue.failed > 0 || queue.quotaBlocked > 0);
    const notice = queue?.degradedNotices?.[0];
    return <div className="space-y-1">
      <div className="flex items-center gap-2" role="status" aria-live="polite">
        <Icon tone="muted"><DesktopIcon name="queue" size={17} /></Icon>
        <Text size="label" tone="muted" weight="medium" className="shrink-0">同步队列</Text>
        <Text size="label" tone={warning ? 'warning' : 'subtle'} className="ml-auto tabular-nums">
          {queue?.total ? `上次同步 · ${syncSummary(queue)}` : '暂无同步任务'}
        </Text>
        {pendingCount > 0 && onOpenPendingDecisions && (
          <Button size="sm" variant="primary" className="shrink-0 tabular-nums" onClick={onOpenPendingDecisions}>
            处理待确认 ({pendingCount})
          </Button>
        )}
      </div>
      {notice && <Text as="p" size="label" tone="muted" truncate title={notice}>{notice}</Text>}
    </div>;
  }
  const processed = queue.uploaded + queue.dedupSkipped + queue.quotaBlocked + queue.failed;
  const remaining = Math.max(0, queue.total - processed);
  const progressValue =
    (queue.stage === 'DOWNLOADING_BIN' || queue.stage === 'COMPRESSING') && typeof queue.stagePercent === 'number'
      ? queue.stagePercent
      : queue.total
        ? (processed / queue.total) * 100
        : undefined;

  const activeHeadline =
    queue.stage === 'DOWNLOADING_BIN'
      ? `正在准备压缩组件… ${typeof queue.stagePercent === 'number' ? `${queue.stagePercent}%` : ''}`
      : queue.stage === 'COMPRESSING' && queue.currentFileName
        ? `压缩中 · ${queue.currentFileName}${typeof queue.stagePercent === 'number' ? ` ${queue.stagePercent}%` : ''}`
        : queue.currentFileName || '正在扫描文件…';

  return <section className="min-w-0 space-y-2" aria-label="同步队列">
    <div className="flex items-center gap-2">
      <Icon tone="brand"><DesktopIcon name="sync" /></Icon>
      <Tag tone="blue" className="shrink-0">{stageLabel(queue.stage)}</Tag>
      <Text size="label" truncate title={activeHeadline} className="min-w-0 flex-1 tabular-nums">
        {activeHeadline}
      </Text>
      {pendingCount > 0 && onOpenPendingDecisions && (
        <Button size="sm" variant="primary" className="shrink-0 tabular-nums" onClick={onOpenPendingDecisions}>
          处理待确认 ({pendingCount})
        </Button>
      )}
      <Button variant="text" size="sm" className="shrink-0" onClick={onCancelSync}>取消同步</Button>
    </div>
    <Progress value={progressValue} aria-label="文件处理进度" />
    <Text as="p" size="label" tone="muted" role="status" aria-live="polite" className="tabular-nums">
      {syncSummary(queue)} · 待处理 {remaining}
    </Text>
  </section>;
}
