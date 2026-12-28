import { useEffect, useState } from 'react';
import { DataTable, EmptyState, Modal, StatusBadge, Text, type DataTableColumn } from '@lingshu/ui';
import { viralApi, type ViralMetricsSnapshotView, type ViralRoiOverviewResponse } from '../../api/viral';
import { metricsStatusLabel, trendWindowLabel } from './viral-page-helpers';

type RoiWorkRow = ViralRoiOverviewResponse['works'][number];

export interface ViralRoiTrendModalProps {
  readonly work: RoiWorkRow | null;
  readonly onOpenChange: (open: boolean) => void;
}

function fmtMetric(val: number | null | undefined): string {
  return typeof val === 'number' ? val.toLocaleString('zh-CN') : '—';
}

/** 单作品 24h / 72h / 7 天真实趋势快照弹窗（P0-1：对齐 viralMetricsSnapshots 真实字段） */
export function ViralRoiTrendModal(props: ViralRoiTrendModalProps) {
  const [loading, setLoading] = useState(false);
  const [snapshots, setSnapshots] = useState<readonly ViralMetricsSnapshotView[]>([]);

  useEffect(() => {
    const itemId = props.work?.publishItemId;
    if (!itemId) {
      setSnapshots([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    void viralApi
      .getWorkTrend(itemId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setSnapshots(res.items ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSnapshots([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [props.work?.publishItemId]);

  const work = props.work;
  const columns: readonly DataTableColumn<ViralMetricsSnapshotView>[] = [
    {
      key: 'window',
      header: '统计节点',
      cell: (row) => <Text weight="medium">{trendWindowLabel(row.windowType)}</Text>,
    },
    {
      key: 'exposure',
      header: '曝光 / 播放',
      numeric: true,
      cell: (row) => <Text mono>{fmtMetric(row.plays ?? row.impressions)}</Text>,
    },
    {
      key: 'likes',
      header: '点赞',
      numeric: true,
      cell: (row) => <Text mono>{fmtMetric(row.likes)}</Text>,
    },
    {
      key: 'collects',
      header: '收藏',
      numeric: true,
      cell: (row) => <Text mono>{fmtMetric(row.collects)}</Text>,
    },
    {
      key: 'comments',
      header: '评论',
      numeric: true,
      cell: (row) => <Text mono>{fmtMetric(row.comments)}</Text>,
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <StatusBadge tone={row.status === 'COLLECTED' ? 'green' : row.status === 'FAILED' ? 'red' : 'gray'}>
          {metricsStatusLabel(row.status)}
        </StatusBadge>
      ),
    },
  ];

  return (
    <Modal
      open={Boolean(work)}
      onOpenChange={props.onOpenChange}
      title={work ? `${work.title} · 数据趋势` : '作品数据趋势'}
      size="lg"
    >
      {work ? (
        <div className="flex flex-col gap-3">
          <Text size="label" tone="muted">
            {work.accountDisplayName} · 当前状态：{metricsStatusLabel(work.metricsStatus)} · 带来线索 {work.leadCount ?? 0}（高意向 {work.intentACount ?? 0}）· 成交 {work.wonDealCount ?? 0}
          </Text>
          {loading ? (
            <div className="py-8 text-center" role="status" aria-live="polite">
              <Text tone="muted">正在读取 24h / 72h / 7 天数据快照…</Text>
            </div>
          ) : snapshots.length === 0 ? (
            <EmptyState
              title="暂无分时段趋势快照"
              description="作品发布满 24 小时、72 小时与 7 天后，桌面端会自动更新各节点数据；也可在列表手动刷新。"
            />
          ) : (
            <DataTable label="作品多时段数据趋势表" columns={columns} rows={snapshots} getRowKey={(r) => r.id} />
          )}
          <Text size="label" tone="muted">
            发布后 30 天内按顾客成交前最后一次有效触达计入带客转化。
          </Text>
        </div>
      ) : null}
    </Modal>
  );
}
