import type {
  DashboardDetailColumn,
  DashboardDetailRow,
  DashboardToolPayloadDto,
} from '@lingshu/shared';
import {
  ChartDistributionBar,
  ChartDonut,
  ChartTrend,
  CockpitKpiGrid,
  DataTable,
  Text,
  type ChartColorIndex,
  type DataTableColumn,
} from '@lingshu/ui';
import { formatDelta, formatMetricValue } from './dashboard-format';

export interface DashboardPayloadRendererProps {
  readonly payload: DashboardToolPayloadDto;
  readonly ariaLabel?: string;
  readonly showDetailTable?: boolean;
}

interface IndexedDetailRow {
  readonly __rowKey: string;
  readonly row: DashboardDetailRow;
}

function toIndexedRows(rows: readonly DashboardDetailRow[]): readonly IndexedDetailRow[] {
  return rows.map((row, idx) => ({ __rowKey: String(idx), row }));
}

function toDataTableColumns(
  columns: readonly DashboardDetailColumn[],
): readonly DataTableColumn<IndexedDetailRow>[] {
  return columns.map((col) => ({
    key: col.key,
    header: col.label,
    align: col.align === 'right' ? 'right' : 'left',
    cell: (item) => {
      const val = item.row[col.key];
      if (val === null || val === undefined) return <Text size="label" tone="muted">—</Text>;
      if (typeof val === 'number') {
        return (
          <Text size="label" mono>
            {val.toLocaleString('zh-CN')}
          </Text>
        );
      }
      return <Text size="label">{val}</Text>;
    },
  }));
}

/** 将后端强类型 DashboardToolPayloadDto 分发渲染至 @lingshu/ui 图表或表格 */
export function DashboardPayloadRenderer({
  payload,
  ariaLabel = '经营分析视图',
  showDetailTable = false,
}: DashboardPayloadRendererProps) {
  const renderMain = () => {
    switch (payload.kind) {
      case 'TREND': {
        const rows = payload.xAxis.map((x, idx) => {
          const entry: Record<string, string | number> = { x };
          payload.series.forEach((s, sIdx) => {
            entry[`s_${sIdx}`] = s.data[idx] ?? 0;
          });
          return entry;
        });
        const series = payload.series.map((s, sIdx) => ({
          key: `s_${sIdx}`,
          label: s.name,
          colorIndex: (((sIdx % 6) + 1) as ChartColorIndex),
        }));
        return (
          <ChartTrend
            data={rows}
            xKey="x"
            series={series}
            ariaLabel={ariaLabel}
            valueFormatter={(v) => formatMetricValue(v, payload.unit)}
          />
        );
      }

      case 'DISTRIBUTION':
        return (
          <ChartDistributionBar
            ariaLabel={ariaLabel}
            segments={payload.items.map((item, idx) => ({
              key: `${item.label}-${idx}`,
              label: item.label,
              value: item.value,
              colorIndex: (((idx % 6) + 1) as ChartColorIndex),
            }))}
          />
        );

      case 'DONUT':
        return (
          <ChartDonut
            ariaLabel={ariaLabel}
            valueFormatter={(v) => formatMetricValue(v, payload.unit)}
            segments={payload.items.map((item, idx) => ({
              key: `${item.label}-${idx}`,
              label: item.label,
              value: item.value,
              colorIndex: (((idx % 6) + 1) as ChartColorIndex),
            }))}
          />
        );

      case 'KPI':
        return (
          <CockpitKpiGrid
            items={payload.metrics.map((m) => {
              const delta = formatDelta(m.deltaPct);
              return {
                key: m.key,
                label: m.label,
                valueText: formatMetricValue(m.value, m.unit),
                deltaText: delta.text,
                deltaTrend: delta.trend,
              };
            })}
          />
        );

      case 'TABLE':
        return (
          <DataTable<IndexedDetailRow>
            label={ariaLabel}
            columns={toDataTableColumns(payload.columns)}
            rows={toIndexedRows(payload.rows)}
            getRowKey={(item) => item.__rowKey}
            emptyText="当前条件暂无明细数据"
          />
        );
    }
  };

  const detailColumns = payload.kind !== 'TABLE' ? payload.detailColumns : undefined;
  const detailRows = payload.kind !== 'TABLE' ? payload.detailRows : undefined;
  const hasDetail = Boolean(showDetailTable && detailColumns?.length && detailRows?.length);

  return (
    <div className="space-y-4">
      {renderMain()}
      {hasDetail && detailColumns && detailRows ? (
        <div className="space-y-2">
          <Text size="label" weight="semibold">
            底层数据明细
          </Text>
          <DataTable<IndexedDetailRow>
            label={`${ariaLabel}明细`}
            columns={toDataTableColumns(detailColumns)}
            rows={toIndexedRows(detailRows)}
            getRowKey={(item) => item.__rowKey}
            emptyText="暂无明细记录"
          />
        </div>
      ) : null}
    </div>
  );
}
