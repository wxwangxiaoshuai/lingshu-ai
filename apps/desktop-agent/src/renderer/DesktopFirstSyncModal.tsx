import { useState } from 'react';
import {
  DesktopSyncUnderstandModeSchema,
  type DesktopSyncUnderstandMode,
  type PreprocessPreferences,
} from '@lingshu/shared';
import { Button, Checkbox, FormField, InlineCallout, Modal, SelectInput, Surface, Text } from '@lingshu/ui';
import type { FolderStageOnePreview } from '../preload/types.js';
import { formatBytes } from './DesktopSyncQueuePane.js';

export interface DesktopFirstSyncModalProps {
  readonly preview: FolderStageOnePreview;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly deviceStoreId?: string | null;
  readonly allowAutoWatch: boolean;
  readonly initialPreprocessPrefs: PreprocessPreferences;
  readonly submitting: boolean;
  readonly connected: boolean;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onConfirm: (opts: {
    readonly scope: 'BRAND_SHARED' | 'STORE_ONLY';
    readonly storeId: string | null;
    readonly autoWatchEnabled: boolean;
    readonly onlyRecent30d: boolean;
    readonly understandMode: DesktopSyncUnderstandMode;
    readonly preprocessPrefs: PreprocessPreferences;
  }) => void;
}

const strategies = [
  { value: 'LATEST_20', label: '仅分析最新 20 份，其余只保存原件（推荐）' },
  { value: 'STORED_ONLY', label: '只保存原件，不消耗积分' },
  { value: 'ALL', label: '分析全部素材，积分不足时只保存原件' },
];

function SyncOptions(props: DesktopFirstSyncModalProps & {
  store: string; changeStore: (value: string) => void;
  mode: DesktopSyncUnderstandMode; changeMode: (value: DesktopSyncUnderstandMode) => void;
}) {
  return <>
    {props.stores.length > 1 && <FormField label="归属门店">
      {field => <SelectInput {...field} name="store" controlSize="md" value={props.store}
        disabled={props.submitting} onValueChange={props.changeStore}
        options={[{ value: '__BRAND__', label: '全品牌通用素材' },
          ...props.stores.map(s => ({ value: s.id, label: s.name }))]} />}
    </FormField>}
    <FormField label="AI 分析与合规检查" description={props.mode === 'STORED_ONLY' ? undefined : 'AI 分析会消耗积分，保存原件免费。'}>
      {field => <SelectInput {...field} name="understandMode" controlSize="md" value={props.mode}
        disabled={props.submitting} options={strategies}
        onValueChange={v => props.changeMode(DesktopSyncUnderstandModeSchema.parse(v))} />}
    </FormField>
  </>;
}

/** 每次选择文件夹时重新挂载。后台推送的同一门店列表不能覆盖用户仍在编辑的选项。 */
export function DesktopFirstSyncModal(props: DesktopFirstSyncModalProps) {
  const { preview, stores, deviceStoreId, allowAutoWatch, submitting, onClose } = props;
  const [store, changeStore] = useState(deviceStoreId ?? stores[0]?.id ?? '__BRAND__');
  const [recent, setRecent] = useState(true);
  const [mode, changeMode] = useState<DesktopSyncUnderstandMode>('LATEST_20');
  const [watch, setWatch] = useState(allowAutoWatch);
  const [compressVideo, setCompressVideo] = useState(props.initialPreprocessPrefs.compressVideo);
  const [compressImage, setCompressImage] = useState(props.initialPreprocessPrefs.compressImage);
  const count = recent ? preview.recent30dCount : preview.totalCount;
  const bytes = recent ? preview.recent30dBytes : preview.totalBytes;
  const oversizeImageCount = preview.oversizeOrHeicImageCount ?? 0;
  const confirm = () => props.onConfirm({
    scope: store === '__BRAND__' ? 'BRAND_SHARED' : 'STORE_ONLY',
    storeId: store === '__BRAND__' ? null : store,
    autoWatchEnabled: allowAutoWatch && watch,
    onlyRecent30d: recent,
    understandMode: mode,
    preprocessPrefs: { compressVideo, compressImage },
  });
  return <Modal open title="授权并同步文件夹" onOpenChange={open => { if (!open && !submitting) onClose(); }}
    footer={<>
      <Text size="label" tone="muted" className="mr-auto" role="status">已选 {count} 份 · {formatBytes(bytes)}</Text>
      <Button disabled={submitting} onClick={onClose}>取消</Button>
      <Button variant="primary" loading={submitting} disabled={!props.connected} onClick={confirm}>确认授权并同步</Button>
    </>}>
    <div className="grid min-w-0 grid-cols-1 gap-3">
      <Surface tone="subtle" radius="md" padding="sm" className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <Text size="body" weight="semibold" truncate title={preview.displayName}>{preview.displayName}</Text>
          <Text size="label" tone="muted" className="shrink-0">共 {preview.totalCount} 份素材</Text>
        </div>
        <Text as="p" size="label" tone="subtle" truncate title={preview.locationHint}>{preview.locationHint}</Text>
      </Surface>
      {preview.truncated && <InlineCallout tone="warn">文件较多，本次仅预览已扫描的 {preview.totalCount} 份。</InlineCallout>}
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox checked={recent} disabled={submitting} onCheckedChange={v => setRecent(v === true)}
          label={`仅同步近 30 天（${preview.recent30dCount} 份）`} />
        {allowAutoWatch && <Checkbox checked={watch} disabled={submitting} onCheckedChange={v => setWatch(v === true)}
          label="新文件自动同步" />}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <Checkbox checked={compressVideo} disabled={submitting} onCheckedChange={v => setCompressVideo(v === true)}
          label="大视频自动高清压缩（推荐）" />
        <div className="flex items-center gap-2">
          <Checkbox checked={compressImage} disabled={submitting} onCheckedChange={v => setCompressImage(v === true)}
            label="高清大图自动压缩" />
          {oversizeImageCount > 0 && (
            <Text size="label" tone="warning" className="tabular-nums">
              含 {oversizeImageCount} 张超大/HEIC 图片
            </Text>
          )}
        </div>
      </div>
      <SyncOptions {...props} {...{store, changeStore, mode, changeMode}} />
      {!props.connected && <InlineCallout tone="warn">网络已断开，恢复后即可继续授权。</InlineCallout>}
      {props.error && <InlineCallout tone="error">{props.error}</InlineCallout>}
    </div>
  </Modal>;
}
