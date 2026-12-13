import { useCallback, useEffect, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Card,
  ChartDistributionBar,
  ChartDonut,
  ChartTrend,
  Heading,
  InlineCallout,
  MetricCapsule,
  SegmentedControl,
} from '@lingshu/ui';
import { adminModelGatewayApi, type AdminOverviewMetricsDto } from '../../api/model-gateway-api';
import {
  formatAsyncSuccessRate,
  formatGatewayFallbackRate,
  formatGatewayLatencyMs,
  formatGatewaySuccessRate,
} from './gateway-formatters';

function formatModelDisplayName(modelKey: string): string {
  return modelKey.split('.').slice(2).join('.') || modelKey;
}

export interface OverviewTabProps {
  readonly onActiveAsyncCountChange?: (count: number) => void;
  readonly onJumpToAsyncJobs?: (opts?: { activeOnly?: boolean; jobId?: string }) => void;
  readonly onJumpToInvocations?: () => void;
}

/** Tab 1：运行大盘（单排 5 联 KPI + 模型占比环形图 + 趋势折线 + 策略排行，无长滚动） */
export function OverviewTab({
  onActiveAsyncCountChange,
  onJumpToAsyncJobs,
  onJumpToInvocations,
}: OverviewTabProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [donutMetric, setDonutMetric] = useState<'calls' | 'cost'>('calls');

  const [metrics, setMetrics] = useState<AdminOverviewMetricsDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const mRes = await adminModelGatewayApi.getOverviewMetrics({ window: windowKey, trafficSource });
      setMetrics(mRes);
      onActiveAsyncCountChange?.(mRes.kpis.activeAsyncJobsCount ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载模型运行大盘失败');
    }
  }, [windowKey, trafficSource, onActiveAsyncCountChange]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const k = metrics?.kpis;
  const donutSegments = (metrics?.modelDistribution ?? []).map((item, idx) => ({
    key: item.modelKey,
    label: item.modelDisplayName
      ? item.modelArchived
        ? `${item.modelDisplayName}（已归档）`
        : item.modelDisplayName
      : formatModelDisplayName(item.modelKey),
    value: donutMetric === 'calls' ? item.calls : item.costMicros,
    colorIndex: (((idx % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6),
  }));
  const profileRankSegments = (metrics?.profileRanking ?? []).map((item, idx) => ({
    key: item.profileKey,
    label: item.profileDisplayName
      ? item.profileArchived
        ? `${item.profileDisplayName}（已归档）`
        : item.profileDisplayName
      : item.profileKey,
    value: item.calls,
    colorIndex: (((idx % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6),
  }));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="统计时间窗"
            size="sm"
            value={windowKey}
            onValueChange={(v) => setWindowKey(v as '24h' | '7d' | '30d')}
            options={[
              { value: '24h', label: '近 24 小时' },
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
            ]}
          />
          <SegmentedControl
            aria-label="流量来源筛选"
            size="sm"
            value={trafficSource}
            onValueChange={(v) => setTrafficSource(v as 'all' | 'merchant' | 'platform')}
            options={[
              { value: 'all', label: '全部流量' },
              { value: 'merchant', label: '商家计费' },
              { value: 'platform', label: '平台内部' },
            ]}
          />
        </div>
        <div className="flex items-center gap-2">
          {onJumpToAsyncJobs ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onJumpToAsyncJobs({ activeOnly: true })}
            >
              在途异步 ({(k?.activeAsyncJobsCount ?? 0).toLocaleString()})
            </Button>
          ) : null}
          {onJumpToInvocations ? (
            <Button type="button" variant="secondary" size="sm" onClick={onJumpToInvocations}>
              查看调用明细
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新数据
          </Button>
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <MetricCapsule
          label="总调用次数"
          value={(k?.totalCalls ?? 0).toLocaleString()}
          subText={
            k
              ? `故障切换率 ${formatGatewayFallbackRate(k.totalCalls, k.fallbackRateBps)}`
              : undefined
          }
        />
        <MetricCapsule
          label="整体成功率"
          value={formatGatewaySuccessRate(k?.totalCalls, k?.successRateBps)}
          subText={
            k && k.totalCalls > 0
              ? `近 24h 异步成功率 ${formatAsyncSuccessRate(k.asyncFinished24h, k.asyncSuccessRate24h)}`
              : '暂无调用记录'
          }
        />
        <MetricCapsule
          label="P95 响应延迟"
          value={formatGatewayLatencyMs(k?.totalCalls, k?.p95LatencyMs)}
          subText={k && k.totalCalls > 0 ? '含流式首字与同步模型' : '暂无调用记录'}
        />
        <MetricCapsule
          label="估算采购成本"
          value={`¥${microsToYuanString(k?.totalCostCnyMicros ?? 0)}`}
          subText={
            k
              ? k.totalAggregatedComputedPoints
                ? `直扣 ${(k.totalDirectChargedPoints ?? 0).toLocaleString()} · 归因 ${k.totalAggregatedComputedPoints.toLocaleString()} 点`
                : `实扣 ${k.totalChargedPoints.toLocaleString()} 能量点`
              : undefined
          }
        />
        <MetricCapsule
          label="在途异步任务"
          value={(k?.activeAsyncJobsCount ?? 0).toLocaleString()}
          subText={`近 24h 已完结 ${(k?.asyncFinished24h ?? 0).toLocaleString()} 笔`}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card padding="md" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Heading level={3} size="section">模型使用分布</Heading>
            <SegmentedControl
              aria-label="模型分布维度切换"
              size="sm"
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
    </div>
  );
}
