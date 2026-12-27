import { OFFICIAL_AI_AGENT_CATALOG } from '@lingshu/shared';
import {
  Button,
  Card,
  ChartTrend,
  Heading,
  MetricCapsule,
  SegmentedControl,
  SelectInput,
  Skeleton,
  Surface,
  Text,
  toast,
} from '@lingshu/ui';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  adminAgentObservabilityApi,
  type AdminObservabilityResponse,
} from '../../api/agent-observability-api';
import { AnomalyRankingSection } from './AnomalyRankingSection';
import { formatBucketLabel, formatDurationMs, formatRatePct } from './observability-helpers';

const AGENT_FILTER_OPTIONS = [
  { value: 'ALL', label: '全部数字员工' },
  ...Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(([code, meta]) => ({
    value: code,
    label: meta.name,
  })),
];

type TrendMetricKey = 'runs' | 'latency' | 'credits' | 'approvals';

export function ObservabilityDashboardTab({
  onDrillDown,
}: {
  readonly onDrillDown: (filter: {
    readonly agentCode?: string;
    readonly toolName?: string;
    readonly hasError?: boolean;
  }) => void;
}) {
  const [windowDays, setWindowDays] = useState<'1' | '7' | '30'>('7');
  const [agentCode, setAgentCode] = useState('ALL');
  const [trendTab, setTrendTab] = useState<TrendMetricKey>('runs');
  const [loading, setLoading] = useState(true);
  const [obs, setObs] = useState<AdminObservabilityResponse | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - Number(windowDays) * 24 * 60 * 60 * 1_000);
      const data = await adminAgentObservabilityApi.getObservability({
        from: from.toISOString(),
        to: to.toISOString(),
        granularity: windowDays === '1' ? 'hour' : 'day',
        agentCode: agentCode === 'ALL' ? undefined : agentCode,
      });
      setObs(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载 Agent 运行大盘失败');
    } finally {
      setLoading(false);
    }
  }, [windowDays, agentCode]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const s = obs?.summary;
  const granularity = windowDays === '1' ? 'hour' : 'day';
  const chartData = useMemo(
    () =>
      (obs?.series ?? []).map((pt) => ({
        ...pt,
        label: formatBucketLabel(pt.bucketAt, granularity),
      })),
    [obs?.series, granularity],
  );

  const cacheHitRate = s ? formatRatePct(s.totalCacheHitTokens, s.totalInputTokens) : '—';
  const avgSteps = s && s.totalRuns > 0 ? `${(s.avgStepsX100 / 100).toFixed(1)} 步` : '—';
  const hitlAcceptRate = s
    ? formatRatePct(s.approvedCount + s.approvedWithEditsCount, s.totalApprovals)
    : '—';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SelectInput
            aria-label="按数字员工筛选大盘"
            value={agentCode}
            onValueChange={setAgentCode}
            options={AGENT_FILTER_OPTIONS}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="统计时间范围"
            size="sm"
            value={windowDays}
            onValueChange={(v) => setWindowDays(v as '1' | '7' | '30')}
            options={[
              { value: '1', label: '近 24 小时' },
              { value: '7', label: '近 7 天' },
              { value: '30', label: '近 30 天' },
            ]}
          />
          <Button variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
      </div>

      {loading && !obs ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCapsule
            label="任务完成率"
            value={s ? formatRatePct(s.completedRuns, s.totalRuns) : '—'}
            subText={`总执行 ${s?.totalRuns ?? 0} 轮 · 完成 ${s?.completedRuns ?? 0} 轮`}
          />
          <MetricCapsule
            label="工具成功率"
            value={s ? formatRatePct(s.totalToolSuccesses, s.totalToolCalls) : '—'}
            subText={`总调用 ${s?.totalToolCalls ?? 0} 次 · 平均 ${avgSteps}`}
          />
          <MetricCapsule
            label="首字响应 P95"
            value={s && s.totalRuns > 0 ? formatDurationMs(s.ttftP95Ms) : '—'}
            subText={`中位数 ${formatDurationMs(s?.ttftP50Ms)} · 总耗时 P95 ${formatDurationMs(s?.durationP95Ms)}`}
          />
          <MetricCapsule
            label="累计消耗积分"
            value={s ? s.totalConsumedCredits.toLocaleString('zh-CN') : '—'}
            subText={`无效损耗 ${(s?.totalWastedCredits ?? 0).toLocaleString('zh-CN')} 点`}
          />
        </div>
      )}

      {s ? (
        <Surface tone="plain" border="hairline" padding="sm">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="space-y-0.5">
              <div>
                <Text size="label" tone="muted">
                  提示词缓存命中率
                </Text>
              </div>
              <div>
                <Text size="body" weight="semibold" className="tabular-nums">
                  {cacheHitRate}
                </Text>
              </div>
            </div>
            <div className="space-y-0.5">
              <div>
                <Text size="label" tone="muted">
                  异常中止拆解
                </Text>
              </div>
              <div>
                <Text size="label" className="tabular-nums">
                  用户取消 {s.userAbortedRuns} · 强杀 {s.adminKilledRuns} · 断连 {s.clientDisconnectedRuns}
                </Text>
              </div>
            </div>
            <div className="space-y-0.5">
              <div>
                <Text size="label" tone="muted">
                  人工审批采纳率
                </Text>
              </div>
              <div>
                <Text size="body" weight="semibold" className="tabular-nums">
                  {hitlAcceptRate}
                </Text>
              </div>
            </div>
            <div className="space-y-0.5">
              <div>
                <Text size="label" tone="muted">
                  审批分布（共 {s.totalApprovals} 次）
                </Text>
              </div>
              <div>
                <Text size="label" className="tabular-nums">
                  直通 {s.approvedCount} · 改写 {s.approvedWithEditsCount} · 拒绝 {s.rejectedCount} · 超时 {s.expiredCount}
                </Text>
              </div>
            </div>
          </div>
        </Surface>
      ) : null}

      <Card>
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Heading level={4}>运行趋势分析</Heading>
            <SegmentedControl
              aria-label="选择趋势图维度"
              size="sm"
              value={trendTab}
              onValueChange={(v) => setTrendTab(v as TrendMetricKey)}
              options={[
                { value: 'runs', label: '执行量与异常' },
                { value: 'latency', label: '首字耗时 P95' },
                { value: 'credits', label: '积分与损耗' },
                { value: 'approvals', label: '审批质量' },
              ]}
            />
          </div>

          {trendTab === 'runs' ? (
            <ChartTrend
              ariaLabel="执行量与异常趋势"
              data={chartData}
              xKey="label"
              xFormatter={(v) => v}
              series={[
                { key: 'totalRuns', label: '总轮次', colorIndex: 1 },
                { key: 'completedRuns', label: '已完成', colorIndex: 2 },
                { key: 'abortedRuns', label: '中止/强杀', colorIndex: 5, dashed: true },
              ]}
              emptyText="所选时间窗内暂无执行趋势数据"
            />
          ) : trendTab === 'latency' ? (
            <ChartTrend
              ariaLabel="首字响应 P95 趋势"
              data={chartData}
              xKey="label"
              xFormatter={(v) => v}
              valueFormatter={(v) => formatDurationMs(v)}
              series={[{ key: 'ttftP95Ms', label: '首字响应 P95', colorIndex: 1 }]}
              emptyText="所选时间窗内暂无耗时趋势数据"
            />
          ) : trendTab === 'credits' ? (
            <ChartTrend
              ariaLabel="积分消耗与无效损耗趋势"
              data={chartData}
              xKey="label"
              xFormatter={(v) => v}
              series={[
                { key: 'consumedCredits', label: '消耗积分', colorIndex: 1 },
                { key: 'wastedCredits', label: '无效损耗', colorIndex: 5, dashed: true },
              ]}
              emptyText="所选时间窗内暂无积分消耗数据"
            />
          ) : (
            <ChartTrend
              ariaLabel="人工审批质量趋势"
              data={chartData}
              xKey="label"
              xFormatter={(v) => v}
              series={[
                { key: 'approvedCount', label: '直接通过', colorIndex: 2 },
                { key: 'approvedWithEditsCount', label: '改写后通过', colorIndex: 1 },
                { key: 'rejectedCount', label: '拒绝', colorIndex: 5, dashed: true },
              ]}
              emptyText="所选时间窗内暂无审批趋势数据"
            />
          )}
        </div>
      </Card>

      <AnomalyRankingSection
        agents={obs?.topAnomalies.agents ?? []}
        tools={obs?.topAnomalies.tools ?? []}
        onDrillDown={onDrillDown}
      />
    </div>
  );
}
