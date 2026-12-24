import {
  HITL_APPROVAL_STATUS_LABELS,
  HITL_LEVEL_LABELS,
  type HitlApprovalViewDto,
  type LiquidActionSpec,
} from '@lingshu/shared';
import {
  Button,
  HitlApprovalCard,
  HitlDiffView,
  LiquidActionProvider,
  Modal,
  StatusBadge,
  Text,
} from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { merchantAgentApi } from '../../api/agent-api';

export interface ApprovalInspectModalProps {
  readonly approvalId: string | null;
  readonly onClose: () => void;
  readonly onDecide: (
    input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>,
  ) => Promise<{ readonly preferenceCreatedId?: string | null }>;
  readonly onNavigate?: (path: string) => void;
}

/** 工作台内通用的居中审批检视/快审弹窗（严格遵循工作台仅居中 Modal 原则） */
export function ApprovalInspectModal({
  approvalId,
  onClose,
  onDecide,
  onNavigate,
}: ApprovalInspectModalProps) {
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<HitlApprovalViewDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!approvalId) {
      setDetail(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void merchantAgentApi
      .getApproval(approvalId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载审批详情失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [approvalId]);

  return (
    <Modal
      open={Boolean(approvalId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={detail ? detail.title : '审批单详情'}
      size="lg"
      footer={
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
      }
    >
      {loading ? <Text tone="muted">正在加载审批详情…</Text> : null}
      {error ? (
        <div aria-live="polite">
          <Text tone="danger">{error}</Text>
        </div>
      ) : null}
      {detail && !loading ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                detail.status === 'PENDING'
                  ? 'orange'
                  : detail.status === 'REJECTED'
                    ? 'red'
                    : detail.status === 'EXPIRED' || detail.status === 'CANCELLED'
                      ? 'gray'
                      : 'green'
              }
            >
              {HITL_APPROVAL_STATUS_LABELS[detail.status]}
            </StatusBadge>
            <StatusBadge tone="blue">{HITL_LEVEL_LABELS[detail.level]}</StatusBadge>
            <Text size="label" tone="muted">
              发起人：{detail.requestedByName} · 数字员工：{detail.agentName}
              {detail.storeName ? ` · 门店：${detail.storeName}` : ''}
            </Text>
          </div>

          {detail.status === 'PENDING' ? (
            <LiquidActionProvider
              surfaceId="sfc_modal_inspect"
              catalogId="lingshu.business"
              adapter={{
                onHitlDecide: async (input) => {
                  const res = await onDecide(input);
                  const refreshed = await merchantAgentApi.getApproval(detail.id).catch(() => null);
                  if (refreshed) setDetail(refreshed);
                  return res;
                },
                onSafeNavigate: onNavigate,
                onInspectModal: (req) => {
                  if (req.modalKind === 'approval_diff' && req.refId && onNavigate) {
                    onNavigate(`/approvals?id=${encodeURIComponent(req.refId)}`);
                  }
                },
                canDecide: detail.canDecide,
              }}
            >
              <HitlApprovalCard
                key={detail.id}
                approvalId={detail.id}
                level={detail.level}
                title={detail.title}
                summary={detail.summary}
                estimatedCreditPoints={detail.estimatedCreditPoints}
                editableFields={detail.editableFields}
                canDecide={detail.canDecide}
                cannotDecideReason={detail.cannotDecideReason}
              />
            </LiquidActionProvider>
          ) : (
            <div className="space-y-3">
              <Text>{detail.summary}</Text>
              {detail.decidedByName ? (
                <Text size="label" tone="muted">
                  处理人：{detail.decidedByName}
                  {detail.decisionReason ? ` · 说明：${detail.decisionReason}` : ''}
                </Text>
              ) : null}
              <HitlDiffView diff={detail.editDiff} />
            </div>
          )}
        </div>
      ) : null}
    </Modal>
  );
}
