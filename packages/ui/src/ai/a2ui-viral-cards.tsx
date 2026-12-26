import {
  HITL_APPROVAL_STATUS_LABELS,
  VIRAL_CONTENT_FORMAT_LABELS,
  VIRAL_PUBLISH_ITEM_STATUS_LABELS,
  VIRAL_TASK_STATUS_LABELS,
  type ViralDeconstructCardProps,
  type ViralDraftCardProps,
  type ViralPublishCardProps,
} from '@lingshu/shared';
import { StatusBadge, Tag } from '../tag.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

/** A2UI 业务卡 1：爆款拆解卡（严守五类契约，支持 4 态与回放收敛） */
export function ViralDeconstructCard({ props }: { readonly props: ViralDeconstructCardProps }) {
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
      footerActions={
        <>
          <LiquidActionButton
            label="在追爆中心查看"
            variant="ghost"
            action={{ kind: 'INSPECT_NAV', target: { routePath: props.viralCenterPath } }}
          />
          <LiquidActionButton
            label="按此基因生成本品牌内容"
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
        <div className="flex flex-wrap items-center gap-2">
          <Tag tone="blue">{props.sourceLabel}</Tag>
          <Tag tone="gray">{props.hookType}</Tag>
          <Tag tone="gray">{VIRAL_CONTENT_FORMAT_LABELS[props.recommendedFormat]}</Tag>
        </div>
        <h4 className="text-pretty text-section font-semibold text-brand-action">爆款基因拆解完成</h4>
        <p className="text-caption text-content-muted">
          来源：{props.sourceLabel}「{props.title}」 · {props.hookType} · {VIRAL_CONTENT_FORMAT_LABELS[props.recommendedFormat]}
        </p>
        <div className="divide-y divide-hairline border-y border-hairline text-caption leading-relaxed text-content">
          {props.highlights.map((h, i) => (
            <p key={i} className="py-1.5">{h}</p>
          ))}
        </div>
      </div>
    </LiquidSurfaceFrame>
  );
}

/** A2UI 业务卡 2：追爆草稿与审批卡（R2-P1-1：HITL_DECISION 仅传 APPROVED/REJECTED + 必填 idempotencyKey） */
export function ViralDraftCard({
  props,
  readonlyMode = false,
}: {
  readonly props: ViralDraftCardProps;
  readonly readonlyMode?: boolean;
}) {
  if (props.resolvedState) {
    const isApproved =
      props.resolvedState.status === 'APPROVED' || props.resolvedState.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {props.platformLabel} ·「{props.title}」·{' '}
            {HITL_APPROVAL_STATUS_LABELS[props.resolvedState.status] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const canApprove = Boolean(props.approvalId && props.canDecide && !readonlyMode);
  const approveIdemKey = props.approvalId ? `vapp_dec_${props.approvalId}_ok` : '';
  const rejectIdemKey = props.approvalId ? `vapp_dec_${props.approvalId}_no` : '';

  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <>
          {!readonlyMode ? (
            <LiquidActionButton
              label="微调分镜与预览"
              variant="secondary"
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
                variant="ghost"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: rejectIdemKey,
                }}
              />
              <LiquidActionButton
                label="审批并派发矩阵发布"
                variant="primary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId: props.approvalId,
                  decision: 'APPROVED',
                  idempotencyKey: approveIdemKey,
                }}
              />
            </>
          ) : !props.approvalId && !readonlyMode ? (
            <LiquidActionButton
              label="确认发布或送审"
              variant="primary"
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
        <h4 className="text-pretty text-section font-semibold text-brand-action">追爆成稿与轻量短视频已就绪</h4>
        <p className="text-caption text-content-muted">{props.title}</p>
        <p className="line-clamp-2 text-caption text-content-muted">{props.summaryPreview}</p>
        {props.storyboardThumbs.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {props.storyboardThumbs.slice(0, 4).map((thumb, idx) => (
              <img
                key={`${thumb}-${idx}`}
                src={thumb}
                alt=""
                width={76}
                height={56}
                className="h-14 w-[76px] rounded-md object-cover"
              />
            ))}
          </div>
        ) : null}
        {props.cannotDecideReason && !canApprove ? (
          <p className="text-caption text-content-muted">{props.cannotDecideReason}</p>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** A2UI 业务卡 3：追爆矩阵发布状态卡（支持单行 DIRECT_API 重试/核实与 ROI 深链） */
export function ViralPublishCard({ props }: { readonly props: ViralPublishCardProps }) {
  return (
    <LiquidSurfaceFrame
      state="interactive"
      footerActions={
        <LiquidActionButton
          label="查看效果与 ROI"
          variant="secondary"
          action={{ kind: 'INSPECT_NAV', target: { routePath: props.roiRoutePath } }}
        />
      }
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-section font-semibold text-content">多平台矩阵发布进度</span>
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
        </div>
        <p className="text-caption text-content-muted">{props.summaryText}</p>
        <div className="divide-y divide-hairline rounded-md border border-hairline">
          {props.items.map((item) => (
            <div key={item.publishItemId} className="flex items-center justify-between gap-2 px-3 py-2 text-caption">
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
