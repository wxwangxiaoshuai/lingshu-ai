import {
  HITL_APPROVAL_STATUS_LABELS,
  HITL_LEVEL_LABELS,
  type HitlApprovalViewDto,
  type LiquidActionSpec,
} from '@lingshu/shared';
import {
  Button,
  Drawer,
  HitlApprovalCard,
  HitlDiffView,
  LiquidActionProvider,
  StatusBadge,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { ArrowLeft, ArrowRight, ExternalLink } from 'lucide-react';
import { useNavigate } from 'react-router';
import { merchantAgentApi } from '../../api/agent-api';

export interface ApprovalDetailDrawerProps {
  readonly approval: HitlApprovalViewDto | null;
  readonly onClose: () => void;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onDecided: (approvalId: string) => Promise<void>;
}

/** 审批中心 640px 详情抽屉：支持上一条/下一条连续清零、原位改稿合规复检、个人授权禁代批与结构化 Diff */
export function ApprovalDetailDrawer({
  approval,
  onClose,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onDecided,
}: ApprovalDetailDrawerProps) {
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
    return {
      resumeRunId: res.resume.mode === 'DISPATCHED' ? res.resume.runId : null,
      preferenceCreatedId: res.preferenceCreatedId ?? null,
    };
  }

  return (
    <Drawer
      open={Boolean(approval)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={approval?.title ?? '审批详情'}
      size="lg"
      footer={
        approval ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button type="button" variant="secondary" size="sm" disabled={!hasPrev} onClick={onPrev}>
                <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                上一条
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={!hasNext} onClick={onNext}>
                下一条
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/workbench?sessionId=${encodeURIComponent(approval.sessionId)}&approvalId=${encodeURIComponent(approval.id)}`)}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              前往原会话
            </Button>
          </div>
        ) : null
      }
    >
      {approval ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={
                approval.status === 'PENDING'
                  ? 'orange'
                  : approval.status === 'REJECTED'
                    ? 'red'
                    : approval.status === 'APPROVED' || approval.status === 'APPROVED_WITH_EDITS'
                      ? 'green'
                      : 'gray'
              }
            >
              {HITL_APPROVAL_STATUS_LABELS[approval.status]}
            </StatusBadge>
            <StatusBadge tone={approval.level === 'L3_STRONG_APPROVAL' ? 'orange' : 'blue'}>
              {HITL_LEVEL_LABELS[approval.level]}
            </StatusBadge>
            {approval.authScope === 'USER_PERSONAL' ? <StatusBadge tone="orange">个人授权</StatusBadge> : null}
          </div>

          <Surface padding="sm" className="grid grid-cols-2 gap-3">
            <div>
              <Text size="label" tone="muted">
                发起人
              </Text>
              <Text size="label" weight="medium">
                {approval.requestedByName}
              </Text>
            </div>
            <div>
              <Text size="label" tone="muted">
                执行数字员工
              </Text>
              <Text size="label" weight="medium">
                {approval.agentName}
              </Text>
            </div>
            <div>
              <Text size="label" tone="muted">
                动作类型
              </Text>
              <Text size="label" weight="medium">
                {approval.actionLabel}
              </Text>
            </div>
            <div>
              <Text size="label" tone="muted">
                所属门店
              </Text>
              <Text size="label" weight="medium">
                {approval.storeName ?? '全企业'}
              </Text>
            </div>
          </Surface>

          {approval.status === 'PENDING' ? (
            <LiquidActionProvider
              surfaceId="sfc_approval_drawer"
              catalogId="lingshu.business"
              adapter={{
                onHitlDecide: handleDecide,
                onSafeNavigate: (path) => navigate(path),
                canDecide: approval.canDecide,
              }}
            >
              <HitlApprovalCard
                key={approval.id}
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
            <div className="space-y-3">
              <Text>{approval.summary}</Text>
              {approval.decidedByName ? (
                <Text size="label" tone="muted">
                  审批人：{approval.decidedByName}
                  {approval.decisionReason ? ` · 意见：${approval.decisionReason}` : ''}
                </Text>
              ) : null}
              <HitlDiffView diff={approval.editDiff} />
            </div>
          )}
        </div>
      ) : null}
    </Drawer>
  );
}
