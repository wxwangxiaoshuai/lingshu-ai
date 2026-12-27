import { MonitorSmartphone } from 'lucide-react';
import { Button } from '../button.js';
import { StatusBadge } from '../tag.js';

export interface DesktopSyncStatusCapsuleProps {
  /** 未绑定 / 在线 / 离线三态 */
  readonly status: 'UNBOUND' | 'ONLINE' | 'OFFLINE';
  readonly onlineDeviceCount: number;
  readonly folderCount: number;
  readonly onClick: () => void;
}

const CAPSULE_META: Readonly<
  Record<DesktopSyncStatusCapsuleProps['status'], { readonly badge: string; readonly tone: 'gray' | 'green' | 'orange' }>
> = {
  UNBOUND: { badge: '未连接', tone: 'gray' },
  ONLINE: { badge: '在线', tone: 'green' },
  OFFLINE: { badge: '离线', tone: 'orange' },
};

/** 922 素材库顶栏「桌面素材箱」状态胶囊（严格零原生控件、零紫色） */
export function DesktopSyncStatusCapsule({
  status,
  onlineDeviceCount,
  folderCount,
  onClick,
}: DesktopSyncStatusCapsuleProps) {
  const meta = CAPSULE_META[status];
  const label =
    status === 'ONLINE'
      ? `桌面素材箱 · ${onlineDeviceCount} 台在线${folderCount > 0 ? ` (${folderCount} 目录)` : ''}`
      : status === 'OFFLINE'
        ? '桌面素材箱 · 已离线'
        : '连接桌面素材箱';

  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onClick}
      aria-label={`打开桌面素材箱详情（${meta.badge}）`}
      className="gap-2"
    >
      <MonitorSmartphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
      <StatusBadge tone={meta.tone}>{meta.badge}</StatusBadge>
    </Button>
  );
}
