import type { OverlengthVideoDecision } from '@lingshu/shared';
import { Button, InlineCallout, Modal, Surface, Tag, Text } from '@lingshu/ui';
import type { DesktopPendingImageSnapshot, DesktopPendingVideoSnapshot } from '../preload/types.js';
import { formatBytes } from './DesktopSyncQueuePane.js';

export interface DesktopPendingDecisionModalProps {
  readonly open: boolean;
  readonly videos: readonly DesktopPendingVideoSnapshot[];
  readonly images: readonly DesktopPendingImageSnapshot[];
  readonly submitting: boolean;
  readonly onClose: () => void;
  readonly onResolveVideos: (decisions: ReadonlyArray<{ id: string; decision: OverlengthVideoDecision }>) => void;
  readonly onResolveImages: (decision: 'ENABLE_AND_SYNC' | 'KEEP_ORIGINAL_SKIP') => void;
}

function formatDurationMmSs(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * 921 居中待确认弹窗（FR-03 / FR-04 / UI-01）：
 * 优先处理超长视频截取确认，其次处理超大/HEIC 图片压缩确认；严禁使用 Drawer。
 */
export function DesktopPendingDecisionModal({
  open,
  videos,
  images,
  submitting,
  onClose,
  onResolveVideos,
  onResolveImages,
}: DesktopPendingDecisionModalProps) {
  if (!open || (videos.length === 0 && images.length === 0)) return null;

  // 优先展示超长视频模式
  if (videos.length > 0) {
    const maxMinutes = videos[0]?.maxMinutes ?? 3;
    const isBatch = videos.length > 1;
    return (
      <Modal
        open={open}
        title="视频超过时长上限"
        onOpenChange={(next) => {
          if (!next && !submitting) onClose();
        }}
        footer={
          <>
            <Button
              disabled={submitting}
              onClick={() => onResolveVideos(videos.map((v) => ({ id: v.id, decision: 'SKIP' })))}
            >
              {isBatch ? '全部跳过' : '跳过此文件'}
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              onClick={() => onResolveVideos(videos.map((v) => ({ id: v.id, decision: 'TRIM_HEAD' })))}
            >
              {isBatch ? `全部截取前 ${maxMinutes} 分钟入库` : `仅截取前 ${maxMinutes} 分钟入库`}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <InlineCallout tone="info">
            当前套餐支持最长 {maxMinutes} 分钟视频。选择截取入库时，电脑上的原件不会被修改。
          </InlineCallout>
          <div className="max-h-64 space-y-2 overflow-y-auto overscroll-contain">
            {videos.map((item) => (
              <Surface
                key={item.id}
                border="hairline"
                radius="md"
                padding="sm"
                className="flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <Text size="body" weight="medium" truncate title={item.fileName}>
                    {item.fileName}
                  </Text>
                  <div className="flex items-center gap-2">
                    <Tag tone="orange" className="tabular-nums">
                      原时长 {formatDurationMmSs(item.durationSec)}
                    </Tag>
                    <Text size="label" tone="subtle" className="tabular-nums">
                      {formatBytes(item.sizeBytes)}
                    </Text>
                  </div>
                </div>
                {isBatch && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="sm"
                      variant="text"
                      disabled={submitting}
                      aria-label={`跳过 ${item.fileName}`}
                      onClick={() => onResolveVideos([{ id: item.id, decision: 'SKIP' }])}
                    >
                      跳过
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={submitting}
                      aria-label={`截取 ${item.fileName} 前 ${item.maxMinutes} 分钟`}
                      onClick={() => onResolveVideos([{ id: item.id, decision: 'TRIM_HEAD' }])}
                    >
                      截取前 {item.maxMinutes} 分钟
                    </Button>
                  </div>
                )}
              </Surface>
            ))}
          </div>
        </div>
      </Modal>
    );
  }

  // 超大 / HEIC 图片确认模式（COPY-08）
  const previewSamples = images.slice(0, 5);
  return (
    <Modal
      open={open}
      title="检测到超大或 HEIC 图片"
      onOpenChange={(next) => {
        if (!next && !submitting) onClose();
      }}
      footer={
        <>
          <Button disabled={submitting} onClick={() => onResolveImages('KEEP_ORIGINAL_SKIP')}>
            保持原图（跳过超限项）
          </Button>
          <Button variant="primary" loading={submitting} onClick={() => onResolveImages('ENABLE_AND_SYNC')}>
            开启图片压缩并入库
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <InlineCallout tone="info">
          有 {images.length} 张图片超过 20&nbsp;MB 或为 HEIC 格式，开启图片压缩后可自动转为高清轻量图入库，电脑原图保持不变。
        </InlineCallout>
        <div className="space-y-1.5">
          {previewSamples.map((img) => (
            <Surface
              key={img.id}
              border="hairline"
              radius="md"
              padding="sm"
              className="flex items-center justify-between gap-3"
            >
              <Text size="label" weight="medium" truncate title={img.fileName} className="min-w-0 flex-1">
                {img.fileName}
              </Text>
              <div className="flex shrink-0 items-center gap-2">
                {img.isHeic && <Tag tone="blue">HEIC</Tag>}
                <Text size="label" tone="subtle" className="tabular-nums">
                  {formatBytes(img.sizeBytes)}
                </Text>
              </div>
            </Surface>
          ))}
          {images.length > previewSamples.length && (
            <Text as="p" size="label" tone="subtle">
              另有 {images.length - previewSamples.length} 张同类图片…
            </Text>
          )}
        </div>
      </div>
    </Modal>
  );
}
