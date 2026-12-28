import { useState } from 'react';
import type {
  WecomFeedbackDigestCardProps,
  WecomMomentsConfirmCardProps,
  WecomWakeupConfirmCardProps,
} from '@lingshu/shared';
import { ShieldCheck } from 'lucide-react';
import { Button } from '../button.js';
import { Modal } from '../dialog.js';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { A2uiFacts, A2uiLetter, A2uiListItem, A2uiStats } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

/** 1. 沉默唤醒 L2 审批确认卡（wecom_wakeup_confirm：HITL_DECISION + INSPECT_NAV，严禁复活按钮） */
function WecomWakeupConfirmCardInner(
  props: WecomWakeupConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewMomentAsset, setPreviewMomentAsset] = useState<{
    readonly title: string;
    readonly thumbUrl: string;
  } | null>(null);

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

  // 空人群不能提交审批，历史回执仍以上方服务端结果为准。
  if (props.eligibleCount === 0) {
    return <LiquidSurfaceFrame state="converged" convergedTone="neutral"
      convergedSummary={`${props.campaignTitle} · 暂无可唤醒客户，已跳过 ${props.skippedCount} 人`} />;
  }

  const canOperate = props.canDecide && !props.readonlyMode;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={props.campaignTitle}
      headerExtra={<StatusBadge tone="green">{props.complianceSummary ?? '合规通过'}</StatusBadge>}
      footerActions={
        <>
          <LiquidActionButton
            label={canOperate ? '查看与微调' : '查看详情'}
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_wakeup_detail', refId: props.campaignId } }}
          />
          {canOperate && (
            <>
              <LiquidActionButton
                label="取消"
                variant="secondary"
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
        <A2uiStats
          items={[
            { label: '可回访', value: `${props.eligibleCount} 人` },
            { label: '自动跳过', value: `${props.skippedCount} 人` },
            { label: '发送后月配额', value: `剩余 ${props.quotaRemainingAfter} 次` },
          ]}
        />
        <ul className="flex flex-col gap-2">
          {props.groupSummaries.map((g, idx) => (
            <A2uiListItem key={`${g.label}-${idx}`}>
              <div className="flex min-w-0 items-center justify-between gap-2">
                <Text size="label" weight="semibold" tone="default" truncate className="min-w-0">{g.label}</Text>
                <Text size="label" tone="muted" mono className="shrink-0">{g.customerCount} 人 · {g.assetCount} 图</Text>
              </div>
              <A2uiLetter className="mt-1.5">{g.previewText}</A2uiLetter>
              {g.assets && g.assets.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {g.assets.map((asset) => (
                    <div
                      key={asset.assetId}
                      className="flex items-center gap-1.5 rounded-md border border-hairline bg-canvas px-1.5 py-1"
                    >
                      {asset.thumbUrl ? (
                        <img
                          src={asset.thumbUrl}
                          alt={asset.title}
                          width={40}
                          height={40}
                          className="h-10 w-10 rounded-sm object-cover"
                          loading="lazy"
                        />
                      ) : null}
                      <Text size="label" tone="muted" truncate className="max-w-[120px]">
                        {asset.title}
                      </Text>
                    </div>
                  ))}
                </div>
              )}
            </A2uiListItem>
          ))}
        </ul>
        <div className="a2ui-reassurance">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>批准后将推送给对应员工在企微手机端确认发送，不会未经确认直接打扰客户。</span>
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
function WecomMomentsConfirmCardInner(
  props: WecomMomentsConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewMomentAsset, setPreviewMomentAsset] = useState<{
    readonly title: string;
    readonly thumbUrl: string;
  } | null>(null);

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
      title={props.taskTitle}
      headerExtra={<StatusBadge tone="green">{props.complianceSummary ?? '合规通过'}</StatusBadge>}
      footerActions={
        <>
          <LiquidActionButton
            label={canOperate ? '查看与微调' : '查看详情'}
            variant="secondary"
            action={{ kind: 'INSPECT_NAV', target: { modalKind: 'wecom_moments_detail', refId: props.taskId } }}
          />
          {canOperate && (
            <>
              <LiquidActionButton
                label="取消"
                variant="secondary"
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
        <A2uiFacts
          rows={[
            ['排期', `${props.scheduledDate} · ${props.rhythmLabel}`],
            ['执行员工', `${props.targetStaffNames.slice(0, 3).join('、')}${props.targetStaffNames.length > 3 ? ` 等 ${props.targetStaffNames.length} 人` : ''}`],
            ['配图', `${props.assetCount} 张实拍图`],
          ]}
        />
        <A2uiLetter>{props.contentPreview}</A2uiLetter>
        {props.assets && props.assets.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-2">
            {props.assets.map((asset) =>
              asset.thumbUrl ? (
                <Button
                  key={asset.assetId}
                  type="button"
                  variant="secondary"
                  size="sm"
                  aria-label={`放大查看配图 ${asset.title}`}
                  onClick={() => setPreviewMomentAsset({ title: asset.title, thumbUrl: asset.thumbUrl! })}
                  className="h-auto p-1.5"
                >
                  <img
                    src={asset.thumbUrl}
                    alt={asset.title}
                    width={48}
                    height={48}
                    className="h-12 w-12 rounded-sm object-cover"
                    loading="lazy"
                  />
                  <Text size="label" tone="muted" truncate className="max-w-[120px]">
                    {asset.title}
                  </Text>
                </Button>
              ) : (
                <div
                  key={asset.assetId}
                  className="flex items-center gap-1.5 rounded-md border border-hairline bg-canvas px-2 py-1"
                >
                  <Text size="label" tone="muted" truncate className="max-w-[140px]">
                    {asset.title}
                  </Text>
                </div>
              ),
            )}
          </div>
        )}
        <div className="a2ui-reassurance">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>批准后将下发至员工企微待发表，由员工在手机端一键确认发圈。</span>
        </div>
        <Modal
          open={Boolean(previewMomentAsset)}
          onOpenChange={(open) => {
            if (!open) setPreviewMomentAsset(null);
          }}
          title={previewMomentAsset?.title ?? '朋友圈配图预览'}
          footer={
            <div className="flex justify-end">
              <Button type="button" variant="primary" size="sm" onClick={() => setPreviewMomentAsset(null)}>
                关闭
              </Button>
            </div>
          }
        >
          {previewMomentAsset ? (
            <img
              src={previewMomentAsset.thumbUrl}
              alt={previewMomentAsset.title}
              width={640}
              height={480}
              className="max-h-[60vh] w-full rounded-md object-contain"
            />
          ) : null}
        </Modal>
        <div className="a2ui-reassurance">
          <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          <span>批准后将推送给对应员工在企微手机端确认发送，不会未经确认直接打扰客户。</span>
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

/** 3. 私域盲区与流失抗拒点复盘卡（wecom_feedback_digest：INSPECT_NAV 居中确认弹窗 + DIRECT_API 忽略） */
function WecomFeedbackDigestCardInner(
  props: WecomFeedbackDigestCardProps & { readonly readonlyMode?: boolean },
) {
  const [ignoredIds, setIgnoredIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  // 全部洞察处理完毕（单条或多条）自动收敛为简洁回执，并保留统计摘要
  const allResolved =
    props.items.length > 0 &&
    props.items.every((item) => item.status !== 'PENDING' || ignoredIds.has(item.insightId));
  if (allResolved) {
    const appliedCount = props.items.filter((i) => i.status === 'FEEDBACK_APPLIED').length;
    const ignoredCount = props.items.length - appliedCount;
    const summaryText =
      props.items.length === 1
        ? `${props.items[0]!.title} · ${appliedCount > 0 ? '已补充到话术库' : '已忽略'}`
        : `近 ${props.windowDays} 天客户常问复盘已处理完毕 · 已补充 ${appliedCount} 项、已忽略 ${ignoredCount} 项`;
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={appliedCount > 0 ? 'success' : 'neutral'}
        convergedSummary={<span>{summaryText}</span>}
      />
    );
  }

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`近 ${props.windowDays} 天客户常问与顾虑复盘`}
      headerExtra={<StatusBadge tone="blue">{props.items.length} 条发现</StatusBadge>}
    >
      <div className="flex flex-col gap-2">
        {props.items.length === 0 ? (
          <Text as="p" size="label" tone="muted">
            近 {props.windowDays} 天暂无新的未答上问题或客户顾虑。
          </Text>
        ) : (
          <div className="a2ui-intel-list">
            {props.items.map((item) => {
              const isIgnored = item.status === 'IGNORED' || ignoredIds.has(item.insightId);
              const isApplied = item.status === 'FEEDBACK_APPLIED';
              const canApplyThis =
                !props.readonlyMode &&
                props.canApplyFeedback &&
                (item.suggestedTarget !== 'KB_QA' || props.canApplyKb);
              return (
                <div key={item.insightId} className="a2ui-intel-row flex-row items-center justify-between">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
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
                          ? '未答上问题'
                          : item.kind === 'SIDEBAR_QA_CANDIDATE'
                            ? '常用好话术'
                            : '客户顾虑'}
                      </StatusBadge>
                      <Text size="label" weight="semibold" tone="default" truncate className="min-w-0">
                        {item.title}
                      </Text>
                      <Text size="label" tone="muted" mono className="shrink-0">问过 {item.hitCount} 次</Text>
                    </div>
                    {item.sampleQuote ? (
                      <Text as="p" size="label" tone="muted" truncate>
                        客户原声：{item.sampleQuote}
                      </Text>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isApplied ? (
                      <StatusBadge tone="green">已补充</StatusBadge>
                    ) : isIgnored ? (
                      <StatusBadge tone="gray">已忽略</StatusBadge>
                    ) : (
                      <>
                        {props.canApplyFeedback && !props.readonlyMode && (
                          <LiquidActionButton
                            label="忽略"
                            variant="secondary"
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
                          label="补充到话术库"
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


export function WecomWakeupConfirmCard(props: Parameters<typeof WecomWakeupConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_wakeup_confirm">
      <WecomWakeupConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function WecomMomentsConfirmCard(props: Parameters<typeof WecomMomentsConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_moments_confirm">
      <WecomMomentsConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function WecomFeedbackDigestCard(props: Parameters<typeof WecomFeedbackDigestCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_feedback_digest">
      <WecomFeedbackDigestCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
