import { createContext, useContext, useState } from 'react';
import {
  GEO_SYNDICATE_CHANNEL_LABELS,
  HITL_APPROVAL_STATUS_LABELS,
  type GeoMultiSyndicateCardProps,
  type GeoSyndicateChannel,
  type GeoSyndicatePublishMode,
} from '@lingshu/shared';
import { CheckCircle2, Image, ShieldAlert } from 'lucide-react';
import { InlineCallout } from '../banner.js';
import { Button } from '../button.js';
import { Checkbox } from '../checkbox.js';
import { SelectInput } from '../select.js';
import { StatusBadge } from '../tag.js';
import { Text } from '../primitives.js';
import { A2uiMeta } from './a2ui-card-chrome.js';
import { LiquidActionButton, LiquidSurfaceFrame } from './liquid-action-button.js';
import { A2uiCardNameProvider } from './a2ui-card-glyphs.js';

export const GeoVariantUpdates = createContext<Readonly<Record<string, Pick<
  import('@lingshu/shared').GeoSyndicateItemDto,
  'title' | 'summary' | 'bodyMarkdown' | 'complianceState' | 'updatedAt'
>>>>({});

const WEIGHT_TIER_LABELS: Readonly<Record<GeoMultiSyndicateCardProps['effectiveWeightTier'], string>> = {
  SUB_REALTIME: '按细分同行最新数据推荐',
  INDUSTRY_REALTIME: '按同行业最新数据推荐',
  PRIOR_FALLBACK: '按同行经验推荐',
};

const MEDIA_SOURCE_LABELS: Readonly<Record<string, string>> = {
  NONE: '纯文字',
  STORE_PHOTO: '门店实拍图',
  UPLOADED: '商家上传图',
  INFOCARD_AUTO: '精美配图卡',
  AI_GENERATED: 'AI 配图',
};

/** 933 一稿多态多渠道审批卡（lingshu.business，确认派发/全部存草稿/错峰排队均统一走 HITL_DECISION） */
function GeoMultiSyndicateCardInner({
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
            多平台发文章（{variants.length} 个平台）·{' '}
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
      title={`多平台发文章确认${storeName ? ` · ${storeName}` : ''}`}
      headerExtra={
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone="blue">{WEIGHT_TIER_LABELS[effectiveWeightTier]}</StatusBadge>
          <StatusBadge tone="gray">
            {totalChargedPoints > 0 ? `预计消耗 ${totalChargedPoints} 积分` : '本次免费'}
          </StatusBadge>
        </div>
      }
      footerActions={
        showDecisionButtons ? (
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <div className="flex items-center gap-2">
              <SelectInput
                aria-label="选择发布时间"
                value={scheduleOffsetHours}
                onValueChange={setScheduleOffsetHours}
                options={[
                  { value: '0', label: '马上全部发出' },
                  { value: '2', label: '2 小时后再发（防限流）' },
                  { value: '6', label: '6 小时后再发' },
                  { value: '24', label: '明天此时发' },
                ]}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LiquidActionButton
                label="暂不发布"
                variant="secondary"
                action={{
                  kind: 'HITL_DECISION',
                  approvalId,
                  decision: 'REJECTED',
                  idempotencyKey: `geo_multi_reject_${approvalId}`,
                }}
                onSuccess={() => setLocalResolved({ status: 'REJECTED', decidedAt: new Date().toISOString() })}
              />
              <LiquidActionButton
                label="全部先存草稿"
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
                  label="确认预约发布"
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
                  label={canPublishFormal ? `一键全部发布 (${activeVariants.length})` : `全部先存草稿 (${activeVariants.length})`}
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
            部分平台今日发文已接近安全上限，建议选择「2 小时后再发（防限流）」或「全部先存草稿」保护账号。
          </InlineCallout>
        ) : null}

        {hasBlocked ? (
          <InlineCallout tone="error">
            部分文章未通过内容安全检查或防限流保护，已自动取消勾选，点击「查看并修改」调整通过后即可发布。
          </InlineCallout>
        ) : null}

        <A2uiMeta items={[totalChargedPoints > 0 ? `预计消耗：${totalChargedPoints} 积分` : '本次免费']} />
        <div className="flex flex-col gap-2">
          {variants.map((v) => {
            const checked = selectedIds.includes(v.contentId);
            const blocked = v.complianceState !== 'PASS';
            return (
              <div key={v.contentId} className="a2ui-syn-row flex-col items-stretch">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Checkbox
                      checked={checked && !blocked}
                      disabled={blocked || !showDecisionButtons}
                      onCheckedChange={() => toggleSelect(v.contentId)}
                      label={<span className="text-body font-medium text-content">{v.channelLabel}</span>}
                    />
                    <StatusBadge tone={blocked ? 'red' : 'green'}>
                      {blocked ? (
                        <span className="inline-flex items-center gap-1">
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" /> 需修改
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> 内容安全已通过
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
                    {!v.slotOnline ? <StatusBadge tone="gray">电脑助手离线待发</StatusBadge> : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <LiquidActionButton
                      label="查看并修改"
                      variant="link"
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
                      aria-label={`${v.channelLabel}发布方式`}
                      value={modeByContent[v.contentId]}
                      onValueChange={(value) => setModeByContent(prev => ({
                        ...prev, [v.contentId]: value as GeoSyndicatePublishMode,
                      }))}
                      options={[
                        { value: v.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : 'AUTO_DRAFT', label: '先存草稿' },
                        ...(canPublishFormal ? [
                          { value: v.channel === 'WECHAT_MP' ? 'WECHAT_MASS_SEND' : 'AUTO_PUBLISH', label: '直接发布' },
                          { value: 'MANUAL_COPY_PACK', label: '自己复制去发' },
                        ] : []),
                      ]}
                    />
                    {modeByContent[v.contentId] !== 'MANUAL_COPY_PACK' && (
                      <Button variant="secondary" size="sm" aria-pressed={queue[v.contentId] ?? false}
                        onClick={() => setQueue(prev => ({ ...prev, [v.contentId]: !prev[v.contentId] }))}>
                        电脑离线时自动排队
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
            {failedChannels
              .map((f) => `${GEO_SYNDICATE_CHANNEL_LABELS[f.channel as GeoSyndicateChannel] ?? f.channel}(${f.reason})`)
              .join('、')}
          </InlineCallout>
        ) : null}
      </div>
    </LiquidSurfaceFrame>
  );
}


export function GeoMultiSyndicateCard(props: Parameters<typeof GeoMultiSyndicateCardInner>[0]) {
  return (
    <A2uiCardNameProvider name="geo_multi_syndicate">
      <GeoMultiSyndicateCardInner {...props} />
    </A2uiCardNameProvider>
  );
}
