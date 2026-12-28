import { VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { useState } from 'react';
import { DataTable, EmptyState, Heading, StatusBadge, Text, ViralButton, ViralKpiStrip, ViralReviewNote, type DataTableColumn } from '@lingshu/ui';
import type { ViralRoiOverviewResponse } from '../../api/viral';
import { ViralRoiTrendModal } from './ViralRoiTrendModal';
import { formatCentsToCny, metricsStatusLabel, PERCENT_FORMATTER } from './viral-page-helpers';

type RoiWorkRow = ViralRoiOverviewResponse['works'][number];

export interface ViralRoiPanelProps {
  readonly roi: ViralRoiOverviewResponse | null;
  readonly canPublish: boolean;
  readonly readOnly: boolean;
  readonly onRefresh: (publishItemId: string) => void;
  readonly onScanComments?: (row: RoiWorkRow) => void;
  readonly onPromoteGene?: (row: { readonly taskId: string; readonly title: string }) => void;
}

function engagementOf(row: RoiWorkRow): number {
  return (row.likes ?? 0) + (row.collects ?? 0) + (row.comments ?? 0);
}

/** 带客效果面板：近 30 天总览 KPI + 任意作品真实趋势 / 扫评论 / 沉淀模板 */
export function ViralRoiPanel(props: ViralRoiPanelProps) {
  const roi = props.roi;
  const [trendWork, setTrendWork] = useState<RoiWorkRow | null>(null);
  const totalEngage = (roi?.works ?? []).reduce((sum, w) => sum + engagementOf(w), 0);

  const columns: readonly DataTableColumn<RoiWorkRow>[] = [
    {
      key: 'title',
      header: '已发布作品',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <Text weight="medium">{row.title}</Text>
          <Text size="label" tone="muted">
            {VIRAL_PLATFORM_LABELS[row.platform as ViralPlatform] ?? row.platform} · {row.accountDisplayName}
          </Text>
        </div>
      ),
    },
    {
      key: 'exposure',
      header: '曝光 / 互动',
      numeric: true,
      cell: (row) => (
        <Text mono>
          {row.exposure != null ? row.exposure.toLocaleString('zh-CN') : '—'} · {engagementOf(row).toLocaleString('zh-CN')} 互动
        </Text>
      ),
    },
    ...(roi?.canViewLeads
      ? [{
          key: 'leads',
          header: '带来线索 / 成交',
          numeric: true,
          cell: (row: RoiWorkRow) => (
            <Text mono>
              {row.leadCount ?? 0} 线索 · {row.wonDealCount ?? 0} 成交
              {row.wonAmountCents != null ? ` · ${formatCentsToCny(row.wonAmountCents)}` : ''}
            </Text>
          ),
        }]
      : []),
    {
      key: 'metrics',
      header: '数据状态',
      cell: (row) => (
        <StatusBadge tone={row.metricsStatus === 'COLLECTED' ? 'green' : row.metricsStatus === 'UNAVAILABLE' ? 'gray' : 'blue'}>
          {metricsStatusLabel(row.metricsStatus)}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <ViralButton size="card" variant="ghost" onClick={() => setTrendWork(row)}>
            看趋势
          </ViralButton>
          {row.taskId && props.onPromoteGene && !props.readOnly ? (
            <ViralButton
              size="card"
              variant="ghost"
              onClick={() => props.onPromoteGene?.({ taskId: row.taskId!, title: row.title })}
            >
              沉淀模板
            </ViralButton>
          ) : null}
          {props.onScanComments && row.metricsStatus !== 'UNAVAILABLE' ? (
            <ViralButton size="card" variant="ghost" onClick={() => props.onScanComments?.(row)}>
              扫评论找客户
            </ViralButton>
          ) : null}
          {props.canPublish && row.metricsStatus !== 'UNAVAILABLE' ? (
            <ViralButton size="card" variant="secondary" disabled={props.readOnly} onClick={() => props.onRefresh(row.publishItemId)}>
              刷新数据
            </ViralButton>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">近 30 天带客效果</Heading>
      </div>
      <ViralReviewNote title="统计说明">
        桌面端会在作品发布后 24 小时、72 小时与 7 天自动更新曝光与赞藏评数据；顾客在 30 天内通过评论暗号或门店入口咨询成交将自动计入带客转化。
      </ViralReviewNote>
      <ViralKpiStrip
        items={[
          { label: '近 30 天发布作品', value: String(roi?.summary.publishedCount ?? 0), subText: '已通过桌面端成功发布' },
          {
            label: '累计曝光 / 播放',
            value: (roi?.summary.totalExposure ?? 0).toLocaleString('zh-CN'),
            subText: '24h / 72h / 7 天自动更新',
          },
          {
            label: '累计赞藏评互动',
            value: totalEngage.toLocaleString('zh-CN'),
            subText: `综合互动率 ${roi?.summary.aggregateEngagementRate != null ? PERCENT_FORMATTER.format(roi.summary.aggregateEngagementRate) : '—'}`,
          },
          {
            label: '带来线索 / 成交',
            value: roi?.canViewLeads ? `${roi.summary.totalLeads ?? 0} / ${roi.summary.totalWonDeals ?? 0}` : '—',
            subText: roi?.canViewLeads
              ? `高意向 ${roi.summary.totalIntentA ?? 0}${roi.summary.totalWonAmountCents != null ? ` · 成交额 ${formatCentsToCny(roi.summary.totalWonAmountCents)}` : ''}`
              : '当前角色不可查看线索',
          },
        ]}
      />
      {roi && roi.works.length > 0 ? (
        <DataTable label="已发作品带客效果表" columns={columns} rows={roi.works} getRowKey={(r) => r.publishItemId} />
      ) : (
        <EmptyState title="暂无已发布作品效果" description="作品经桌面端发布后将自动追踪曝光、互动与带客成交数据。" />
      )}
      <ViralRoiTrendModal work={trendWork} onOpenChange={(open) => { if (!open) setTrendWork(null); }} />
    </div>
  );
}
