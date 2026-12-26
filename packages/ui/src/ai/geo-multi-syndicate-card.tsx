import { createContext, useContext, useState } from 'react';
import {
  HITL_APPROVAL_STATUS_LABELS,
  type GeoMultiSyndicateCardProps,
  type GeoSyndicatePublishMode,
} from '@lingshu/shared';
import { CheckCircle2, Image, ShieldAlert } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { SelectInput } from '../select.js';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';

export const GeoVariantUpdates = createContext<Readonly<Record<string, Pick<
  import('@lingshu/shared').GeoSyndicateItemDto, 'title' | 'summary' | 'complianceState' | 'updatedAt'
>>>>({});

const WEIGHT_TIER_LABELS: Readonly<Record<GeoMultiSyndicateCardProps['effectiveWeightTier'], string>> = {
  SUB_REALTIME: '细分赛道实时信源推荐',
  INDUSTRY_REALTIME: '主行业实时信源推荐',
  PRIOR_FALLBACK: '行业先验权重推荐',
};

const MEDIA_SOURCE_LABELS: Readonly<Record<string, string>> = {
  NONE: '纯图文',
  STORE_PHOTO: '门店实拍图',
  UPLOADED: '商家上传图',
  INFOCARD_AUTO: '3:4 干货信息卡',
  AI_GENERATED: 'AI 配图',
};

/** 933 一稿多态多渠道审批卡（lingshu.business，确认派发/全部存草稿/错峰排队均统一走 HITL_DECISION） */
export function GeoMultiSyndicateCard({
  approvalId,
  batchGroupId,
  storeName,
  recommendationReason,
  effectiveWeightTier,
  totalChargedPoints,
  variants: original,
  failedChannels,
  canPublishFormal,
  canDecide,
  cannotDecideReason,
  resolvedState,
  readonlyMode = false,
}: GeoMultiSyndicateCardProps & { readonly readonlyMode?: boolean }) {
  const edits = useContext(GeoVariantUpdates);
  const variants = original.map(v => {
    const edit = edits[v.contentId];
    if (!edit?.updatedAt || edit.updatedAt < v.expectedUpdatedAt) return v;
    return { ...v, title: edit.title, summaryPreview: edit.summary, complianceState: edit.complianceState,
      complianceReasons: [], expectedUpdatedAt: edit.updatedAt };
  });
  const [queue, setQueue] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    variants.filter((v) => v.complianceState === 'PASS').map((v) => v.contentId),
  );
  const [modeByContent, setModeByContent] = useState<Record<string, GeoSyndicatePublishMode>>(() => {
    const init: Record<string, GeoSyndicatePublishMode> = {};
    for (const v of variants) {
      init[v.contentId] = !canPublishFormal ? (v.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : 'AUTO_DRAFT') : v.publishMode;
    }
    return init;
  });
  const [scheduleOffsetHours, setScheduleOffsetHours] = useState<string>('0');
  const [localResolved, setLocalResolved] = useState(resolvedState ?? null);

  const effectiveResolved = resolvedState ?? localResolved;
  if (effectiveResolved) {
    const isApproved =
      effectiveResolved.status === 'APPROVED' || effectiveResolved.status === 'APPROVED_WITH_EDITS';
    return (
      <LiquidSurfaceFrame
        state="converged"
        convergedTone={isApproved ? 'success' : 'neutral'}
        convergedSummary={
          <span>
            一稿多态多渠道分发（{variants.length} 渠道）·{' '}
            {HITL_APPROVAL_STATUS_LABELS[effectiveResolved.status] ?? '已处理'}
          </span>
        }
      />
    );
  }

  const showDecisionButtons = canDecide && !readonlyMode;
  const activeVariants = variants.filter((v) => selectedIds.includes(v.contentId) && v.complianceState === 'PASS');
  const hasOverLimit = activeVariants.some((v) => v.overDailyLimit);
  const hasBlocked = variants.some((v) => v.complianceState !== 'PASS');

  const buildEditedItems = (overrideMode?: 'AUTO_DRAFT', delayHours = 0) => {
    const scheduleAt =
      delayHours > 0 ? new Date(Date.now() + delayHours * 3600_000).toISOString() : undefined;
    return activeVariants.map((v) => ({
      contentId: v.contentId,
      publishMode: overrideMode ? (v.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : overrideMode)
        : modeByContent[v.contentId] ?? v.publishMode,
      ...(v.slotId ? { targetSlotId: v.slotId } : {}),
      ...(scheduleAt && modeByContent[v.contentId] !== 'MANUAL_COPY_PACK' ? { scheduleAt } : {}),
      allowOfflineQueue: queue[v.contentId] ?? false,
    }));
  };

  const toggleSelect = (contentId: string) => {
    setSelectedIds((prev) =>
      prev.includes(contentId) ? prev.filter((id) => id !== contentId) : [...prev, contentId],
    );
  };

  return (
    <LiquidSurfaceFrame
      state="interactive"
      title={`一稿多态分发审批${storeName ? ` · ${storeName}` : ''}`}
      headerExtra={
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone="blue">{WEIGHT_TIER_LABELS[effectiveWeightTier]}</StatusBadge>
          <StatusBadge tone="gray">本次消耗 {totalChargedPoints} 能量点</StatusBadge>
        </div>
      }
      footerActions={
        showDecisionButtons ? (
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <SelectInput
                aria-label="错峰排期延迟"
                value={scheduleOffsetHours}
                onValueChange={setScheduleOffsetHours}
                options={[
                  { value: '0', label: '立即执行' },
                  { value: '2', label: '错峰 2 小时后' },
                  { value: '6', label: '错峰 6 小时后' },
                  { value: '24', label: '错峰明日此时' },
                ]}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LiquidActionButton
                label="拒绝"
                variant="ghost"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `geo_multi_reject_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() })}
              />
              <LiquidActionButton
                label="全部存草稿"
                variant="secondary"
                disabled={activeVariants.length === 0}
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'APPROVED_WITH_EDITS',
                  editedArgs: { batchGroupId, items: buildEditedItems('AUTO_DRAFT', 0) },
                  idempotencyKey: `geo_multi_draft_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved({ status: 'APPROVED_WITH_EDITS', decidedAt: new Date().toISOString() })}
              />
              {Number(scheduleOffsetHours) > 0 ? (
                <LiquidActionButton
                  label="确认错峰排队"
                  variant="primary"
                  disabled={activeVariants.length === 0}
                  action={{
                    kind: 'HITL_DECISION',
                    approvalId,
                    decision: 'APPROVED_WITH_EDITS',
                    editedArgs: { batchGroupId, items: buildEditedItems(undefined, Number(scheduleOffsetHours)) },
                    idempotencyKey: `geo_multi_sched_${approvalId}_${scheduleOffsetHours}`,
                  }}
                  onSuccess={() =>
                    setLocalResolved({ status: 'APPROVED_WITH_EDITS', decidedAt: new Date().toISOString() })
                  }
                />
              ) : (
                <LiquidActionButton
                  label={canPublishFormal ? `确认派发 (${activeVariants.length})` : `确认存草稿 (${activeVariants.length})`}
                  variant="primary"
                  disabled={activeVariants.length === 0}
                  action={{
                    kind: 'HITL_DECISION',
                    approvalId,
                    decision: 'APPROVED_WITH_EDITS',
                    editedArgs: {
                      batchGroupId,
                      items: buildEditedItems(canPublishFormal ? undefined : 'AUTO_DRAFT', 0),
                    },
                    idempotencyKey: `geo_multi_approve_${approvalId}`,
                  }}
                  onSuccess={() => setLocalResolved({ status: 'APPROVED', decidedAt: new Date().toISOString() })}
                />
              )}
            </div>
          </div>
        ) : cannotDecideReason ? (
          <InlineCallout tone="warn">{cannotDecideReason}</InlineCallout>
        ) : null
      }
    >
      <div className="flex flex-col gap-3">
        <Text size="label" tone="muted">
          {recommendationReason}
        </Text>

        {hasOverLimit ? (
          <InlineCallout tone="warn">
            部分渠道槽位已接近今日安全发布上限，建议改选「错峰排队」或「全部存草稿」以保护账号权重。
          </InlineCallout>
        ) : null}

        {hasBlocked ? (
          <InlineCallout tone="error">
            部分渠道变体触发行业合规或反导流拦截，已自动取消勾选，点击「精修」处理后方可派发。
          </InlineCallout>
        ) : null}

        <div className="flex flex-col divide-y divide-hairline rounded-lg border border-hairline">
          {variants.map((v) => {
            const checked = selectedIds.includes(v.contentId);
            const blocked = v.complianceState !== 'PASS';
            return (
              <div key={v.contentId} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Button
                      size="sm"
                      variant={checked && !blocked ? 'primary' : 'secondary'}
                      aria-pressed={checked && !blocked}
                      disabled={blocked || !showDecisionButtons}
                      onClick={() => toggleSelect(v.contentId)}
                    >
                      {v.channelLabel}
                    </Button>
                    <StatusBadge tone={blocked ? 'red' : 'green'}>
                      {blocked ? (
                        <span className="inline-flex items-center gap-1">
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" /> 合规拦截
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> 合规通过
                        </span>
                      )}
                    </StatusBadge>
                    {v.mediaCount > 0 ? (
                      <StatusBadge tone="blue">
                        <span className="inline-flex items-center gap-1">
                          <Image className="h-3 w-3" aria-hidden="true" />{' '}
                          {MEDIA_SOURCE_LABELS[v.mediaSource] ?? v.mediaSource} × {v.mediaCount}
                        </span>
                      </StatusBadge>
                    ) : null}
                    {v.overDailyLimit ? (
                      <StatusBadge tone="orange">
                        今日 {v.todayPublishedCount}/{v.dailySoftLimit}
                      </StatusBadge>
                    ) : null}
                    {!v.slotOnline ? <StatusBadge tone="gray">离线待领</StatusBadge> : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <LiquidActionButton
                      label="精修"
                      variant="ghost"
                      size="sm"
                      action={{
                        kind: 'INSPECT_NAV',
                        target: { modalKind: 'geo_variant_editor', refId: v.contentId },
                      }}
                    />
                  </div>
                </div>
                {showDecisionButtons && !blocked && checked && v.channel !== 'MANUAL_PACK' ? (
                  <div className="flex flex-wrap gap-2">
                    <SelectInput
                      aria-label={`${v.channelLabel}派发方式`}
                      value={modeByContent[v.contentId]}
                      onValueChange={(value) => setModeByContent(prev => ({
                        ...prev, [v.contentId]: value as GeoSyndicatePublishMode,
                      }))}
                      options={[
                        { value: v.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : 'AUTO_DRAFT', label: '存草稿' },
                        ...(canPublishFormal ? [
                          { value: v.channel === 'WECHAT_MP' ? 'WECHAT_MASS_SEND' : 'AUTO_PUBLISH', label: '正式发布' },
                          { value: 'MANUAL_COPY_PACK', label: '仅复制' },
                        ] : []),
                      ]}
                    />
                    {modeByContent[v.contentId] !== 'MANUAL_COPY_PACK' && (
                      <Button variant="secondary" size="sm" aria-pressed={queue[v.contentId] ?? false}
                        onClick={() => setQueue(prev => ({ ...prev, [v.contentId]: !prev[v.contentId] }))}>
                        离线时排队
                      </Button>
                    )}
                  </div>
                ) : null}
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Text size="body" className="truncate font-medium">
                    {v.title}
                  </Text>
                  <Text size="label" tone="muted" className="line-clamp-2">
                    {v.summaryPreview}
                  </Text>
                  {blocked && v.complianceReasons.length > 0 ? (
                    <Text size="label" tone="danger">
                      {v.complianceReasons.join('；')}
                    </Text>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {failedChannels.length > 0 ? (
          <InlineCallout tone="warn">
            有 {failedChannels.length} 个渠道生成异常（未扣费），可稍后单独补跑：
            {failedChannels.map((f) => `${f.channel}(${f.reason})`).join('、')}
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}
