import type { FileId, OpenMediaKind } from '@lingshu/shared';
import { Button, Modal, Text } from '@lingshu/ui';
import { Download, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface MediaPreviewTarget {
  readonly fileId: FileId;
  readonly mediaKind: OpenMediaKind;
  readonly promptSummary?: string;
}

export interface MediaPreviewModalProps {
  readonly target: MediaPreviewTarget | null;
  readonly resolveMediaUrl: (fileId: FileId) => Promise<string>;
  readonly onDownload: (fileId: FileId) => void;
  readonly onClose: () => void;
}

/**
 * 商家端工作台居中媒资放大预览弹窗（基于 @lingshu/ui Modal size="xl"，工作台严禁 Drawer）
 * - 通过宿主带短 TTL 缓存的 resolveMediaUrl 获取受控 COS 签名链接；
 * - 严格遵守 U4 门禁（apps/* 只写布局类，不写颜色/字阶/圆角/阴影类）。
 */
export function MediaPreviewModal({
  target,
  resolveMediaUrl,
  onDownload,
  onClose,
}: MediaPreviewModalProps) {
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) {
      setUrl(null);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    resolveMediaUrl(target.fileId)
      .then((signed) => {
        if (!cancelled) {
          setUrl(signed);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError('无法加载素材预览，请稍后重试或直接下载原件');
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [target, resolveMediaUrl]);

  const title =
    target?.mediaKind === 'video'
      ? '短视频预览'
      : target?.mediaKind === 'speech'
        ? '口播语音预览'
        : '图片预览';

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      size="xl"
      footer={
        target ? (
          <div className="flex items-center justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>
              关闭
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => onDownload(target.fileId)}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              下载原件
            </Button>
          </div>
        ) : undefined
      }
    >
      {target ? (
        <div className="flex flex-col items-center gap-4">
          {loading ? (
            <div className="flex h-64 items-center justify-center gap-2">
              <Loader2 className="h-5 w-5 motion-safe:animate-spin" aria-hidden="true" />
              <Text size="label" tone="muted">
                正在加载受控预览链接…
              </Text>
            </div>
          ) : error ? (
            <div className="flex h-48 items-center justify-center">
              <Text size="label" tone="danger">
                {error}
              </Text>
            </div>
          ) : url ? (
            target.mediaKind === 'video' ? (
              <video
                src={url}
                controls
                playsInline
                preload="metadata"
                className="max-h-[70vh] w-full"
              />
            ) : target.mediaKind === 'speech' ? (
              <div className="w-full py-6">
                <audio src={url} controls preload="metadata" className="w-full" />
              </div>
            ) : (
              <img
                src={url}
                alt={target.promptSummary || '生成图片预览'}
                width={960}
                height={720}
                className="max-h-[70vh] w-auto max-w-full object-contain"
              />
            )
          ) : null}

          {target.promptSummary ? (
            <div className="w-full space-y-1">
              <Text size="label" tone="muted">
                生成描述
              </Text>
              <Text size="label">{target.promptSummary}</Text>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
