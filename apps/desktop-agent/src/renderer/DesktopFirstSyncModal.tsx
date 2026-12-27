import { useEffect, useState } from 'react';
import { Button, Checkbox, InlineCallout, Modal, SelectInput, Text } from '@lingshu/ui';
import type { FolderStageOnePreview } from '../preload/types.js';

export interface DesktopFirstSyncModalProps {
  readonly open: boolean;
  readonly preview: FolderStageOnePreview | null;
  readonly stores: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly deviceStoreId?: string | null;
  readonly allowAutoWatch: boolean;
  readonly submitting: boolean;
  readonly onClose: () => void;
  readonly onConfirm: (opts: {
    readonly scope: 'BRAND_SHARED' | 'STORE_ONLY';
    readonly storeId: string | null;
    readonly autoWatchEnabled: boolean;
    readonly onlyRecent30d: boolean;
    readonly understandMode: 'LATEST_20' | 'ALL' | 'STORED_ONLY';
  }) => void;
}

/** 922 首次绑定 0 成本预览与防积分刺客确认居中弹窗（严格 Modal 零 Drawer） */
export function DesktopFirstSyncModal({
  open,
  preview,
  stores,
  deviceStoreId,
  allowAutoWatch,
  submitting,
  onClose,
  onConfirm,
}: DesktopFirstSyncModalProps) {
  const defaultStoreId = deviceStoreId ?? stores[0]?.id ?? '__BRAND__';
  const [storeId, setStoreId] = useState<string>(defaultStoreId);
  const [onlyRecent30d, setOnlyRecent30d] = useState(true);
  const [understandMode, setUnderstandMode] = useState<'LATEST_20' | 'ALL' | 'STORED_ONLY'>('LATEST_20');
  const [autoWatchEnabled, setAutoWatchEnabled] = useState(allowAutoWatch);

  useEffect(() => {
    if (!open) return;
    setStoreId(deviceStoreId ?? stores[0]?.id ?? '__BRAND__');
    setOnlyRecent30d(true);
    setUnderstandMode('LATEST_20');
    setAutoWatchEnabled(allowAutoWatch);
  }, [open, preview?.realPath, stores, deviceStoreId, allowAutoWatch]);

  if (!preview) return null;
  const targetCount = onlyRecent30d ? preview.recent30dCount : preview.totalCount;

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      title={`确认同步「${preview.displayName}」`}
      description={preview.locationHint}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="secondary" disabled={submitting} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={submitting}
            onClick={() =>
              onConfirm({
                scope: storeId === '__BRAND__' ? 'BRAND_SHARED' : 'STORE_ONLY',
                storeId: storeId === '__BRAND__' ? null : storeId,
                autoWatchEnabled: allowAutoWatch && autoWatchEnabled,
                onlyRecent30d,
                understandMode,
              })
            }
          >
            确认授权并同步（{targetCount} 份）
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <InlineCallout tone="info">
          <Text size="label">
            0 成本本机预览：共发现 {preview.totalCount} 份媒体文件，其中近 30 天新增 {preview.recent30dCount} 份。
            {preview.truncated ? '（目录文件超过 2000 份，已优先按最新时间截取）' : ''}
          </Text>
        </InlineCallout>

        {stores.length > 1 ? (
          <div className="space-y-1.5">
            <Text size="label" weight="medium">素材归属门店</Text>
            <SelectInput
              aria-label="素材归属门店"
              value={storeId}
              onValueChange={setStoreId}
              options={[
                { value: '__BRAND__', label: '全品牌通用素材' },
                ...stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
        ) : null}

        <div className="space-y-2">
          <Checkbox
            checked={onlyRecent30d}
            onCheckedChange={(v) => setOnlyRecent30d(Boolean(v))}
            label="仅同步近 30 天内拍摄的新素材（推荐，避免旧图占空间）"
          />
          {allowAutoWatch ? (
            <Checkbox
              checked={autoWatchEnabled}
              onCheckedChange={(v) => setAutoWatchEnabled(Boolean(v))}
              label="开启后台自动监听（后续放入新图自动静默入库）"
            />
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Text size="label" weight="medium">AI 多模态理解与合规体检策略（防积分刺客）</Text>
          <SelectInput
            aria-label="AI 理解策略"
            value={understandMode}
            onValueChange={(v) => setUnderstandMode(v as 'LATEST_20' | 'ALL' | 'STORED_ONLY')}
            options={[
              { value: 'LATEST_20', label: '仅最新 20 份自动 AI 理解，其余 0 积分存原件（推荐）' },
              { value: 'STORED_ONLY', label: '全部 0 积分仅存原件，用到时再理解' },
              { value: 'ALL', label: '本批全部自动 AI 理解（积分不足自动降级存原件）' },
            ]}
          />
        </div>
      </div>
    </Modal>
  );
}
