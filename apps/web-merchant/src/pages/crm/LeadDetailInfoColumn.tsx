import type { LeadDetailDto } from '@lingshu/shared';
import { Button, Heading, InlineCallout, StatusBadge, Surface, Text, toast } from '@lingshu/ui';
import { Copy, Eye, RefreshCw, Sparkles } from 'lucide-react';
import { CommentSoftAttributionBanner } from './CommentSoftAttributionBanner';
import { LeadDetailTimeline } from './LeadDetailTimeline';
import { formatYuan } from './lead-ui-helpers';

export interface LeadDetailInfoColumnProps {
  readonly detail: LeadDetailDto;
  readonly revealedPhone: string | null;
  readonly revealing: boolean;
  readonly handoffBusy: boolean;
  readonly canFollow: boolean;
  readonly canHandoff: boolean;
  readonly showStore: boolean;
  readonly onRevealPhone: () => void;
  readonly onDispatchHandoff: () => void;
  readonly onMergedAttribution: () => void;
  readonly onCloseModal: () => void;
}

export function LeadDetailInfoColumn({
  detail,
  revealedPhone,
  revealing,
  handoffBusy,
  canFollow,
  canHandoff,
  showStore,
  onRevealPhone,
  onDispatchHandoff,
  onMergedAttribution,
  onCloseModal,
}: LeadDetailInfoColumnProps) {
  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`已复制${label}`);
    } catch {
      toast.error('复制失败，请手动选中复制');
    }
  }

  return (
    <div className="space-y-4">
      {detail.handoffState === 'DEGRADED' && detail.handoffDegradedReason ? (
        <InlineCallout tone="warn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="label">{detail.handoffDegradedReason}</Text>
            {canHandoff ? (
              <Button size="sm" variant="primary" loading={handoffBusy} onClick={onDispatchHandoff}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                重新派发
              </Button>
            ) : null}
          </div>
        </InlineCallout>
      ) : null}

      <CommentSoftAttributionBanner
        leadId={detail.id}
        customerName={detail.customerName}
        canFollow={canFollow}
        onMerged={onMergedAttribution}
      />

      <Surface tone="plain" border="hairline" radius="md" padding="md" className="space-y-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Text size="label" tone="muted" as="div">联系方式</Text>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <Text size="body" mono>
                {revealedPhone ?? detail.phoneMasked ?? detail.contactNote ?? '未填写'}
              </Text>
              {detail.hasPhone && !revealedPhone ? (
                <Button variant="text" size="sm" loading={revealing} onClick={onRevealPhone}>
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  查看明文
                </Button>
              ) : null}
              {revealedPhone ? (
                <Button variant="text" size="sm" onClick={() => void copyText(revealedPhone, '手机号')}>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  复制号码
                </Button>
              ) : null}
            </div>
          </div>
          <div>
            <Text size="label" tone="muted" as="div">成交汇总</Text>
            <Text size="body" mono as="div" className="mt-1">
              {detail.status === 'WON'
                ? `${formatYuan(detail.dealAmountCents)}（${detail.dealCount} 笔）`
                : '暂未成交'}
            </Text>
          </div>
          {showStore ? (
            <div>
              <Text size="label" tone="muted" as="div">归属门店</Text>
              <Text size="body" as="div" className="mt-1">{detail.storeName}</Text>
            </div>
          ) : null}
          {detail.handoffTargetAgentName ? (
            <div>
              <Text size="label" tone="muted" as="div">承接数字员工</Text>
              <div className="mt-1 flex items-center gap-2">
                <Text size="body">{detail.handoffTargetAgentName}</Text>
                {canHandoff && detail.handoffState !== 'DEGRADED' ? (
                  <Button variant="text" size="sm" loading={handoffBusy} onClick={onDispatchHandoff}>
                    重新派发
                  </Button>
                ) : null}
              </div>
            </div>
          ) : canHandoff ? (
            <div>
              <Text size="label" tone="muted" as="div">数字员工承接</Text>
              <div className="mt-1">
                <Button variant="text" size="sm" loading={handoffBusy} onClick={onDispatchHandoff}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  派发数字员工跟进
                </Button>
              </div>
            </div>
          ) : null}
        </div>
        {detail.promisedOffer ? (
          <InlineCallout tone="info">
            <Text size="label">页面/活动承诺福利：{detail.promisedOffer}</Text>
          </InlineCallout>
        ) : null}
      </Surface>

      {detail.latestIcebreakerAdvisory ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="md" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <Heading level={4} size="section">数字员工《首响破冰建议》</Heading>
            </div>
            <Button
              size="sm"
              variant="primary"
              onClick={() => void copyText(detail.latestIcebreakerAdvisory!.openingScript, '破冰话术')}
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              一键复制话术
            </Button>
          </div>
          <Text size="body" as="p">{detail.latestIcebreakerAdvisory.openingScript}</Text>
          {detail.latestIcebreakerAdvisory.sellingPoints.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {detail.latestIcebreakerAdvisory.sellingPoints.map((pt, i) => (
                <StatusBadge key={i} tone="blue">{pt}</StatusBadge>
              ))}
            </div>
          ) : null}
        </Surface>
      ) : null}

      {detail.mapProspectMeta ? (
        <Surface tone="subtle" border="hairline" radius="md" padding="md" className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={4} size="section">地图拓客档案</Heading>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge tone="blue">{detail.mapProspectMeta.districtLabel}</StatusBadge>
              {detail.mapProspectMeta.distanceMeters !== null ? (
                <StatusBadge tone="gray">
                  距中心 {(detail.mapProspectMeta.distanceMeters / 1000).toFixed(1)} km
                </StatusBadge>
              ) : null}
              {detail.mapProspectMeta.noPublicPhone ? (
                <StatusBadge tone="orange">适合顺路登门</StatusBadge>
              ) : null}
            </div>
          </div>
          {detail.mapProspectMeta.lat !== null && detail.mapProspectMeta.lng !== null ? (
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={`https://uri.amap.com/marker?position=${detail.mapProspectMeta.lng},${detail.mapProspectMeta.lat}&name=${encodeURIComponent(detail.customerName)}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Text size="label" tone="brand">打开高德导航</Text>
              </a>
              <a
                href={`https://api.map.baidu.com/marker?location=${detail.mapProspectMeta.lat},${detail.mapProspectMeta.lng}&title=${encodeURIComponent(detail.customerName)}&output=html&coord_type=gcj02`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Text size="label" tone="brand">打开百度导航</Text>
              </a>
            </div>
          ) : null}
          {detail.mapProspectMeta.callScript ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted">电联破冰话术</Text>
                <Button variant="text" size="sm" onClick={() => void copyText(detail.mapProspectMeta!.callScript!, '电联话术')}>
                  复制
                </Button>
              </div>
              <Text size="body">{detail.mapProspectMeta.callScript}</Text>
            </div>
          ) : null}
          {detail.mapProspectMeta.visitScript ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <Text size="label" tone="muted">到店破冰话术</Text>
                <Button variant="text" size="sm" onClick={() => void copyText(detail.mapProspectMeta!.visitScript!, '到店话术')}>
                  复制
                </Button>
              </div>
              <Text size="body">{detail.mapProspectMeta.visitScript}</Text>
            </div>
          ) : null}
        </Surface>
      ) : null}

      <LeadDetailTimeline detail={detail} onCloseModal={onCloseModal} />
    </div>
  );
}
