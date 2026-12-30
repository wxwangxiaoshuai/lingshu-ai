import type { PreprocessPreferences } from '@lingshu/shared';
import {
  AppIcon, Button, DesktopAction, DesktopIcon, DesktopRemoveMenu, Heading, InlineCallout, Surface, Switch, Tag, Text,
} from '@lingshu/ui';
import type { DesktopAssetFolderSnapshot, DesktopStateSnapshot } from '../preload/types.js';
import { DesktopPreprocessBar } from './DesktopPreprocessBar.js';

export interface DesktopAssetDropPaneProps {
  readonly state: DesktopStateSnapshot;
  readonly busy: boolean;
  readonly uploading: boolean;
  readonly onPickFiles: (files: File[]) => void;
  readonly onCreateDefaultDropBox: () => void;
  readonly onPickFolder: () => void;
  readonly onSyncFolder: (folderId: string) => void;
  readonly onOpenFolder: (folderId: string) => void;
  readonly onToggleAutoWatch: (folder: DesktopAssetFolderSnapshot) => void;
  readonly onRebuildFolder: (folderId: string) => void;
  readonly onRemoveFolder: (folder: DesktopAssetFolderSnapshot) => void;
  readonly onChangePreprocessPrefs: (patch: Partial<PreprocessPreferences>) => void;
  readonly onRetryPreprocessBin: () => void;
}

type FolderProps = DesktopAssetDropPaneProps & { folder: DesktopAssetFolderSnapshot };

function FolderHeader({ folder, state, busy, onOpenFolder, onRemoveFolder }: FolderProps) {
  const missing = folder.status === 'DIRECTORY_MISSING';
  const boundStore = state.stores.find(item => item.id === folder.storeId)?.name;
  const store = state.stores.length > 1 ? boundStore || folder.storeName || '全品牌通用' : '';
  const location = [folder.locationHint, store].filter(Boolean).join(' · ');
  return <div className="flex items-center gap-3">
    <AppIcon hue={missing ? 'orange' : 'blue'} size="lg"><DesktopIcon name="folder" size={22} /></AppIcon>
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex items-center gap-2">
        <Text truncate title={folder.displayName} size="body" weight="semibold">{folder.displayName}</Text>
        {folder.isDefaultDropBox && <Tag tone="blue" className="shrink-0">默认投递箱</Tag>}
      </div>
      <Text as="p" size="label" tone="subtle" truncate title={location}>{location}</Text>
    </div>
    <div className="flex shrink-0 items-center gap-1">
      {!missing && <Button variant="text" size="sm" aria-label={`打开目录 ${folder.displayName}`}
        onClick={() => onOpenFolder(folder.folderId)}>
        <DesktopIcon name="folderOpen" />打开
      </Button>}
      <DesktopRemoveMenu name={folder.displayName} disabled={busy || !state.connected}
        action="解除授权" title="解除文件夹授权？" onConfirm={() => onRemoveFolder(folder)}
        description="将停止同步此文件夹。电脑上的原件和已入库的素材都会保留。" />
    </div>
  </div>;
}

function FolderControls({ folder, state, busy, onToggleAutoWatch, onSyncFolder, onRebuildFolder }: FolderProps) {
  const disabled = busy || !state.connected;
  if (folder.status === 'DIRECTORY_MISSING') {
    return <div className="flex items-center justify-between gap-2">
      <Text size="label" tone="danger">文件夹已移动或删除</Text>
      <Button variant="primary" size="sm" disabled={disabled} onClick={() => onRebuildFolder(folder.folderId)}>
        重建文件夹
      </Button>
    </div>;
  }
  const permitted = state.syncEntitlements?.allowAutoWatch;
  const syncing = state.syncQueue?.running && state.syncQueue.activeFolderId === folder.folderId;
  return <div className="flex flex-wrap items-center justify-between gap-2">
    <div className="flex flex-wrap items-center gap-2">
      <Switch checked={folder.autoWatchEffective} disabled={disabled || !permitted}
        label={<Text size="label" tone="muted">新文件自动同步</Text>}
        aria-label={`${folder.displayName} 新文件自动同步`} onCheckedChange={() => onToggleAutoWatch(folder)} />
      {permitted === false && <Text size="label" tone="subtle">当前套餐不支持</Text>}
    </div>
    <Button size="sm" variant="text" disabled={disabled || state.syncQueue?.running}
      onClick={() => onSyncFolder(folder.folderId)}>
      <DesktopIcon name="sync" />{syncing ? '同步中…' : '立即同步'}
    </Button>
  </div>;
}

function FolderList(props: DesktopAssetDropPaneProps) {
  const { state, busy } = props;
  const folders = state.folders ?? [];
  const limit = state.syncEntitlements?.maxFoldersPerDevice;
  const atLimit = limit !== undefined && folders.length >= limit;
  const disabled = busy || !state.connected || atLimit;
  return <section className="space-y-3">
    <div className="flex items-center gap-2">
      <Heading level={2} size="section">同步文件夹</Heading>
      <Text size="label" tone="subtle">{folders.length}{limit !== undefined && ` / ${limit}`}</Text>
      <Button size="sm" className="ml-auto" variant="text" disabled={disabled} onClick={props.onPickFolder}>
        <DesktopIcon name="add" />添加文件夹
      </Button>
    </div>
    {folders.length === 0 && <Surface border="hairline" radius="lg" padding="md" className="flex items-center gap-3">
      <AppIcon size="lg"><DesktopIcon name="folder" size={22} /></AppIcon>
      <div className="min-w-0 flex-1 space-y-1">
        <Text as="p" weight="medium">还没有同步文件夹</Text>
        <Text as="p" size="label" tone="subtle">创建桌面素材箱，或添加已有文件夹。</Text>
      </div>
      <Button size="sm" disabled={disabled} onClick={props.onCreateDefaultDropBox}>创建素材箱</Button>
    </Surface>}
    {folders.map(folder =>
      <Surface as="article" key={folder.folderId} border="hairline" radius="lg" padding="md" className="space-y-3">
        <FolderHeader {...props} folder={folder} />
        <Surface border="top-hairline" className="pt-2.5"><FolderControls {...props} folder={folder} /></Surface>
      </Surface>)}
    {atLimit && <Text as="p" size="label" tone="subtle">已达到本机 {limit} 个文件夹的上限，可在网页端升级套餐。</Text>}
  </section>;
}

export function DesktopAssetDropPane(props: DesktopAssetDropPaneProps) {
  const { state, busy, uploading } = props;
  const compact = (state.folders?.length ?? 0) > 1 || !!state.activeExecutions.length
    || !!state.syncQueue?.running || !state.connected || state.paused;
  return <div className="space-y-5">
    <DesktopAction kind="assets" compact={compact} title="拖放素材到这里"
      hint={state.folders?.length ? '支持图片、视频和音频，自动去重入库' : '首次投递会自动创建桌面素材箱'}
      disabled={busy || !state.connected} loading={uploading} onPick={props.onPickFiles} />
    <DesktopPreprocessBar
      prefs={state.preprocessPrefs ?? { compressVideo: true, compressImage: false }}
      totalSavedBytes={state.preprocessStats?.totalSavedBytes ?? 0}
      binStatus={state.preprocessBinStatus}
      busy={busy}
      onChangePrefs={props.onChangePreprocessPrefs}
      onRetryBin={props.onRetryPreprocessBin}
    />
    {state.paused && <InlineCallout tone="info">接单已暂停，已开启的自动同步也会暂停。</InlineCallout>}
    <FolderList {...props} />
  </div>;
}
