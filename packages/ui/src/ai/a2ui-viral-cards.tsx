import { useState } from 'react';
import { StoryboardPreview } from './storyboard-preview.js';
import {
  HITL_APPROVAL_STATUS_LABELS,
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PUBLISH_ITEM_STATUS_LABELS,
  VIRAL_TASK_STATUS_LABELS,
  type HitlApprovalResolvedState,
  type ViralDeconstructCardProps,
  type ViralDraftCardProps,
  type ViralPublishCardProps,
} from '@lingshu/shared';
import { InlineCallout } from '../banner.js';
import { StatusBadge, Tag } from '../tag.js';
import { A2uiListItem, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

/** A2UI 业务卡 1：爆款拆解卡（严守五类契约，支持 4 态与回放收敛） */
function ViralDeconstructCardInner({ props }: { readonly props: ViralDeconstructCardProps }) {
  if (props.resolvedState === 'GENERATED') {
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedSummary={<span>已基于「{props.title}」生成多平台差异化草稿</span>}
      />
    );
  }
  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={props.title}
      footerActions={
        <>
          <LiquidActionButton
            label="在追爆中心查看"
            variant="link"
            className="mr-auto"
            action={{ kind: 'INSPECT_NAV', target: { routePath: props.viralCenterPath } }}
          />
          <LiquidActionButton
            label="按此模板生成本店内容"
            variant="primary"
            action={{
              kind: 'AGENT_CONTINUE',
              actionName: 'viral.generate_from_gene',
              readableIntent: `按已拆解爆款任务「${props.title}」生成本品牌差异化内容`,
              formValues: { taskId: props.taskId },
            }}
          />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <A2uiMeta
          items={[
            `来源：${props.sourceLabel}`,
            `钩子类型：${props.hookType}`,
            `推荐形式：${VIRAL_CONTENT_FORMAT_LABELS[props.recommendedFormat]}`,
          ]}
        />
        <ul className="flex flex-col gap-2">
          {props.highlights.map((h, i) => (
            <A2uiListItem key={i}>
              <p className="text-body leading-relaxed text-content">{h}</p>
            </A2uiListItem>
          ))}
        </ul>
      </div>
    </LiquidSurfaceFrame>
  );
}

/** A2UI 业务卡 2：追爆草稿与审批卡（R2-P1-1：HITL_DECISION 仅传 APPROVED/REJECTED + 必填 idempotencyKey） */
function ViralDraftCardInner({
  props,
  readonlyMode = false,
}: {
  readonly props: ViralDraftCardProps;
  readonly readonlyMode?: boolean;
}) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const effectiveResolved = props.resolvedState ?? localResolved;

  if (effectiveResolved) {
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {props.platformLabel} ·「{props.title}」·{' '}
            {HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const canApprove = Boolean(props.approvalId && props.canDecide && !readonlyMode);
  const blockedByCompliance = props.complianceStatus === 'BLOCKED' || props.diffCheckStatus === 'BLOCKED';
  const approveIdemKey = props.approvalId ? `vapp_dec_${props.approvalId}_ok` : '';
  const rejectIdemKey = props.approvalId ? `vapp_dec_${props.approvalId}_no` : '';

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={props.title}
      footerActions={
        <>
          {!readonlyMode && (!props.approvalId || canApprove) ? (
            <LiquidActionButton
              label="微调分镜与预览"
              variant="secondary"
              className="mr-auto"
              action={{
                kind: 'INSPECT_NAV',
                target: { modalKind: 'viral_storyboard_editor', refId: props.draftId },
              }}
            />
          ) : null}
          {canApprove && props.approvalId ? (
            <>
              <LiquidActionButton
                label="退回修改"
                variant="secondary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: rejectIdemKey,
                }}
                onSuccess={() => setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() })}
              />
              <LiquidActionButton
                label="审批并派发矩阵发布"
                variant="primary"
                disabled={blockedByCompliance}
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: approveIdemKey,
                }}
                onSuccess={() => setLocalResolved({ status: 'APPROVED', decidedAt: new Date().toISOString() })}
              />
            </>
          ) : !props.approvalId && !readonlyMode ? (
            <LiquidActionButton
              label="确认发布或送审"
              variant="primary"
              disabled={blockedByCompliance}
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'viral.request_publish',
                readableIntent: `为「${props.title}」发起发布或提交审批`,
                formValues: { taskId: props.taskId, draftId: props.draftId },
              }}
            />
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="blue">{props.platformLabel}</Tag>
          <Tag tone="gray">{VIRAL_CONTENT_FORMAT_LABELS[props.contentFormat]}</Tag>
          <StatusBadge
            tone={
              props.complianceStatus === 'BLOCKED'
                ? 'red'
                : props.complianceStatus === 'WARNING'
                  ? 'orange'
                  : 'green'
            }
          >
            {props.complianceStatus === 'BLOCKED'
              ? '合规拦截'
              : props.complianceStatus === 'WARNING'
                ? '建议优化'
                : '合规通过'}
          </StatusBadge>
          {props.diffCheckStatus === 'BLOCKED' ? (
            <StatusBadge tone="red">跨平台差异不足</StatusBadge>
          ) : null}
        </div>
        {blockedByCompliance ? (
          <InlineCallout tone="error">
            当前草稿触发合规或跨平台查重拦截，请先点击「微调分镜与预览」调整通过后再发布。
          </InlineCallout>
        ) : null}
        <A2uiMeta items={[props.title, props.summaryPreview]} />
        {props.storyboardThumbs.length > 0 ? (
          <StoryboardPreview key={props.draftId} thumbs={props.storyboardThumbs} />
        ) : null}
        {props.cannotDecideReason && !canApprove ? (
          <p className="text-caption text-content-muted">{props.cannotDecideReason}</p>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** A2UI 业务卡 3：追爆矩阵发布状态卡（支持单行 DIRECT_API 重试/核实与 ROI 深链） */
function ViralPublishCardInner({ props }: { readonly props: ViralPublishCardProps }) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      title="多平台矩阵发布进度"
      headerExtra={
          <StatusBadge
            tone={
              props.taskStatus === 'PUBLISHED'
                ? 'green'
                : props.taskStatus === 'NEEDS_RECONCILE' || props.taskStatus === 'NEED_HUMAN'
                  ? 'orange'
                  : props.taskStatus === 'FAILED'
                    ? 'red'
                    : 'blue'
            }
          >
            {VIRAL_TASK_STATUS_LABELS[props.taskStatus]}
          </StatusBadge>
      }
      footerActions={
        <LiquidActionButton
          label="查看带客效果"
          variant="secondary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: props.roiRoutePath } }}
        />
      }
    >
      <div className="flex flex-col gap-2.5">
        <p className="text-caption text-content-muted">{props.summaryText}</p>
        {props.items.some((it) => it.canRetry || it.canReconcile) ? (
          <p className="text-caption text-content-muted">
            仅重试或核实异常账号，不会重复发送已发布成功的平台。
          </p>
        ) : null}
        <div className="flex flex-col gap-2">
          {props.items.map((item) => (
            <div key={item.publishItemId} className="a2ui-syn-row">
              <div className="min-w-0">
                <span className="block truncate font-medium text-content">
                  {item.platformLabel} · {item.accountDisplayName}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <StatusBadge
                  tone={
                    item.status === 'PUBLISHED'
                      ? 'green'
                      : item.status === 'FAILED'
                        ? 'red'
                        : item.status === 'NEEDS_RECONCILE' || item.status === 'NEED_HUMAN'
                          ? 'orange'
                          : 'gray'
                  }
                >
                  {VIRAL_PUBLISH_ITEM_STATUS_LABELS[item.status]}
                </StatusBadge>
                {item.canRetry ? (
                  <LiquidActionButton
                    label="仅重试此条"
                    variant="secondary"
                    action={{
                      kind: 'DIRECT_API',
                      handlerKey: 'viral.retry_publish',
                      payload: { publishItemId: item.publishItemId },
                    }}
                  />
                ) : null}
                {item.canReconcile ? (
                  <LiquidActionButton
                    label="核实状态"
                    variant="secondary"
                    action={{
                      kind: 'DIRECT_API',
                      handlerKey: 'viral.reconcile_publish',
                      payload: { publishItemId: item.publishItemId },
                    }}
                  />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </div>
    </LiquidSurfaceFrame>
  );
}


export function ViralDeconstructCard(props: Parameters<typeof ViralDeconstructCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="viral_deconstruct_card">
      <ViralDeconstructCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function ViralDraftCard(props: Parameters<typeof ViralDraftCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="viral_draft_card">
      <ViralDraftCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function ViralPublishCard(props: Parameters<typeof ViralPublishCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="viral_publish_card">
      <ViralPublishCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
