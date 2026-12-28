import {
  Button,
  Card,
  Checkbox,
  Heading,
  InlineCallout,
  StatusBadge,
  Surface,
  Text,
} from '@lingshu/ui';
import type { DesktopAssetFolderSnapshot, DesktopStateSnapshot } from '../preload/types.js';

export interface DesktopAssetDropPaneProps {
  readonly state: DesktopStateSnapshot;
  readonly busy: boolean;
  readonly onCreateDefaultDropBox: () => void;
  readonly onPickFolder: () => void;
  readonly onSyncFolder: (folderId: string) => void;
  readonly onOpenFolder: (folderId: string) => void;
  readonly onToggleAutoWatch: (folder: DesktopAssetFolderSnapshot) => void;
  readonly onRebuildFolder: (folderId: string) => void;
  readonly onRemoveFolder: (folderId: string) => void;
}

/** 922 左栏：零路径建箱、位置明示、两步放图引导、已授权目录列表与失效自愈 */
export function DesktopAssetDropPane({
  state,
  busy,
  onCreateDefaultDropBox,
  onPickFolder,
  onSyncFolder,
  onOpenFolder,
  onToggleAutoWatch,
  onRebuildFolder,
  onRemoveFolder,
}: DesktopAssetDropPaneProps) {
  const folders = state.folders ?? [];
  const maxFolders = state.syncEntitlements?.maxFoldersPerDevice ?? 1;
  const allowAutoWatch = state.syncEntitlements?.allowAutoWatch ?? false;
  const canAddMore = folders.length < maxFolders;

  if (folders.length === 0) {
    return (
      <Card padding="md" className="flex flex-col gap-4">
        <div className="space-y-1.5">
          <Heading level={2} size="section">建立门店实拍投递口</Heading>
          <Text as="p" size="label" tone="muted">
            一键在电脑桌面创建「畅营家素材箱」，或直接把照片、短视频拖入本窗口。仅单向只读同步，绝不修改或删除本机文件。
          </Text>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" disabled={busy || !state.connected} onClick={onCreateDefaultDropBox}>
            一键创建桌面「畅营家素材箱」
          </Button>
          <Button variant="secondary" disabled={busy || !state.connected} onClick={onPickFolder}>
            自选本机文件夹
          </Button>
        </div>

        <Surface tone="subtle" padding="sm" radius="md" className="space-y-1">
          <Text size="label" weight="medium">两步开始自动入库</Text>
          <Text as="p" size="label" tone="muted">
            1. 微信/相册拍好的门店图直接拖进此窗口或桌面「畅营家素材箱」；
          </Text>
          <Text as="p" size="label" tone="muted">
            2. 自动去重并同步到创意素材库，AI 总管家即可直接用来写小红书、补齐 GEO 名片。
          </Text>
        </Surface>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Heading level={2} size="section">已授权素材目录</Heading>
          <Text size="label" tone="muted" mono>
            {folders.length}/{maxFolders}
          </Text>
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || !state.connected || !canAddMore}
          onClick={onPickFolder}
        >
          添加目录
        </Button>
      </div>

      {!canAddMore ? (
        <InlineCallout tone="info">
          <Text size="label">当前套餐单台电脑最多授权 {maxFolders} 个目录，如需管理更多门店目录可在网页端升级套餐。</Text>
        </InlineCallout>
      ) : null}

      <div className="flex flex-col gap-2.5">
        {folders.map((folder) => {
          const isMissing = folder.status === 'DIRECTORY_MISSING';
          return (
            <Card key={folder.folderId} padding="sm" className="flex flex-col gap-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5">
                    <Text size="body" weight="medium" className="truncate">{folder.displayName}</Text>
                    {folder.isDefaultDropBox ? <StatusBadge tone="blue">默认投递箱</StatusBadge> : null}
                    {isMissing ? <StatusBadge tone="red">目录缺失</StatusBadge> : null}
                  </div>
                  <Text as="p" size="label" tone="muted" className="truncate">
                    {folder.locationHint}
                    {folder.storeName ? ` · ${folder.storeName}` : ' · 全品牌通用'}
                  </Text>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`打开目录 ${folder.displayName}`}
                    onClick={() => onOpenFolder(folder.folderId)}
                  >
                    打开
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`解除授权 ${folder.displayName}`}
                    onClick={() => onRemoveFolder(folder.folderId)}
                  >
                    移除
                  </Button>
                </div>
              </div>

              {isMissing ? (
                <div className="flex items-center justify-between gap-2">
                  <Text size="label" tone="danger">原文件夹已移动或删除</Text>
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => onRebuildFolder(folder.folderId)}>
                    一键重建目录
                  </Button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <Checkbox
                    checked={folder.autoWatchEffective}
                    disabled={busy || !allowAutoWatch}
                    onCheckedChange={() => onToggleAutoWatch(folder)}
                    label={allowAutoWatch ? '新文件自动同步' : '自动同步（轻量获客组及以上可用）'}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || !state.connected || state.syncQueue?.running}
                    onClick={() => onSyncFolder(folder.folderId)}
                  >
                    立即同步
                  </Button>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
