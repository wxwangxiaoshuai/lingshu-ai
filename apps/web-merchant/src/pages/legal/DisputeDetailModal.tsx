import { useEffect, useRef, useState } from 'react';
import type { LegalDisputeDetailDto } from '@lingshu/shared';
import {
  Button,
  Heading,
  InlineCallout,
  Modal,
  StatusBadge,
  Surface,
  Text,
  Textarea,
  toast,
} from '@lingshu/ui';
import { CheckCircle2, FileText } from 'lucide-react';
import { merchantLegalApi } from '../../api/legal-api';

export interface DisputeDetailModalProps {
  readonly disputeId: string | null;
  readonly onClose: () => void;
  readonly onApplySettlementTemplate: (prefill: { readonly customerName: string; readonly incidentSummary: string }) => void;
}

/** Feature 903：PC 端客诉急救与研判详情居中弹窗（承接 946 紧急播报与 908 高危客诉雷达直达） */
export function DisputeDetailModal({
  disputeId,
  onClose,
  onApplySettlementTemplate,
}: DisputeDetailModalProps) {
  const [detail, setDetail] = useState<LegalDisputeDetailDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolutionNote, setResolutionNote] = useState('');

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!disputeId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void merchantLegalApi
      .getDisputeDetail(disputeId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (cancelled) return;
        toast.error(err instanceof Error ? err.message : '加载客诉详情失败');
        onCloseRef.current();
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [disputeId]);

  const handleResolve = async () => {
    if (!detail) return;
    setResolving(true);
    try {
      const updated = await merchantLegalApi.resolveDispute(detail.id, resolutionNote.trim() || undefined);
      setDetail(updated);
      toast.success('已标记该高危客诉妥善处理，并同步退出经营驾驶舱雷达');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新状态失败');
    } finally {
      setResolving(false);
    }
  };

  return (
    <Modal
      open={Boolean(disputeId)}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={detail?.title ?? '一线高危客诉详情'}
      size="lg"
      footer={
        detail ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant="secondary"
              onClick={() =>
                onApplySettlementTemplate({
                  customerName: detail.customerName ?? '顾客',
                  incidentSummary: detail.factSummary,
                })
              }
            >
              <FileText size={14} aria-hidden="true" />
              套用《客诉一次性调解和解协议》
            </Button>
            {detail.status === 'OPEN' ? (
              <Button variant="primary" loading={resolving} onClick={() => void handleResolve()}>
                <CheckCircle2 size={14} aria-hidden="true" />
                标记已妥善处理
              </Button>
            ) : (
              <StatusBadge tone="green">已妥善处理</StatusBadge>
            )}
          </div>
        ) : undefined
      }
    >
      {loading || !detail ? (
        <Text size="label" tone="muted">正在加载客诉档案…</Text>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={detail.status === 'OPEN' ? 'red' : 'green'}>
              {detail.status === 'OPEN' ? '待跟进处理' : '已妥善处理'}
            </StatusBadge>
            <Text size="label" tone="muted">
              顾客：{detail.customerName ?? '企微客户'} · 门店：{detail.storeName ?? '总部级'}
            </Text>
          </div>

          <Surface tone="plain" border="hairline" radius="md" padding="md">
            <Heading level={4}>顾客原话与现场摘要</Heading>
            <Text as="p" size="body" className="mt-1 whitespace-pre-wrap">
              {detail.factSummary}
            </Text>
          </Surface>

          {detail.forbiddenPhrases.length > 0 && (
            <InlineCallout tone="error">
              <div className="space-y-1">
                <Text size="label" weight="semibold">一线已提示的绝对禁说雷区</Text>
                {detail.forbiddenPhrases.map((p, i) => (
                  <Text key={i} as="p" size="label">· {p}</Text>
                ))}
              </div>
            </InlineCallout>
          )}

          {detail.safeScripts.length > 0 && (
            <Surface tone="plain" border="hairline" radius="md" padding="md">
              <Heading level={4}>一线已生成安全话术</Heading>
              <div className="mt-2 space-y-2">
                {detail.safeScripts.map((s, i) => (
                  <Text key={i} as="p" size="label" tone="muted">
                    {i + 1}. {s}
                  </Text>
                ))}
              </div>
            </Surface>
          )}

          {detail.status === 'OPEN' && (
            <div className="space-y-1">
              <label htmlFor="dispute-resolution-note">
                <Text size="label" weight="medium">处理结案备注（可选）</Text>
              </label>
              <Textarea
                id="dispute-resolution-note"
                name="disputeResolutionNote"
                aria-label="处理结案备注"
                rows={2}
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
                placeholder="如：已由店长电话致歉并签署一次性调解协议退费 300 元…"
              />
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
