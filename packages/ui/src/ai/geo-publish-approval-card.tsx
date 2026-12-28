import { useContext, useState } from 'react';
import {
  GEO_SYNDICATE_CHANNEL_LABELS, isSafeExternalHttpUrl,
  type GeoPublishApprovalCardProps,
} from '@lingshu/shared';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { FormField, TextInput } from '../form-field.js';
import { Textarea } from '../textarea.js';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';
import { A2uiLetter, A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';
import { GeoVariantUpdates } from './geo-multi-syndicate-card.js';

export interface GeoPublishApprovalCardComponentProps extends GeoPublishApprovalCardProps {
  readonly readonlyMode?: boolean;
}

const RESOLVED_LABELS: Readonly<Record<string, string>> = {
  APPROVED: '已确认正式发布',
  APPROVED_WITH_EDITS: '已提交修改稿，等待执行回执',
  REJECTED: '已取消本次发布',
  SUCCEEDED: '已发布完成',
  FAILED: '发布失败，可重新发起',
  CANCELLED: '已取消本次发布',
  EXPIRED: '审批已过期',
};

/**
 * 对话流 A2UI 业务卡：高权重平台分发（知乎/百家号/公众号一键群发/人工发布包）审批与扫码恢复卡
 * 严格收口 4 类动作：LOCAL_UI / HITL_DECISION / DIRECT_API / AGENT_CONTINUE，零直调 fetch
 */
function GeoPublishApprovalCardInner({
  contentId,
  channel,
  title,
  summaryPreview,expectedUpdatedAt,bodyMarkdown,
  softAttributionCode,
  compliancePassed,
  remainingMassSendQuota,
  approvalId,
  executionId,
  verifyQrImageUrl,
  canDecide,
  resolvedState = 'PENDING',
  readonlyMode = false,
}: GeoPublishApprovalCardComponentProps) {
  const [localResult, setLocalResult] = useState<{ source: string; id: string; value: string } | null>(null);
  // 仅在等待同一发布任务的服务端回写期间展示本地操作结果。
  const resultId = JSON.stringify([contentId, approvalId, executionId]);
  const setLocalResolved = (value: string) => setLocalResult({ source: resolvedState, id: resultId, value });
  const [draftTitle, setDraftTitle] = useState(title);
  const [draftSummary, setDraftSummary] = useState(bodyMarkdown??summaryPreview);
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  // 展示编辑框不改变审批语义，只有内容发生变化时才提交修改稿。
  const editing = draftTitle !== title || draftSummary !== (bodyMarkdown ?? summaryPreview);
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [copiedNotice, setCopiedNotice] = useState(false);
  const [backlinkUrl, setBacklinkUrl] = useState('');
  const effectiveState = localResult?.source === resolvedState && localResult.id === resultId
    ? localResult.value : resolvedState;
  const channelLabel = GEO_SYNDICATE_CHANNEL_LABELS[channel] ?? '分发渠道';
  const isWechat = channel === 'WECHAT_MP';
  const isManualPack = channel === 'MANUAL_PACK';

  if (
    effectiveState !== 'PENDING' &&
    effectiveState !== 'NEED_HUMAN' &&
    effectiveState !== 'FAILED'
  ) {
    const isSuccess =
      effectiveState === 'APPROVED' ||
      effectiveState === 'APPROVED_WITH_EDITS' ||
      effectiveState === 'SUCCEEDED' ||
      effectiveState === 'DRAFT_SAVED' ||
      effectiveState === 'BACKLINK_SAVED';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isSuccess ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            {channelLabel} ·「{draftTitle}」· {RESOLVED_LABELS[effectiveState] ?? '已处理'}
          </span>
        }
      />
    );
  }

  // 接管、重试和回填同样会改变外部执行状态，只读或无权限时只显示任务信息。
  const operable = canDecide && !readonlyMode;
  const showDecision = effectiveState === 'PENDING' && operable;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={draftTitle}
      headerExtra={effectiveState === 'FAILED' ? <StatusBadge tone="red">发布失败</StatusBadge>
        : effectiveState === 'NEED_HUMAN' ? <StatusBadge tone="orange">需扫码验证</StatusBadge> : undefined}
      footerActions={
        <>
          <LiquidActionButton
            label="打开看全文和配图"
            variant="link"
            className="mr-auto"
            action={{
              kind: 'INSPECT_NAV',
              target: { modalKind: 'geo_variant_editor', refId: contentId },
            }}
          />
          {showDecision ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => setInlineEditOpen((prev) => !prev)}
            >
              {inlineEditOpen ? '收起微调' : '微调内容'}
            </Button>
          ) : null}
          {isManualPack ? (
            <LiquidActionButton
              label={copiedNotice ? '已复制全文' : '复制全文'}
              variant="secondary"
              action={{
                kind: 'LOCAL_UI',
                op: 'copy',
                payload: `${draftTitle}\n\n${draftSummary}${softAttributionCode ? `\n\n进店暗号：${softAttributionCode}` : ''}`,
              }}
              onSuccess={() => setCopiedNotice(true)}
            />
          ) : null}
          {showDecision && isManualPack && isSafeExternalHttpUrl(backlinkUrl.trim()) ? (
            <LiquidActionButton
              label="提交已发布链接"
              variant="primary"
              action={{
                kind: 'DIRECT_API',
                handlerKey: 'geo.submit_backlink',
                payload: { contentId, publishedUrl: backlinkUrl.trim() },
                idempotencyKey: `geo_backlink_${contentId}`,
              }}
              onSuccess={() => setLocalResolved('SUCCEEDED')}
            />
          ) : null}
          {operable && effectiveState === 'NEED_HUMAN' && executionId ? (
            <>
              <LiquidActionButton
                label="取消发布"
                variant="secondary"
                action={{
                  kind: 'AGENT_CONTINUE',
                  actionName: 'geo.cancel_publish',
                  readableIntent: `请取消「${draftTitle}」当前的扫码验证与发布任务`,
                }}
                onSuccess={() => setLocalResolved('REJECTED')}
              />
              <LiquidActionButton
                label="刷新二维码"
                variant="primary"
                action={{
                  kind: 'DIRECT_API',
                  handlerKey: 'desktop.refresh_verify_media',
                  payload: { executionId },
                  idempotencyKey: `refresh_qr_${executionId}_${refreshSeq}`,
                }}
                onSuccess={() => setRefreshSeq((n) => n + 1)}
              />
            </>
          ) : null}
          {operable && effectiveState === 'FAILED' ? (
            <LiquidActionButton
              label="重新发起"
              variant="primary"
              action={{
                kind: 'AGENT_CONTINUE',
                actionName: 'geo.retry_publish',
                readableIntent: `请重新发起「${draftTitle}」的 ${channelLabel} 发布任务`,
              }}
            />
          ) : null}
          {showDecision && !isManualPack ? (
            <>
              <LiquidActionButton
                label="取消"
                variant="secondary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `geo_pub_reject_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved('REJECTED')}
              />
              {isWechat ? (
                <LiquidActionButton
                  label="仅存草稿"
                  variant="secondary"
                  disabled={!compliancePassed || !draftTitle.trim() || !draftSummary.trim()}
                  action={{
                    kind: 'HITL_DECISION',
                    approvalId,
                    decision: 'APPROVED_WITH_EDITS',
                    editedArgs: {
                      contentId,expectedUpdatedAt,publishMode: 'WECHAT_DRAFT_ONLY',
                      title: draftTitle,
                      summary: draftSummary,
                    },
                    idempotencyKey: `geo_pub_draft_${approvalId}`,
                  }}
                  onSuccess={() => setLocalResolved('APPROVED_WITH_EDITS')}
                />
              ) : null}
              <LiquidActionButton
                label={isWechat ? '确认正式群发' : '确认发布'}
                variant="primary"
                disabled={!compliancePassed || !draftTitle.trim() || !draftSummary.trim()}
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: editing ? 'APPROVED_WITH_EDITS' : 'APPROVED',
                  ...(editing ? { editedArgs: { contentId,expectedUpdatedAt,title: draftTitle, summary: draftSummary } } : {}),
                  idempotencyKey: `geo_pub_approve_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved(editing ? 'APPROVED_WITH_EDITS' : 'APPROVED')}
              />
            </>
          ) : null}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <A2uiMeta
            items={[
              `${channelLabel}发文章确认`,
              softAttributionCode ? `进店暗号：${softAttributionCode}` : '',
            ]}
          />
          <StatusBadge tone={compliancePassed ? 'green' : 'red'}>
            {compliancePassed ? '内容安全已通过' : '需修改后再发'}
          </StatusBadge>
        </div>

        {isWechat ? (
          <InlineCallout tone="warn">
            正式群发不可撤回，将消耗公众号群发次数（
            {remainingMassSendQuota === null || remainingMassSendQuota === undefined ? (
              '今日剩余次数以微信后台实扣为准'
            ) : (
              <>
                今日预计剩余 <span className="tabular-nums">{remainingMassSendQuota}</span> 次
              </>
            )}
            ）。
          </InlineCallout>
        ) : null}

        {showDecision && inlineEditOpen ? (
          <form className="flex flex-col gap-2" onSubmit={(e) => e.preventDefault()}>
            <FormField label="文章标题" id={`geo-title-${approvalId}`}>
              {(field) => (
                <TextInput
                  {...field}
                  name="draftTitle"
                  autoComplete="off"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                />
              )}
            </FormField>
            <FormField label={bodyMarkdown ? '文章正文' : '文章摘要'} id={`geo-summary-${approvalId}`}>
              {(field) => (
                <Textarea
                  {...field}
                  name="draftSummary"
                  autoComplete="off"
                  rows={3}
                  value={draftSummary}
                  onChange={(e) => setDraftSummary(e.target.value)}
                />
              )}
            </FormField>
          </form>
        ) : (
          <A2uiLetter>{draftSummary}</A2uiLetter>
        )}

        {isManualPack && showDecision ? (
          <form className="flex flex-col gap-2" onSubmit={(e) => e.preventDefault()}>
            <FormField
              label="回填外部发布链接"
              id={`geo-backlink-${contentId}`}
              description="在目标平台手动发布后粘贴文章链接，系统将自动追踪收录与线索效果。"
            >
              {(field) => (
                <TextInput
                  {...field}
                  name="publishedUrl"
                  type="url"
                  autoComplete="url"
                  placeholder="https://…"
                  value={backlinkUrl}
                  onChange={(e) => setBacklinkUrl(e.target.value)}
                />
              )}
            </FormField>
          </form>
        ) : null}

        {softAttributionCode ? (
          <Text size="label" tone="muted">
            已绑定进店暗号：{softAttributionCode}
          </Text>
        ) : null}

        {effectiveState === 'NEED_HUMAN' ? (
          <div className="flex flex-col gap-2 border-t border-hairline pt-2">
            <Text size="label" tone="warning">
              微信官方要求管理员扫码验证，请使用绑定微信扫描下方短效二维码完成群发：
            </Text>
            {operable && verifyQrImageUrl ? (
              <img
                src={verifyQrImageUrl}
                alt="微信管理员验证二维码"
                width={180}
                height={180}
                className="h-[180px] w-[180px] border border-hairline"
              />
            ) : (
              <Text size="label" tone="muted">
                {operable ? '正在获取短效验证二维码，如超时可点击下方「刷新二维码」。' : '当前为只读状态，请由有权限的成员完成验证。'}
              </Text>
            )}
          </div>
        ) : null}

        {!canDecide && effectiveState === 'PENDING' ? (
          <Text size="label" tone="muted">
            当前角色仅支持起草稿件，请联系店长或企业主理人确认发布。
          </Text>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function GeoPublishApprovalCard(props: Parameters<typeof GeoPublishApprovalCardInner>[0]) {
  // 消费 GeoVariantUpdates Context：统一审稿窗保存后同步刷新标题、正文、安全态与 expectedUpdatedAt，并重置行内草稿（F-03 / N-01）
  const edits = useContext(GeoVariantUpdates);
  const edit = edits[props.contentId];
  const hasNewerEdit = Boolean(
    edit?.updatedAt && (!props.expectedUpdatedAt || edit.updatedAt >= props.expectedUpdatedAt),
  );
  const mergedProps: GeoPublishApprovalCardComponentProps = hasNewerEdit
    ? {
        ...props,
        title: edit!.title,
        summaryPreview: edit!.summary,
        bodyMarkdown: edit!.bodyMarkdown ?? edit!.summary,
        compliancePassed: edit!.complianceState === 'PASS',
        expectedUpdatedAt: edit!.updatedAt,
      }
    : props;

  return (
    <A2uiCardNameProvider name="geo_publish_approval_card">
      <GeoPublishApprovalCardInner
        key={JSON.stringify([mergedProps.contentId, mergedProps.approvalId, mergedProps.expectedUpdatedAt])}
        {...mergedProps}
      />
    </A2uiCardNameProvider>
  );
}
