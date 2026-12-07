import { useCallback, useEffect, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Card,
  ChartDistributionBar,
  ChartDonut,
  ChartTrend,
  DataTable,
  Heading,
  InlineCallout,
  MetricCapsule,
  Pagination,
  SegmentedControl,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminInvocationSummaryDto,
  type AdminOverviewMetricsDto,
} from '../../api/model-gateway-api';
import { InvocationDetailDrawer } from './InvocationDetailDrawer';

const PAGE_SIZE = 15;

function formatModelDisplayName(modelKey: string): string {
  return modelKey.startsWith('llm.') ? modelKey.split('.').slice(2).join('.') || modelKey : modelKey;
}

/** Tab 1：运行纵览（4 格 KPI + 模型占比环形图 + 趋势折线 + 策略排行 + 调用明细观测表） */
export function OverviewTab() {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [donutMetric, setDonutMetric] = useState<'calls' | 'cost'>('calls');
  const [traceFilter, setTraceFilter] = useState('');
  const [page, setPage] = useState(1);

  const [metrics, setMetrics] = useState<AdminOverviewMetricsDto | null>(null);
  const [logs, setLogs] = useState<readonly AdminInvocationSummaryDto[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mRes, lRes] = await Promise.all([
        adminModelGatewayApi.getOverviewMetrics({ window: windowKey, trafficSource }),
        adminModelGatewayApi.listInvocations({
          page,
          pageSize: PAGE_SIZE,
          window: windowKey,
          trafficSource,
          traceId: traceFilter.trim() || undefined,
        }),
      ]);
      setMetrics(mRes);
      setLogs(lRes.items);
      setTotalLogs(lRes.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载模型运行纵览失败');
    } finally {
      setLoading(false);
    }
  }, [windowKey, trafficSource, page, traceFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const columns: DataTableColumn<AdminInvocationSummaryDto>[] = [
    {
      key: 'createdAt',
      header: '调用时间',
      cell: (r) => <Text size="label" mono>{new Date(r.createdAt).toLocaleString('zh-CN')}</Text>,
    },
    {
      key: 'profileKey',
      header: '策略 / 模式',
      cell: (r) => (
        <div className="flex items-center gap-1.5">
          <Text size="label">{r.profileKey ?? '指定模型'}</Text>
          {r.resolvedTier ? (
            <Tag tone={r.resolvedTier === 'pro' ? 'blue' : 'gray'}>
              {r.resolvedTier === 'pro' ? '旗舰' : '极速'}
            </Tag>
          ) : null}
        </div>
      ),
    },
    {
      key: 'modelKey',
      header: '执行模型',
      cell: (r) => <Text size="label" mono>{formatModelDisplayName(r.modelKey)}</Text>,
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => (
        <StatusBadge tone={r.status === 'SUCCEEDED' ? 'green' : r.status === 'ABORTED' ? 'orange' : 'red'}>
          {r.status === 'SUCCEEDED' ? '成功' : r.status === 'ABORTED' ? '已中止' : '失败'}
        </StatusBadge>
      ),
    },
    {
      key: 'latency',
      header: '总耗时',
      numeric: true,
      cell: (r) => <Text size="label" mono>{r.totalLatencyMs} ms</Text>,
    },
    {
      key: 'cost',
      header: '采购成本 / 扣分',
      numeric: true,
      cell: (r) => (
        <Text size="label" mono>
          ¥{microsToYuanString(r.costCnyMicros)} / {r.chargedPoints} 点
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <Button type="button" variant="text" size="sm" onClick={() => setDetailId(r.id)}>
          查看详情
        </Button>
      ),
    },
  ];

  const k = metrics?.kpis;
  const donutSegments = (metrics?.modelDistribution ?? []).map((item, idx) => ({
    key: item.modelKey,
    label: formatModelDisplayName(item.modelKey),
    value: donutMetric === 'calls' ? item.calls : item.costMicros,
    colorIndex: (((idx % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6),
  }));
  const profileRankSegments = (metrics?.profileRanking ?? []).map((item, idx) => ({
    key: item.profileKey,
    label: item.profileKey,
    value: item.calls,
    colorIndex: (((idx % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6),
  }));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedControl
            aria-label="统计时间窗"
            value={windowKey}
            onValueChange={(v) => {
              setWindowKey(v as '24h' | '7d' | '30d');
              setPage(1);
            }}
            options={[
              { value: '24h', label: '近 24 小时' },
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
            ]}
          />
          <SegmentedControl
            aria-label="流量来源筛选"
            value={trafficSource}
            onValueChange={(v) => {
              setTrafficSource(v as 'all' | 'merchant' | 'platform');
              setPage(1);
            }}
            options={[
              { value: 'all', label: '全部流量' },
              { value: 'merchant', label: '商家计费流量' },
              { value: 'platform', label: '平台内部流量' },
            ]}
          />
        </div>
        <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
          刷新数据
        </Button>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <MetricCapsule
          label="总调用次数"
          value={(k?.totalCalls ?? 0).toLocaleString()}
          subText={k ? `故障切换率 ${(k.fallbackRateBps / 100).toFixed(1)}%` : undefined}
        />
        <MetricCapsule
          label="整体成功率"
          value={`${((k?.successRateBps ?? 10000) / 100).toFixed(2)}%`}
        />
        <MetricCapsule
          label="P95 响应延迟"
          value={`${(k?.p95LatencyMs ?? 0).toLocaleString()} ms`}
        />
        <MetricCapsule
          label="估算采购成本"
          value={`¥${microsToYuanString(k?.totalCostCnyMicros ?? 0)}`}
          subText={k ? `实扣 ${k.totalChargedPoints.toLocaleString()} 能量点` : undefined}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card padding="md" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={3} size="section">模型使用分布</Heading>
            <SegmentedControl
              aria-label="模型分布维度切换"
              value={donutMetric}
              onValueChange={(v) => setDonutMetric(v as 'calls' | 'cost')}
              options={[
                { value: 'calls', label: '按调用量' },
                { value: 'cost', label: '按采购成本' },
              ]}
            />
          </div>
          <ChartDonut
            segments={donutSegments}
            centerLabel={donutMetric === 'calls' ? '总调用' : '总成本'}
            ariaLabel="模型使用分布环形图"
            emptyText="当前时间窗暂无模型调用记录"
            valueFormatter={
              donutMetric === 'calls'
                ? (v) => `${v.toLocaleString()} 次`
                : (v) => `¥${microsToYuanString(v)}`
            }
          />
        </Card>

        <Card padding="md" className="space-y-3">
          <Heading level={3} size="section">调用量与故障切换趋势</Heading>
          <ChartTrend
            data={metrics?.trend ?? []}
            xKey="bucket"
            ariaLabel="模型调用与故障切换趋势图"
            emptyText="当前时间窗暂无趋势数据"
            series={[
              { key: 'calls', label: '总调用数', colorIndex: 1 },
              { key: 'fallbacks', label: '故障切换次数', colorIndex: 4, dashed: true },
            ]}
          />
        </Card>
      </div>

      <Card padding="md" className="space-y-3">
        <Heading level={3} size="section">各路由策略用量排行</Heading>
        <ChartDistributionBar
          segments={profileRankSegments}
          unit=" 次"
          ariaLabel="各路由策略用量排行分布图"
          emptyText="当前时间窗暂无路由策略调用记录"
        />
      </Card>

      <Card padding="md" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Heading level={3} size="section">最近调用明细</Heading>
          <div className="flex items-center gap-2">
            <TextInput
              name="traceFilter"
              autoComplete="off"
              spellCheck={false}
              aria-label="按追踪编号搜索"
              placeholder="输入追踪编号精确检索…"
              value={traceFilter}
              onChange={(e) => {
                setTraceFilter(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>

        <DataTable
          label="模型调用明细表"
          columns={columns}
          rows={logs}
          getRowKey={(r) => r.id}
          loading={loading}
          emptyText="暂无符合条件的模型调用记录"
        />

        <Pagination
          page={page}
          pageSize={PAGE_SIZE}
          total={totalLogs}
          onPageChange={setPage}
        />
      </Card>

      <InvocationDetailDrawer invocationId={detailId} onClose={() => setDetailId(null)} />
    </div>
  );
}
