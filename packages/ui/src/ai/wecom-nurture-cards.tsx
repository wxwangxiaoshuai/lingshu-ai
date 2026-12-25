import { useState } from 'react';
import type {
  WecomFeedbackDigestCardProps,
  WecomMomentsConfirmCardProps,
  WecomWakeupConfirmCardProps,
} from '@lingshu/shared';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

/** 1. 沉默唤醒 L2 审批确认卡（wecom_wakeup_confirm：HITL_DECISION + INSPECT_NAV，严禁复活按钮） */
export function WecomWakeupConfirmCard(
  props: WecomWakeupConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const status = props.resolvedState?.status ?? localResolved ?? undefined;
  const isResolved = Boolean(status && status !== 'PENDING');

  if (isResolved) {
    const approved = status === 'APPROVED' || status === 'APPROVED_WITH_EDITS';
    const label = approved ? '已批准下发至员工手机' : status === 'EXPIRED' ? '审批已过期' : '已驳回取消';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={approved ? 'success' : 'neutral'}
        convergedSummary={<span>沉默唤醒「{props.campaignTitle}」：{label}</span>}
        convergedAction={
          <LiquidActionButton
            label="查看详情"
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_wakeup_detail', refId: props.campaignId } }}
          />
        }
      />
    );
  }

  const canOperate = props.canDecide && !props.readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          <LiquidActionButton
            label="查看明细"
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_wakeup_detail', refId: props.campaignId } }}
          />
          {canOperate && (
            <>
              <LiquidActionButton
                label="取消"
                variant="ghost"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `hitl:${props.approvalId}:reject`,
                }}
                onSuccess={() => {
                  setActionError(null);
                  setLocalResolved('REJECTED');
                }}
                onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
              />
              <LiquidActionButton
                label="批准并下发"
                variant="primary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: `hitl:${props.approvalId}:approve`,
                }}
                onSuccess={() => {
                  setActionError(null);
                  setLocalResolved('APPROVED');
                }}
                onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
              />
            </>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Text size="body" weight="semibold" tone="default" truncate className="min-w-0">{props.campaignTitle}</Text>
          <StatusBadge tone="green">{props.complianceSummary ?? '合规通过'}</StatusBadge>
        </div>
        <Text as="p" size="label" tone="subtle">
          可触达 <Text size="label" weight="semibold" tone="default" mono>{props.eligibleCount}</Text> 人 · 已自动跳过{' '}
          <Text size="label" weight="semibold" tone="default" mono>{props.skippedCount}</Text> 人 · 扣减后剩余月配额{' '}
          <Text size="label" weight="semibold" tone="default" mono>{props.quotaRemainingAfter}</Text> 次
        </Text>
        <div className="flex flex-col gap-1.5 pt-1">
          {props.groupSummaries.map((g, idx) => (
            <div key={`${g.label}-${idx}`} className="flex flex-col gap-0.5 py-1">
              <div className="flex min-w-0 items-center justify-between gap-2">
                <Text size="label" weight="semibold" tone="default" truncate className="min-w-0">{g.label}</Text>
                <Text size="label" tone="muted" mono className="shrink-0">{g.customerCount} 人 · {g.assetCount} 图</Text>
              </div>
              <Text as="p" size="label" tone="subtle" className="break-words line-clamp-2">{g.previewText}</Text>
            </div>
          ))}
        </div>
        {!canOperate && (
          <Text as="p" size="label" tone="muted">
            {props.cannotDecideReason ?? '当前角色仅可查看，需由老板或店长批准下发。'}
          </Text>
        )}
        {actionError && (
          <Text as="p" size="label" tone="danger" role="alert">{actionError}</Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** 2. 合规朋友圈 L2 审批确认卡（wecom_moments_confirm：HITL_DECISION + INSPECT_NAV） */
export function WecomMomentsConfirmCard(
  props: WecomMomentsConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const status = props.resolvedState?.status ?? localResolved ?? undefined;
  const isResolved = Boolean(status && status !== 'PENDING');

  if (isResolved) {
    const approved = status === 'APPROVED' || status === 'APPROVED_WITH_EDITS';
    const label = approved ? '已批准下发至员工企微' : status === 'EXPIRED' ? '审批已过期' : '已驳回取消';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={approved ? 'success' : 'neutral'}
        convergedSummary={<span>朋友圈「{props.taskTitle}」：{label}</span>}
        convergedAction={
          <LiquidActionButton
            label="查看详情"
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_moments_detail', refId: props.taskId } }}
          />
        }
      />
    );
  }

  const canOperate = props.canDecide && !props.readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          <LiquidActionButton
            label="查看与微调"
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_moments_detail', refId: props.taskId } }}
          />
          {canOperate && (
            <>
              <LiquidActionButton
                label="取消"
                variant="ghost"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `hitl:${props.approvalId}:reject`,
                }}
                onSuccess={() => {
                  setActionError(null);
                  setLocalResolved('REJECTED');
                }}
                onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
              />
              <LiquidActionButton
                label="批准并下发"
                variant="primary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: `hitl:${props.approvalId}:approve`,
                }}
                onSuccess={() => {
                  setActionError(null);
                  setLocalResolved('APPROVED');
                }}
                onError={(err) => setActionError(err instanceof Error ? err.message : '操作失败，请稍后重试')}
              />
            </>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Text size="body" weight="semibold" tone="default" truncate className="min-w-0">{props.taskTitle}</Text>
          <StatusBadge tone="green">{props.complianceSummary ?? '合规通过'}</StatusBadge>
        </div>
        <Text as="p" size="label" tone="subtle" className="break-words">
          排期 <Text size="label" weight="semibold" tone="default" mono>{props.scheduledDate}</Text> · {props.rhythmLabel} ·{' '}
          {props.assetCount} 张实拍图 · 执行人：{props.targetStaffNames.slice(0, 3).join('、')}
          {props.targetStaffNames.length > 3 ? ` 等 ${props.targetStaffNames.length} 人` : ''}
        </Text>
        <Text as="p" size="label" tone="default" className="break-words line-clamp-2">{props.contentPreview}</Text>
        {!canOperate && (
          <Text as="p" size="label" tone="muted">
            {props.cannotDecideReason ?? '当前角色仅可查看，需由老板或店长批准下发。'}
          </Text>
        )}
        {actionError && (
          <Text as="p" size="label" tone="danger" role="alert">{actionError}</Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** 3. 私域盲区与流失抗拒点复盘卡（wecom_feedback_digest：INSPECT_NAV 居中确认弹窗 + DIRECT_API 忽略） */
export function WecomFeedbackDigestCard(
  props: WecomFeedbackDigestCardProps & { readonly readonlyMode?: boolean },
) {
  const [ignoredIds, setIgnoredIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  return (
    <LiquidSurfaceFrame state="interactive">
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <Text size="body" weight="semibold" tone="default">
            近 {props.windowDays} 天私域高频盲区与流失抗拒点
          </Text>
          <StatusBadge tone="blue">{props.items.length} 项洞察</StatusBadge>
        </div>
        {props.items.length === 0 ? (
          <Text as="p" size="label" tone="muted">
            近 {props.windowDays} 天暂无新的私域未答盲区或流失抗拒点。
          </Text>
        ) : (
          <div className="flex flex-col gap-2">
            {props.items.map((item) => {
              const isIgnored = item.status === 'IGNORED' || ignoredIds.has(item.insightId);
              const isApplied = item.status === 'FEEDBACK_APPLIED';
              const canApplyThis =
                !props.readonlyMode &&
                props.canApplyFeedback &&
                (item.suggestedTarget !== 'KB_QA' || props.canApplyKb);
              return (
                <div key={item.insightId} className="flex items-center justify-between gap-3 py-1">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusBadge
                        tone={
                          item.kind === 'KF_BLIND_SPOT'
                            ? 'orange'
                            : item.kind === 'SIDEBAR_QA_CANDIDATE'
                              ? 'blue'
                              : 'gray'
                        }
                      >
                        {item.kind === 'KF_BLIND_SPOT'
                          ? '未答盲区'
                          : item.kind === 'SIDEBAR_QA_CANDIDATE'
                            ? '侧边栏推荐'
                            : '流失抗拒'}
                      </StatusBadge>
                      <Text size="label" weight="semibold" tone="default" truncate className="min-w-0 break-words">
                        {item.title}
                      </Text>
                      <Text size="label" tone="muted" mono className="shrink-0">命中 {item.hitCount} 次</Text>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isApplied ? (
                      <StatusBadge tone="green">已反哺</StatusBadge>
                    ) : isIgnored ? (
                      <StatusBadge tone="gray">已忽略</StatusBadge>
                    ) : (
                      <>
                        {props.canApplyFeedback && !props.readonlyMode && (
                          <LiquidActionButton
                            label="忽略"
                            variant="ghost"
                            action={{
                              kind: 'DIRECT_API',
                              handlerKey: 'wecom.feedback.ignore',
                              payload: { insightId: item.insightId },
                              idempotencyKey: `wfbk:ignore:${item.insightId}`,
                            }}
                            onSuccess={() => {
                              setActionError(null);
                              setIgnoredIds((prev) => new Set([...prev, item.insightId]));
                            }}
                            onError={(err) => setActionError(err instanceof Error ? err.message : '忽略操作失败，请稍后重试')}
                          />
                        )}
                        <LiquidActionButton
                          label="一键反哺"
                          variant="primary"
                          disabled={!canApplyThis}
                          action={{
                            kind: 'INSPECT_NAV',
                            target: { modalKind: 'wecom_feedback_apply_confirm', refId: item.insightId },
                          }}
                        />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {actionError && (
          <Text as="p" size="label" tone="danger" role="alert">{actionError}</Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}
