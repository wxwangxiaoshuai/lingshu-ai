import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Button, Modal, Surface, Text, toast } from '@lingshu/ui';
import { sourceChannelLabel } from './scrm-labels';
import type { ScrmChannelEntryDto } from './scrm.api';

interface ScrmQrPosterModalProps {
  readonly entry: ScrmChannelEntryDto | null;
  readonly storeName: string;
  readonly servicerName: string;
  readonly onClose: () => void;
}

function isImageUrl(url: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg)(\?|$)/i.test(url) || url.startsWith('data:image/');
}

/** 活码/客服入口海报弹窗：下载二维码、复制客服链接 */
export function ScrmQrPosterModal({ entry, storeName, servicerName, onClose }: ScrmQrPosterModalProps) {
  const [qrSrc, setQrSrc] = useState<string>('');
  const isKf = entry?.entryType === 'KF_LINK';
  const payload = entry?.kfUrl ?? entry?.qrCodeUrl ?? '';

  useEffect(() => {
    if (!entry || !payload) {
      setQrSrc('');
      return;
    }
    if (entry.qrCodeUrl && isImageUrl(entry.qrCodeUrl)) {
      setQrSrc(entry.qrCodeUrl);
      return;
    }
    void QRCode.toDataURL(payload, { width: 208, margin: 1 }).then(setQrSrc).catch(() => setQrSrc(''));
  }, [entry, payload]);

  const handleDownload = () => {
    if (!qrSrc || !entry) return;
    const link = document.createElement('a');
    link.href = qrSrc;
    link.download = `${entry.name}-二维码.png`;
    link.click();
  };

  const handleCopy = async () => {
    if (!entry?.kfUrl) return;
    await navigator.clipboard?.writeText(entry.kfUrl).catch(() => undefined);
    toast.success('已复制客服链接');
  };

  return (
    <Modal open={Boolean(entry)} onOpenChange={(open) => !open && onClose()} title={isKf ? '微信客服入口' : '企微好友活码'} size="md">
      {entry ? (
        <div className="flex flex-col gap-4">
          <Surface tone="selected" radius="lg" padding="md">
            <div className="flex flex-col items-center gap-2 text-center">
              <Text size="section" weight="semibold">{entry.name}</Text>
              <Text size="label" tone="muted">
                {storeName} · {isKf ? '客服' : '顾问'} {servicerName}
              </Text>
              {qrSrc ? (
                <img src={qrSrc} width={208} height={208} alt={`${entry.name}二维码`} />
              ) : (
                <Text size="label" tone="muted">二维码生成中…</Text>
              )}
              <Text size="body" weight="medium">
                {isKf ? '微信扫码，直接咨询客服' : '微信扫码，添加企业微信好友'}
              </Text>
              <Text size="label" tone="muted">来源归因 · {sourceChannelLabel(entry.sourceChannel)}</Text>
            </div>
          </Surface>
          <div className="flex gap-2">
            <Button variant={isKf ? 'secondary' : 'primary'} className="flex-1" onClick={handleDownload}>
              下载二维码
            </Button>
            {isKf ? (
              <Button variant="primary" className="flex-1" onClick={() => void handleCopy()}>
                复制客服链接
              </Button>
            ) : null}
          </div>
          <Text size="label" tone="muted">
            二维码用于海报或台卡{isKf ? '，链接用于官网咨询按钮' : ''}。
            {entry.sourceChannel === 'DOUYIN' ? ' 追爆正文仅绑定专属暗号。' : ''}
          </Text>
        </div>
      ) : null}
    </Modal>
  );
}
