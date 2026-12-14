import { useCallback, useEffect, useRef, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  ChartDonut,
  ChartTrend,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Text,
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
  readonly onJumpToProviders?: () => void;
}

/** Tab 1：运行大盘（1:1 对齐 gateway.html dashboard：tools + 五联 KPI + duo + 排行） */
export function OverviewTab({
  onActiveAsyncCountChange,
  onJumpToAsyncJobs,
  onJumpToInvocations,
  onJumpToProviders,
}: OverviewTabProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [donutMetric, setDonutMetric] = useState<'calls' | 'cost'>('calls');

  const [metrics, setMetrics] = useState<AdminOverviewMetricsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setError(null);
    try {
      const mRes = await adminModelGatewayApi.getOverviewMetrics({ window: windowKey, trafficSource });
      if (seq !== reqSeqRef.current) return;
      setMetrics(mRes);
      onActiveAsyncCountChange?.(mRes.kpis.activeAsyncJobsCount ?? 0);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载模型运行大盘失败');
    }
  }, [windowKey, trafficSource, onActiveAsyncCountChange]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const k = metrics?.kpis;
  const hasCalls = Boolean(k && k.totalCalls > 0);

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

  const profileRanks = (metrics?.profileRanking ?? []).filter((item) => item.calls > 0);
  const rankMax = Math.max(...profileRanks.map((item) => item.calls), 1);

  const kpi = [
    {
      label: '总调用次数',
      value: (k?.totalCalls ?? 0).toLocaleString(),
      sub: hasCalls
        ? `故障切换率 ${formatGatewayFallbackRate(k!.totalCalls, k!.fallbackRateBps)}`
        : '暂无切换',
    },
    {
      label: '整体成功率',
      value: formatGatewaySuccessRate(k?.totalCalls, k?.successRateBps),
      sub: hasCalls
        ? `24h 异步成功 ${formatAsyncSuccessRate(k!.asyncFinished24h, k!.asyncSuccessRate24h)}`
        : '暂无调用记录',
    },
    {
      label: 'P95 响应延迟',
      value: formatGatewayLatencyMs(k?.totalCalls, k?.p95LatencyMs),
      sub: hasCalls ? '首字与同步响应' : '暂无调用记录',
    },
    {
      label: '估算采购成本',
      value: `¥${microsToYuanString(k?.totalCostCnyMicros ?? 0)}`,
      sub: k
        ? k.totalAggregatedComputedPoints
          ? `直扣 ${(k.totalDirectChargedPoints ?? 0).toLocaleString()} 点`
          : `消耗 ${k.totalChargedPoints.toLocaleString()} 点`
        : '—',
    },
    {
      label: '在途异步任务',
      value: (k?.activeAsyncJobsCount ?? 0).toLocaleString(),
      sub: `24h 完结 ${(k?.asyncFinished24h ?? 0).toLocaleString()} 笔`,
    },
  ] as const;

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <div className="w-36">
          <SelectInput
            aria-label="统计时间窗"
            value={windowKey}
            onValueChange={(v) => setWindowKey(v as '24h' | '7d' | '30d')}
            options={[
              { value: '24h', label: '近 24 小时' },
              { value: '7d', label: '近 7 天' },
              { value: '30d', label: '近 30 天' },
            ]}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="流量来源筛选"
            value={trafficSource}
            onValueChange={(v) => setTrafficSource(v as 'all' | 'merchant' | 'platform')}
            options={[
              { value: 'all', label: '全部流量' },
              { value: 'merchant', label: '商家计费' },
              { value: 'platform', label: '平台内部' },
            ]}
          />
        </div>
        <div className="gw-tools-grow">
          {onJumpToAsyncJobs ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => onJumpToAsyncJobs({ activeOnly: true })}
            >
              在途异步 ({(k?.activeAsyncJobsCount ?? 0).toLocaleString()})
            </Button>
          ) : null}
          {onJumpToInvocations ? (
            <Button type="button" variant="text" size="sm" onClick={onJumpToInvocations}>
              查看调用明细
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新数据
          </Button>
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <section className="gw-metrics-panel" aria-label="核心运行指标">
        <div className="gw-metrics">
          {kpi.map((item) => (
            <div key={item.label} className="gw-metric">
              <span className="gw-metric-label">{item.label}</span>
              <strong className="gw-metric-value">{item.value}</strong>
              <span className="gw-metric-sub">{item.sub}</span>
            </div>
          ))}
        </div>
      </section>

      {!hasCalls ? (
        <section className="gw-panel">
          <div className="gw-zero">
            当前时间窗暂无调用记录
            {onJumpToProviders ? (
              <div className="gw-zero-actions">
                <Button type="button" variant="primary" onClick={onJumpToProviders}>
                  前往渠道与模型
                </Button>
              </div>
            ) : null}
          </div>
        </section>
      ) : (
        <>
          <div className="gw-duo">
            <section className="gw-panel">
              <div className="gw-panel-head">
                <Heading level={3} size="section">
                  调用与故障切换
                </Heading>
                <Text size="label" tone="muted">
                  次数
                </Text>
              </div>
              <div className="gw-legend" aria-hidden="true">
                <span className="gw-legend-calls">● 总调用</span>
                <span className="gw-legend-fallback">┄ 故障切换</span>
              </div>
              <ChartTrend
                data={metrics?.trend ?? []}
                xKey="bucket"
                ariaLabel="模型调用与故障切换趋势图"
                emptyText="当前时间窗暂无趋势数据"
                series={[
                  { key: 'calls', label: '总调用', colorIndex: 1 },
                  { key: 'fallbacks', label: '故障切换', colorIndex: 4, dashed: true },
                ]}
              />
            </section>

            <section className="gw-panel">
              <div className="gw-panel-head">
                <Heading level={3} size="section">
                  模型使用分布
                </Heading>
                <SegmentedControl
                  aria-label="模型分布维度切换"
                  size="sm"
                  value={donutMetric}
                  onValueChange={(v) => setDonutMetric(v as 'calls' | 'cost')}
                  options={[
                    { value: 'calls', label: '调用量' },
                    { value: 'cost', label: '采购成本' },
                  ]}
                />
              </div>
              <ChartDonut
                segments={donutSegments}
                size={126}
                centerLabel={donutMetric === 'calls' ? '调用次数' : '采购成本'}
                ariaLabel="模型使用分布环形图"
                emptyText="当前时间窗暂无模型调用记录"
                valueFormatter={
                  donutMetric === 'calls'
                    ? (v) => v.toLocaleString()
                    : (v) => `¥${microsToYuanString(v)}`
                }
              />
            </section>
          </div>

          <section className="gw-panel">
            <div className="gw-panel-head">
              <Heading level={3} size="section">
                路由策略用量排行
              </Heading>
            </div>
            {profileRanks.length === 0 ? (
              <Text size="body" tone="muted">
                当前时间窗暂无路由策略调用记录
              </Text>
            ) : (
              <div className="gw-rank-list" role="list" aria-label="各路由策略用量排行">
                {profileRanks.map((item) => {
                  const label = item.profileDisplayName
                    ? item.profileArchived
                      ? `${item.profileDisplayName}（已归档）`
                      : item.profileDisplayName
                    : item.profileKey;
                  const widthPct = Math.max(4, Math.round((item.calls / rankMax) * 100));
                  return (
                    <div key={item.profileKey} className="gw-rank" role="listitem">
                      <span title={label}>{label}</span>
                      <div className="gw-rank-bar" aria-hidden="true">
                        <i style={{ width: `${widthPct}%` }} />
                      </div>
                      <b>{item.calls.toLocaleString()}</b>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
