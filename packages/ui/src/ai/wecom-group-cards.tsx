import { useState } from 'react';
import {
  HITL_APPROVAL_STATUS_LABELS,
  type HitlApprovalResolvedState,
  type WecomGroupBroadcastConfirmCardProps,
  type WecomGroupCodeConfirmCardProps,
} from '@lingshu/shared';
import { ShieldCheck } from 'lucide-react';
import { Button } from '../button.js';
import { Modal } from '../dialog.js';
import { Textarea } from '../textarea.js';
import { Text } from '../primitives.js';
import { StatusBadge } from '../tag.js';
import { A2uiFacts, A2uiStats } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

const GROUP_SOURCE_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  DOUYIN: '抖音',
  XHS: '小红书',
  GEO_PAGE: '官方门店名片',
  OFFLINE: '线下门店物料',
  WECOM_PRIVATE: '私域自然流量',
};

function formatGroupSourceChannel(code: string): string {
  return GROUP_SOURCE_CHANNEL_LABELS[code] ?? code;
}

function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : '操作失败，请重试';
}

/** 1. 客户群活码 L2 审批确认卡（wecom_group_code_confirm，HITL_DECISION 收敛 + INSPECT_NAV 海报） */
function WecomGroupCodeConfirmCardInner(
  props: WecomGroupCodeConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const resolved = props.resolvedState ?? localResolved;

  if (resolved) {
    const ok = resolved.status === 'APPROVED' || resolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={ok ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            客户群活码「{props.name}」· {HITL_APPROVAL_STATUS_LABELS[resolved.status] ?? '已处理'}
          </span>
        }
        convergedAction={
          ok && props.createdQrUrl ? (
            <LiquidActionButton
              label="查看活码海报"
              variant="link"
              action={{
                kind: 'INSPECT_NAV',
                target: {
                  modalKind: 'wecom_group_code_poster',
                  refId: props.createdEntryId ?? props.approvalId,
                },
              }}
            />
          ) : undefined
        }
      >
        {null}
      </LiquidSurfaceFrame>
    );
  }

  const footerActions =
    props.canDecide && !props.readonlyMode ? (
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
            setErrorMsg(null);
            setLocalResolved({ status: 'REJECTED' });
          }}
          onError={(err) => setErrorMsg(formatErrorMessage(err))}
        />
        <LiquidActionButton
          label="确认创建活码"
          variant="primary"
          action={{
            kind: 'HITL_DECISION',
            approvalId: props.approvalId,
            decision: 'APPROVED',
            idempotencyKey: `hitl:${props.approvalId}:approve`,
          }}
          onSuccess={() => {
            setErrorMsg(null);
            setLocalResolved({ status: 'APPROVED' });
          }}
          onError={(err) => setErrorMsg(formatErrorMessage(err))}
        />
      </>
    ) : undefined;

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`创建企微客户群活码「${props.name}」`}
      headerExtra={<StatusBadge tone="blue">{props.groupNames.length} 个群 · 本次免费</StatusBadge>}
      footerActions={footerActions}
    >
      <div className="flex flex-col gap-2.5">

        <A2uiFacts
          rows={[
            ['归属门店', props.storeName],
            ['投放渠道', formatGroupSourceChannel(props.sourceChannel)],
            ['满员自动建新群', props.autoCreateRoom ? `开启（${props.roomBaseName || '自动命名'}）` : '关闭'],
          ]}
        />

        <div className="flex flex-wrap gap-1.5">
          {props.groupNames.map((gName, idx) => (
            <StatusBadge key={`${gName}-${idx}`} tone="gray">
              {gName}
            </StatusBadge>
          ))}
        </div>

        {errorMsg && (
          <div role="alert" aria-live="polite">
            <Text as="p" size="label" tone="danger">
              {errorMsg}
            </Text>
          </div>
        )}

        {!props.canDecide && (
          <Text as="p" size="label" tone="muted">
            {props.cannotDecideReason ?? '当前角色无权审批客户群活码，请联系企业管理员或店长处理。'}
          </Text>
        )}
      </div>
    </LiquidSurfaceFrame>
  );
}

/** 2. 客户群精准合规群发 L2 审批确认卡（wecom_group_broadcast_confirm，支持行内仅改 contentText） */
function WecomGroupBroadcastConfirmCardInner(
  props: WecomGroupBroadcastConfirmCardProps & { readonly readonlyMode?: boolean },
) {
  const [localResolved, setLocalResolved] = useState<HitlApprovalResolvedState | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(props.contentText);
  const [savedText, setSavedText] = useState(props.contentText);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewAsset, setPreviewAsset] = useState<{
    readonly title: string;
    readonly thumbUrl: string;
  } | null>(null);
  const resolved = props.resolvedState ?? localResolved;

  if (resolved) {
    const ok = resolved.status === 'APPROVED' || resolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={ok ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            客户群精准群发「{props.title}」（{props.targetGroupCount} 个群）·{' '}
            {HITL_APPROVAL_STATUS_LABELS[resolved.status] ?? '已处理'}
          </span>
        }
        convergedAction={
          ok && props.deepLinkPath ? (
            <LiquidActionButton
              label="查看发送回执"
              variant="link"
              action={{
                kind: 'INSPECT_NAV',
                target: { routePath: props.deepLinkPath },
              }}
            />
          ) : undefined
        }
      >
        {null}
      </LiquidSurfaceFrame>
    );
  }

  const trimmedSaved = savedText.trim();
  const trimmedDraft = draftText.trim();
  const isEdited = trimmedSaved.length > 0 && trimmedSaved !== props.contentText.trim();

  // 严格遵守单卡单态单操作栏：编辑态下隐藏并锁定外层审批动作，仅保留「取消修改 / 保存微调」
  const footerActions =
    props.canDecide && !props.readonlyMode ? (
      editing ? (
        <>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setDraftText(savedText);
              setEditing(false);
            }}
          >
            取消修改
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={trimmedDraft.length === 0}
            onClick={() => {
              setSavedText(trimmedDraft);
              setDraftText(trimmedDraft);
              setEditing(false);
            }}
          >
            保存微调
          </Button>
        </>
      ) : (
        <>
          <Button
            variant="link"
            size="sm"
            className="mr-auto"
            onClick={() => {
              setDraftText(savedText);
              setEditing(true);
            }}
          >
            行内改稿
          </Button>
          <LiquidActionButton
            label="取消群发"
            variant="secondary"
            action={{
              kind: 'HITL_DECISION',
              approvalId: props.approvalId,
              decision: 'REJECTED',
              idempotencyKey: `hitl:${props.approvalId}:reject`,
            }}
            onSuccess={() => {
              setErrorMsg(null);
              setLocalResolved({ status: 'REJECTED' });
            }}
            onError={(err) => setErrorMsg(formatErrorMessage(err))}
          />
          <LiquidActionButton
            label={isEdited ? '保存改稿并下发群主' : '批准下发群主确认'}
            variant="primary"
            disabled={trimmedSaved.length === 0}
            action={{
              kind: 'HITL_DECISION',
              approvalId: props.approvalId,
              decision: isEdited ? 'APPROVED_WITH_EDITS' : 'APPROVED',
              idempotencyKey: `hitl:${props.approvalId}:${isEdited ? 'approve_edit' : 'approve'}`,
              ...(isEdited
                ? { editedArgs: { broadcastId: props.broadcastId, contentText: trimmedSaved } }
                : {}),
            }}
            onSuccess={() => {
              setErrorMsg(null);
              setEditing(false);
              setLocalResolved({ status: isEdited ? 'APPROVED_WITH_EDITS' : 'APPROVED' });
            }}
            onError={(err) => setErrorMsg(formatErrorMessage(err))}
          />
        </>
      )
    ) : undefined;

  return (
    <>
      <LiquidSurfaceFrame
        state="interactive"
        title={props.title}
        headerExtra={
          <>
            <StatusBadge tone="blue">
              {props.targetGroupCount} 群 / {props.ownerCount} 群主
            </StatusBadge>
            <StatusBadge tone="green">{props.complianceSummary ?? '合规通过'}</StatusBadge>
          </>
        }
        footerActions={footerActions}
      >
        <div className="flex flex-col gap-2.5">

          <A2uiStats
            items={[
              { label: '目标群聊', value: `${props.targetGroupCount} 个（${props.ownerCount} 位群主）` },
              { label: '自动跳过', value: props.skippedDailyLimitCount > 0 ? `已自动避开今日已触达 ${props.skippedDailyLimitCount} 个群` : '无' },
              { label: '发送后月配额', value: `剩余 ${props.quotaRemainingAfter} 次` },
            ]}
          />

          <div className="flex flex-wrap gap-1.5">
            {props.targetGroupNames.slice(0, 6).map((gName, idx) => (
              <StatusBadge key={`${gName}-${idx}`} tone="gray">
                {gName}
              </StatusBadge>
            ))}
            {props.targetGroupNames.length > 6 && (
              <StatusBadge tone="gray">+{props.targetGroupNames.length - 6} 群</StatusBadge>
            )}
          </div>

          {editing ? (
            <Textarea
              name="broadcastContentText"
              value={draftText}
              onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDraftText(e.target.value)}
              rows={4}
              aria-label="客户群群发正文"
              placeholder="请输入合规的客户群群发正文…"
            />
          ) : (
            <div className="rounded-md border border-hairline bg-canvas p-2.5">
              <Text as="p" size="label" tone="default" className="whitespace-pre-wrap break-words">
                {savedText}
              </Text>
            </div>
          )}

          {props.assets.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {props.assets.map((asset) =>
                asset.thumbUrl ? (
                  <Button
                    key={asset.assetId}
                    variant="secondary"
                    size="sm"
                    onClick={() => setPreviewAsset({ title: asset.title, thumbUrl: asset.thumbUrl! })}
                    aria-label={`预览附件 ${asset.title}`}
                  >
                    <img
                      src={asset.thumbUrl}
                      alt={asset.title}
                      width={24}
                      height={24}
                      className="h-6 w-6 rounded-xs object-cover"
                      loading="lazy"
                    />
                    <Text size="label" tone="muted" truncate className="max-w-[140px]">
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
            <span>批准后将推送给对应群主在企微手机端一键确认发出，不会未经确认直接群发。</span>
          </div>

          {errorMsg && (
            <div role="alert" aria-live="polite">
              <Text as="p" size="label" tone="danger">
                {errorMsg}
              </Text>
            </div>
          )}

          {!props.canDecide && (
            <Text as="p" size="label" tone="muted">
              {props.cannotDecideReason ?? '当前角色无权审批客户群群发，请联系企业管理员或店长处理。'}
            </Text>
          )}
        </div>
      </LiquidSurfaceFrame>

      <Modal
        open={Boolean(previewAsset)}
        onOpenChange={(open) => {
          if (!open) setPreviewAsset(null);
        }}
        title={previewAsset?.title ?? '实拍附件预览'}
        footer={
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => setPreviewAsset(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {previewAsset && (
          <img
            src={previewAsset.thumbUrl}
            alt={previewAsset.title}
            width={640}
            height={480}
            className="max-h-[60vh] w-full rounded-md object-contain"
          />
        )}
      </Modal>
    </>
  );
}


export function WecomGroupCodeConfirmCard(props: Parameters<typeof WecomGroupCodeConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_group_code_confirm">
      <WecomGroupCodeConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}


export function WecomGroupBroadcastConfirmCard(props: Parameters<typeof WecomGroupBroadcastConfirmCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="wecom_group_broadcast_confirm">
      <WecomGroupBroadcastConfirmCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
