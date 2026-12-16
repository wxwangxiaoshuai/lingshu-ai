import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ComplianceWordId, WhitelistQualificationDownloadUrlDto } from '@lingshu/shared';
import {
  Button,
  InlineCallout,
  Modal,
  PageSkeleton,
  Surface,
  Text,
} from '@lingshu/ui';
import { handleAdminApiError } from '../../api-client';
import { adminComplianceApi } from '../../api/compliance-api';

export interface QualificationPreviewModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly entryId: ComplianceWordId | null;
  readonly wordLabel: string;
}

/** 管理端受控白名单资质凭证原位预览弹窗（CHG-03 / AC-07） */
export function QualificationPreviewModal({
  open,
  onOpenChange,
  entryId,
  wordLabel,
}: QualificationPreviewModalProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<WhitelistQualificationDownloadUrlDto | null>(null);

  const loadSignedUrl = useCallback(async () => {
    if (!entryId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await adminComplianceApi.getWhitelistQualificationDownloadUrl(entryId);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : '获取资质文件预览链接失败');
      handleAdminApiError(err);
    } finally {
      setLoading(false);
    }
  }, [entryId]);

  useEffect(() => {
    if (open && entryId) {
      void loadSignedUrl();
    } else if (!open) {
      setData(null);
      setError(null);
    }
  }, [open, entryId, loadSignedUrl]);

  const isImage = data?.mimeType.startsWith('image/') ?? false;
  const isPdf = data?.mimeType === 'application/pdf';

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      viewport="stable"
      scroll="pane"
      title={`资质凭证预览 · ${wordLabel}`}
      description={
        data
          ? `${data.originalFileName}（临时只读签名有效至 ${new Date(data.expiresAt).toLocaleTimeString('zh-CN', { hour12: false })}，本次查看已记入审计日志）`
          : '正在通过受控审计接口签发短时只读链接…'
      }
      footer={
        <div className="flex items-center justify-between gap-2">
          <Button
            variant="secondary"
            loading={loading}
            onClick={() => void loadSignedUrl()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            重新加载签名
          </Button>
          <div className="flex items-center gap-2">
            {data ? (
              <Button
                variant="secondary"
                onClick={() => window.open(data.downloadUrl, '_blank', 'noopener,noreferrer')}
              >
                <ExternalLink className="h-4 w-4" aria-hidden="true" />
                新窗口打开
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => onOpenChange(false)}>
              关闭
            </Button>
          </div>
        </div>
      }
    >
      {loading ? (
        <PageSkeleton variant="detail" />
      ) : error ? (
        <InlineCallout tone="error">凭证加载失败：{error}</InlineCallout>
      ) : !data ? null : isImage ? (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <img
            src={data.downloadUrl}
            alt={`白名单「${wordLabel}」资质证明文件 ${data.originalFileName}`}
            width={960}
            height={640}
            className="max-h-full max-w-full object-contain"
          />
        </div>
      ) : isPdf ? (
        <iframe
          src={data.downloadUrl}
          title={`白名单「${wordLabel}」资质证明 PDF 预览`}
          className="min-h-0 w-full flex-1 border-0"
        />
      ) : (
        <InlineCallout tone="info">
          <Text size="body">
            暂不支持内嵌预览的文件类型（{data.mimeType}），请点击下方「新窗口打开」下载核验。
          </Text>
        </InlineCallout>
      )}
    </Modal>
  );
}
