import { VIRAL_PLATFORM_LABELS, type ViralPlatform } from '@lingshu/shared';
import { useState } from 'react';
import { DataTable, EmptyState, Heading, Modal, StatusBadge, Text, ViralButton, ViralKpiStrip, ViralReviewNote, type DataTableColumn } from '@lingshu/ui';
import type { ViralRoiOverviewResponse } from '../../api/viral';
import { formatCentsToCny, metricsStatusLabel, PERCENT_FORMATTER } from './viral-page-helpers';

type RoiWorkRow = ViralRoiOverviewResponse['works'][number];

export interface ViralRoiPanelProps {
  readonly roi: ViralRoiOverviewResponse | null;
  readonly canPublish: boolean;
  readonly onRefresh: (publishItemId: string) => void;
  readonly onScanComments?: (row: RoiWorkRow) => void;
}

function engagementOf(row: RoiWorkRow): number {
  return (row.likes ?? 0) + (row.collects ?? 0) + (row.comments ?? 0);
}

function roiColumns(
  canViewLeads: boolean,
  canPublish: boolean,
  onRefresh: (id: string) => void,
  onScanComments?: (row: RoiWorkRow) => void,
): readonly DataTableColumn<RoiWorkRow>[] {
  return [
    {
      key: 'title',
      header: '已发布作品',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <Text weight="medium">{row.title}</Text>
          <Text size="label" tone="muted">
            {row.contentFormat ? '素材贡献已回流' : '已发布作品'}
          </Text>
        </div>
      ),
    },
    {
      key: 'account',
      header: '平台与发布账号',
      cell: (row) => (
        <Text size="label">
          {VIRAL_PLATFORM_LABELS[row.platform as ViralPlatform] ?? row.platform} · {row.accountDisplayName}
        </Text>
      ),
    },
    {
      key: 'exposure',
      header: '曝光 / 互动（桌面回采）',
      numeric: true,
      cell: (row) => (
        <Text mono>
          {row.exposure != null ? row.exposure.toLocaleString('zh-CN') : '—'} · {engagementOf(row).toLocaleString('zh-CN')} 互动
        </Text>
      ),
    },
    ...(canViewLeads
      ? [{
          key: 'leads',
          header: '归因线索 / 成交',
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
      header: '回采状态',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <StatusBadge tone={row.metricsStatus === 'COLLECTED' ? 'green' : row.metricsStatus === 'UNAVAILABLE' ? 'gray' : 'blue'}>
            {metricsStatusLabel(row.metricsStatus)}
          </StatusBadge>
          {row.metricsStatus === 'UNAVAILABLE' ? (
            <Text size="label" tone="muted">作品已删除或设为私密，已停止后续自动回采</Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'refresh',
      header: '操作',
      sticky: 'right',
      cell: (row) => {
        if (row.metricsStatus === 'UNAVAILABLE') {
          return (
            <ViralButton size="card" variant="secondary" disabled>
              已停采
            </ViralButton>
          );
        }
        if (!canPublish) {
          return (
            <ViralButton size="card" variant="secondary" disabled>
              无刷新权限
            </ViralButton>
          );
        }
        return (
          <div className="flex items-center gap-1.5">
            {onScanComments ? (
              <ViralButton size="card" variant="ghost" onClick={() => onScanComments(row)}>
                扫评论找客户
              </ViralButton>
            ) : null}
            <ViralButton size="card" variant="secondary" onClick={() => onRefresh(row.publishItemId)}>
              刷新数据
            </ViralButton>
          </div>
        );
      },
    },
  ];
}

function ViralRoiTrendModal(props: { readonly open: boolean; readonly work: RoiWorkRow | undefined; readonly onOpenChange: (open: boolean) => void }) {
  const work = props.work;
  return (
    <Modal open={props.open} onOpenChange={props.onOpenChange} title={work ? `${work.title} · 作品趋势` : '作品趋势'} size="md">
      {work ? (
        <div className="flex flex-col gap-3">
          <Text size="label" tone="muted">
            {work.accountDisplayName} · {metricsStatusLabel(work.metricsStatus)}
          </Text>
          <Text mono>
            累计曝光 / 播放 {work.exposure != null ? work.exposure.toLocaleString('zh-CN') : '—'} · 互动 {engagementOf(work).toLocaleString('zh-CN')}
          </Text>
          <Text size="label">24 小时 · 72 小时 · 7 天节点由桌面端回采，缺数作品不参与综合互动率。</Text>
          <Text size="label">
            归因线索 {work.leadCount ?? 0} · 高意向 {work.intentACount ?? 0} · 成交 {work.wonDealCount ?? 0}
          </Text>
          <Text size="label" tone="muted">
            发布后 30 天内按成交前最后一次有效触达归因。
          </Text>
        </div>
      ) : null}
    </Modal>
  );
}

/** 效果与 ROI：统计口径、四联 KPI 与作品回采表 */
export function ViralRoiPanel(props: ViralRoiPanelProps) {
  const roi = props.roi;
  const [trendOpen, setTrendOpen] = useState(false);
  const trendWork = roi?.works[0];
  const totalEngage = (roi?.works ?? []).reduce((sum, w) => sum + engagementOf(w), 0);
  const columns = roiColumns(Boolean(roi?.canViewLeads), props.canPublish, props.onRefresh, props.onScanComments);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">近 30 天 · 作品表现</Heading>
        <ViralButton variant="secondary" disabled={!trendWork} onClick={() => setTrendOpen(true)}>
          查看作品趋势
        </ViralButton>
      </div>
      <ViralReviewNote title="统计口径">
        每条作品取最新累计值。综合互动率按赞、藏、评总和除以视频播放与图文曝光总和计算，缺数或分母为零的作品不参与。线索按发布后 30 天内同店成交前最后一次有效触达去重。
      </ViralReviewNote>
      <ViralKpiStrip
        items={[
          { label: '近 30 天追爆发布', value: String(roi?.summary.publishedCount ?? 0), subText: '桌面端错峰发布后计入' },
          {
            label: '累计曝光 / 播放',
            value: (roi?.summary.totalExposure ?? 0).toLocaleString('zh-CN'),
            subText: '桌面端 24h / 72h / 7d 自动回采',
          },
          {
            label: '累计互动（赞藏评）',
            value: totalEngage.toLocaleString('zh-CN'),
            subText: `综合互动率 ${roi?.summary.aggregateEngagementRate != null ? PERCENT_FORMATTER.format(roi.summary.aggregateEngagementRate) : '—'}`,
          },
          {
            label: '归因线索 / 成交',
            value: roi?.canViewLeads ? `${roi.summary.totalLeads ?? 0} / ${roi.summary.totalWonDeals ?? 0}` : '—',
            subText: roi?.canViewLeads
              ? `高意向（A 级） ${roi.summary.totalIntentA ?? 0}${roi.summary.totalWonAmountCents != null ? ` · 成交额 ${formatCentsToCny(roi.summary.totalWonAmountCents)}` : ''}`
              : '当前角色不可查看线索',
          },
        ]}
      />
      {roi && roi.works.length > 0 ? (
        <DataTable label="追爆已发作品效果表" columns={columns} rows={roi.works} getRowKey={(r) => r.publishItemId} />
      ) : (
        <EmptyState title="暂无已发布作品效果数据" description="作品经桌面端发布后将在 24h / 72h / 7d 自动回采互动并关联线索转化。" />
      )}
      <ViralRoiTrendModal open={trendOpen} work={trendWork} onOpenChange={setTrendOpen} />
    </div>
  );
}
