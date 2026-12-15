import {type HitlApprovalStatus, type HitlApprovalViewDto, type LiquidActionSpec, } from '@lingshu/shared';
import {AgentMechaAvatar, Button, Modal, HitlApprovalCard, HitlDiffView, LiquidActionProvider, toast, type HitlActionCopy, } from '@lingshu/ui';
import {useNavigate} from 'react-router';
import {merchantAgentApi} from '../../api/agent-api';

const DRAWER_COPY: Partial<HitlActionCopy> = {
  edit: '微调',
  reject: '驳回',
  approve: '确认通过',
  cancelEdit: '取消',
  save: '复检并通过',
  cancelReject: '取消',
  confirmReject: '确认驳回',
};

const SETTLED_LABEL: Record<HitlApprovalStatus, string> = {
  PENDING: '待审批',
  APPROVED: '已通过',
  APPROVED_WITH_EDITS: '已通过',
  REJECTED: '已驳回',
  EXPIRED: '已超时',
  CANCELLED: '已取消',
};

function remainingLabel(expiresAtIso: string): string {
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  if (diffMs <= 0) return '已超时';
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return `剩 ${mins} 分钟`;
  return `剩 ${Math.floor(mins / 60)} 小时`;
}

export interface ApprovalDetailModalProps {
  readonly approval: HitlApprovalViewDto | null;
  readonly onClose: () => void;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onDecided: (approvalId: string) => Promise<void>;
}

/** 审批详情弹窗：原文、改稿、复检与驳回收在同一操作行，权限与状态机保持不变 */
export function ApprovalDetailModal({
  approval,
  onClose,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onDecided,
}: ApprovalDetailModalProps) {
  const navigate = useNavigate();

  async function handleDecide(input: Extract<LiquidActionSpec, { kind: 'HITL_DECISION' }>) {
    const res = await merchantAgentApi.decideApproval(input.approvalId, {
      decision: input.decision,
      editedArgs: input.editedArgs,
      reason: input.reason,
      rememberPreference: input.rememberPreference,
      preferenceSummary: input.preferenceSummary,
      autoApproveFuture: input.autoApproveFuture,
      idempotencyKey: input.idempotencyKey,
    });
    toast.success(input.decision === 'REJECTED' ? '已驳回该审批单' : '审批已通过并自动恢复执行');
    await onDecided(input.approvalId);
    return { preferenceCreatedId: res.preferenceCreatedId ?? null };
  }

  const caption = approval
    ? `${approval.actionLabel} · ${approval.status === 'PENDING' ? remainingLabel(approval.expiresAt) : SETTLED_LABEL[approval.status]}`
    : '';

  return (
    <Modal
      open={Boolean(approval)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="审批详情"
      size="md"
      headerActions={
        approval ? (
          <>
            <Button type="button" variant="secondary" size="sm" disabled={!hasPrev} onClick={onPrev}>上一条</Button>
            <Button type="button" variant="secondary" size="sm" disabled={!hasNext} onClick={onNext}>下一条</Button>
          </>
        ) : null
      }
    >
      {approval ? (
        <div>
          <p className="ops-detail-caption">{caption}</p>
          <h2 className="ops-detail-title">{approval.title}</h2>
          <div className="ops-who">
            <AgentMechaAvatar roleCode={approval.agentCode} size="queue" animated={false} />
            <span>{approval.agentName} · {approval.storeName ?? '全企业'} · {approval.requestedByName}发起</span>
          </div>
          {approval.status === 'PENDING' ? (
            <LiquidActionProvider
              surfaceId="sfc_approval_modal"
              catalogId="lingshu.business"
              adapter={{
                onHitlDecide: handleDecide,
                onSafeNavigate: (path) => navigate(path),
                canDecide: approval.canDecide,
              }}
            >
              <HitlApprovalCard
                key={approval.id}
                plain
                actionCopy={DRAWER_COPY}
                approvalId={approval.id}
                level={approval.level}
                title={approval.title}
                summary={approval.summary}
                estimatedCreditPoints={approval.estimatedCreditPoints}
                editableFields={approval.editableFields}
                canDecide={approval.canDecide}
                cannotDecideReason={approval.cannotDecideReason}
              />
            </LiquidActionProvider>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="ops-copy">{approval.summary}</p>
              {approval.decidedByName ? (
                <p className="ops-note">
                  {approval.decidedByName}
                  {approval.decisionReason ? ` · ${approval.decisionReason}` : ''}
                </p>
              ) : null}
              <HitlDiffView diff={approval.editDiff} />
            </div>
          )}
          {approval.workbenchSessionId ? (
            <div className="mt-4">
              <Button
                type="button"
                variant="link"
                onClick={() =>
                  navigate(
                    `/workbench?sessionId=${encodeURIComponent(approval.workbenchSessionId!)}&approvalId=${encodeURIComponent(approval.id)}`,
                  )
                }
              >
                前往原会话
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
