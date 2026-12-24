import { useCallback, useEffect, useRef, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  ChartDistributionBar,
  ChartDonut,
  ChartTrend,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Surface,
  Text,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminModelAssetDto,
  type AdminOverviewMetricsDto,
  type AdminRoutingProfileDto,
} from '../../api/model-gateway-api';
import {
  formatAsyncSuccessRate,
  formatGatewayFallbackRate,
  formatGatewayLatencyMs,
  formatGatewaySuccessRate,
} from './gateway-formatters';
import { CanaryCompareCard } from './CanaryCompareCard';

function formatModelDisplayName(modelKey: string): string {
  return modelKey.split('.').slice(2).join('.') || modelKey;
}

function formatBps(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return '—';
  return `${(bps / 100).toFixed(1)}%`;
}

export interface OverviewTabProps {
  readonly allProfiles?: readonly AdminRoutingProfileDto[];
  readonly allModels?: readonly AdminModelAssetDto[];
  readonly canManageGateway?: boolean;
  /** 外部策略/资产变更后递增，驱动大盘指标与灰度对比区自动刷新 */
  readonly refreshSeq?: number;
  readonly onActiveAsyncCountChange?: (count: number) => void;
  readonly onJumpToAsyncJobs?: (opts?: { activeOnly?: boolean; jobId?: string }) => void;
  readonly onJumpToInvocations?: (opts?: {
    profileKey?: string;
    trafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
    status?: 'FAILED' | 'SUCCEEDED' | 'ABORTED';
  }) => void;
  readonly onJumpToProviders?: () => void;
  readonly onOpenProfileConfig?: (profileKey?: string) => void;
  readonly onGatewayMutated?: () => void;
}

/** Tab 1：955 3 层精细观测大盘（核心 KPI + 体验缓存护航条 + 趋势分布/路由治理/软故障/策略排行 + 按需灰度对比） */
export function OverviewTab({
  allProfiles = [],
  allModels = [],
  canManageGateway = false,
  refreshSeq = 0,
  onActiveAsyncCountChange,
  onJumpToAsyncJobs,
  onJumpToInvocations,
  onJumpToProviders,
  onOpenProfileConfig,
  onGatewayMutated,
}: OverviewTabProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [profileKeyFilter, setProfileKeyFilter] = useState<string>('');
  const [modelKeyFilter, setModelKeyFilter] = useState<string>('');
  const [donutMetric, setDonutMetric] = useState<'calls' | 'cost'>('calls');

  const [metrics, setMetrics] = useState<AdminOverviewMetricsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setError(null);
    try {
      const mRes = await adminModelGatewayApi.getOverviewMetrics({
        window: windowKey,
        trafficSource,
        ...(profileKeyFilter ? { profileKey: profileKeyFilter } : {}),
        ...(modelKeyFilter ? { modelKey: modelKeyFilter } : {}),
      });
      if (seq !== reqSeqRef.current) return;
      setMetrics(mRes);
      onActiveAsyncCountChange?.(mRes.kpis.activeAsyncJobsCount ?? 0);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '加载模型运行大盘失败');
    }
  }, [windowKey, trafficSource, profileKeyFilter, modelKeyFilter, onActiveAsyncCountChange]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshSeq]);

  const k = metrics?.kpis;
  const exp = metrics?.experienceKpis;
  const gov = metrics?.governance;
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
  const activeCanaryProfiles = metrics?.activeCanaryProfiles ?? [];

  const failedCalls = k?.failedCalls ?? 0;
  const kpi = [
    {
      label: '总调用次数',
      value: (k?.totalCalls ?? 0).toLocaleString(),
      sub: hasCalls
        ? `故障切换率 ${formatGatewayFallbackRate(k!.totalCalls, k!.fallbackRateBps)}`
        : '暂无切换',
    },
    {
      label: '失败次数',
      value: failedCalls.toLocaleString(),
      sub: failedCalls > 0 ? '查看失败明细' : hasCalls ? '近窗无失败调用' : '暂无调用记录',
      alert: failedCalls > 0,
      jumpFailed: failedCalls > 0,
    },
    {
      label: '整体成功率',
      value: formatGatewaySuccessRate(k?.totalCalls, k?.successRateBps),
      sub: hasCalls
        ? `失败 ${failedCalls.toLocaleString()} 次 · 异步成功 ${formatAsyncSuccessRate(k!.asyncFinished24h, k!.asyncSuccessRate24h)}`
        : '暂无调用记录',
    },
    {
      label: 'P95 总耗时',
      value: formatGatewayLatencyMs(k?.totalCalls, k?.p95LatencyMs),
      sub: hasCalls ? '全链路响应耗时' : '暂无调用记录',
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
  ];

  const expStrip = [
    {
      label: '首字延迟 TTFT (P50 / P95)',
      value:
        exp?.ttftP50Ms !== null && exp?.ttftP50Ms !== undefined
          ? `${exp.ttftP50Ms} / ${exp.ttftP95Ms ?? '—'} ms`
          : '—',
      sub: exp?.ttftP50Ms !== null && exp?.ttftP50Ms !== undefined ? '流式对话首字响应' : '无流式调用样本',
    },
    {
      label: '输出吞吐中位数',
      value:
        exp?.tpotP50TokensPerSec !== null && exp?.tpotP50TokensPerSec !== undefined
          ? `${exp.tpotP50TokensPerSec.toFixed(1)} tok/s`
          : '—',
      sub: exp?.tpotP50TokensPerSec !== null && exp?.tpotP50TokensPerSec !== undefined ? '含思考 Token' : '无有效吞吐样本',
    },
    {
      label: '提示词缓存命中与净节省',
      value: formatBps(exp?.cacheHitRateBps),
      sub:
        exp?.cacheNetSavingsMicros !== null && exp?.cacheNetSavingsMicros !== undefined
          ? `估算净省 ¥${microsToYuanString(exp.cacheNetSavingsMicros)}`
          : '暂无已配价缓存样本',
    },
    {
      label: '会话粘滞命中率',
      value: formatBps(exp?.stickyHitRateBps),
      sub:
        exp && exp.stickyEligibleCalls > 0
          ? `命中 ${exp.stickyHitCalls.toLocaleString()} / ${exp.stickyEligibleCalls.toLocaleString()} 次`
          : '无启用粘滞的会话调用',
    },
  ] as const;

  const tierSegments = gov
    ? [
        { key: 'fast', label: '极速档', value: gov.tierBreakdown.fastCalls, colorIndex: 1 as const },
        { key: 'pro', label: '旗舰档', value: gov.tierBreakdown.proCalls, colorIndex: 2 as const },
      ]
    : [];

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <div className="w-32">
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
        <div className="w-32">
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
        <div className="w-44">
          <SelectInput
            aria-label="按路由策略筛选"
            value={profileKeyFilter}
            onValueChange={setProfileKeyFilter}
            options={[
              { value: '', label: '全部路由策略' },
              ...allProfiles.map((p) => ({ value: p.profileKey, label: p.displayName })),
            ]}
          />
        </div>
        <div className="w-44">
          <SelectInput
            aria-label="按模型筛选"
            value={modelKeyFilter}
            onValueChange={setModelKeyFilter}
            options={[
              { value: '', label: '全部模型' },
              ...allModels.map((m) => ({ value: m.modelKey, label: m.displayName })),
            ]}
          />
        </div>
        <div className="gw-tools-grow">
          {canManageGateway && onOpenProfileConfig ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onOpenProfileConfig(profileKeyFilter || undefined)}
            >
              {profileKeyFilter ? '编辑该策略' : '配置策略灰度与粘滞'}
            </Button>
          ) : null}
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
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新数据
          </Button>
        </div>
      </div>

      {error ? (
        <InlineCallout tone="error">
          <div className="flex items-center justify-between gap-3">
            <span>{error}</span>
            <Button type="button" variant="text" size="sm" onClick={() => void loadData()}>
              重试
            </Button>
          </div>
        </InlineCallout>
      ) : null}

      {/* 第一层 A：核心运行 KPI，失败次数单独露出便于一眼发现异常 */}
      <section className="gw-metrics-panel" aria-label="核心运行指标">
        <div className="gw-metrics">
          {kpi.map((item) => (
            <div
              key={item.label}
              className={'alert' in item && item.alert ? 'gw-metric gw-metric-alert' : 'gw-metric'}
            >
              <span className="gw-metric-label">{item.label}</span>
              <strong className="gw-metric-value">{item.value}</strong>
              {'jumpFailed' in item && item.jumpFailed && onJumpToInvocations ? (
                <Button
                  type="button"
                  variant="danger-ghost"
                  size="sm"
                  onClick={() => onJumpToInvocations({ status: 'FAILED' })}
                >
                  {item.sub}
                </Button>
              ) : (
                <span className="gw-metric-sub">{item.sub}</span>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 第一层 B：体验与缓存护航条（4 格）；失败次数只在上方 KPI 露出 */}
      <Surface
        as="section"
        aria-label="体验与缓存护航指标"
        tone="plain"
        radius="lg"
        border="hairline"
        padding="md"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        {expStrip.map((item) => (
          <div key={item.label} className="space-y-1">
            <Text as="div" size="label" tone="muted">
              {item.label}
            </Text>
            <Text as="div" size="heading" weight="semibold" mono>
              {item.value}
            </Text>
            <Text as="div" size="label" tone="subtle">
              {item.sub}
            </Text>
          </div>
        ))}
      </Surface>

      {!hasCalls ? (
        <section className="gw-panel">
          <div className="gw-zero">
            当前筛选条件下暂无调用记录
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
          {/* 第二层上：趋势 + 分布 */}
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

          {/* 第二层下：路由治理与软故障 + 策略体验排行 */}
          <div className="gw-duo">
            <section className="gw-panel space-y-4" aria-label="路由治理与软故障">
              <div className="gw-panel-head">
                <Heading level={3} size="section">
                  路由治理与软故障
                </Heading>
              </div>

              {/* 1. 智能分级占比 */}
              <div className="space-y-1.5">
                <Text as="div" size="label" tone="muted">
                  智能分级档位占比
                </Text>
                {gov && gov.tierBreakdown.totalAutoTierCalls > 0 ? (
                  <ChartDistributionBar
                    segments={tierSegments}
                    unit="次"
                    ariaLabel="智能分级极速档与旗舰档占比"
                  />
                ) : (
                  <Text as="div" size="label" tone="subtle">
                    当前筛选无智能分级调用
                  </Text>
                )}
              </div>

              {/* 2. 轻量语义复杂度分流（JEV）专项观测 */}
              <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Text size="label" weight="medium">
                    轻量语义复杂度分流（JEV）
                  </Text>
                  {gov && gov.jevObservability.fallbackCalls > 0 && onJumpToInvocations ? (
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() =>
                        onJumpToInvocations({
                          profileKey: profileKeyFilter || undefined,
                          trafficLane: 'jev_fallback',
                        })
                      }
                    >
                      查看降级明细 →
                    </Button>
                  ) : null}
                </div>
                {gov && gov.jevObservability.totalCalls > 0 ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <Text size="label" tone="muted" mono>
                      裁决 {gov.jevObservability.totalCalls} 次（极速 {gov.jevObservability.fastCalls} / 旗舰{' '}
                      {gov.jevObservability.proCalls}）
                    </Text>
                    <Text size="label" tone="muted" mono>
                      P95 {gov.jevObservability.p95LatencyMs ?? '—'} ms
                    </Text>
                    <Text
                      size="label"
                      tone={gov.jevObservability.fallbackCalls > 0 ? 'warning' : 'muted'}
                      mono
                    >
                      降级 {formatBps(gov.jevObservability.fallbackRateBps)} ({gov.jevObservability.fallbackCalls} 次)
                    </Text>
                  </div>
                ) : (
                  <Text size="label" tone="subtle">
                    当前筛选暂无语义分流记录
                  </Text>
                )}
              </Surface>

              {/* 3. 容灾切备与灰度回退 */}
              <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <Text size="label" weight="medium">
                    容灾切备与灰度回退
                  </Text>
                  {gov && gov.failover.canaryFallbackCalls > 0 && onJumpToInvocations ? (
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() =>
                        onJumpToInvocations({
                          profileKey: profileKeyFilter || undefined,
                          trafficLane: 'canary_fallback',
                        })
                      }
                    >
                      查看回退明细 →
                    </Button>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <Text size="label" tone="muted" mono>
                    主链切备 {formatBps(gov?.failover.primaryFallbackRateBps)} ({gov?.failover.primaryFallbackCalls ?? 0}{' '}
                    次)
                  </Text>
                  <Text
                    size="label"
                    tone={(gov?.failover.canaryFallbackCalls ?? 0) > 0 ? 'warning' : 'muted'}
                    mono
                  >
                    灰度回退 {formatBps(gov?.failover.canaryFallbackRateBps)} ({gov?.failover.canaryFallbackCalls ?? 0}{' '}
                    次)
                  </Text>
                </div>
              </Surface>

              {/* 4. 结构化输出 JSON 修复率 */}
              <Surface tone="plain" radius="md" border="hairline" padding="sm" className="space-y-1">
                <Text as="div" size="label" weight="medium">
                  结构化输出 JSON 修复率
                </Text>
                {gov && gov.jsonRepair.totalEligibleCalls > 0 ? (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <Text size="label" weight="semibold" mono>
                      总修复 {formatBps(gov.jsonRepair.totalRateBps)} ({gov.jsonRepair.totalRepairedCalls}/
                      {gov.jsonRepair.totalEligibleCalls})
                    </Text>
                    <Text size="label" tone="muted" mono>
                      L1 {formatBps(gov.jsonRepair.l1RateBps)} · L2 {formatBps(gov.jsonRepair.l2RateBps)} · L3{' '}
                      {formatBps(gov.jsonRepair.l3RateBps)}
                    </Text>
                  </div>
                ) : (
                  <Text size="label" tone="subtle">
                    当前筛选无结构化输出样本
                  </Text>
                )}
              </Surface>
            </section>

            {/* 策略体验排行 */}
            <section className="gw-panel space-y-3" aria-label="策略体验排行">
              <div className="gw-panel-head">
                <Heading level={3} size="section">
                  策略体验排行
                </Heading>
                <Text size="label" tone="muted">
                  点击策略行下钻明细
                </Text>
              </div>
              {profileRanks.length === 0 ? (
                <Text size="body" tone="muted">
                  当前时间窗暂无路由策略调用记录
                </Text>
              ) : (
                <div className="space-y-1.5">
                  {profileRanks.map((item) => {
                    const label = item.profileDisplayName
                      ? item.profileArchived
                        ? `${item.profileDisplayName}（已归档）`
                        : item.profileDisplayName
                      : item.profileKey;
                    return (
                      <Surface
                        key={item.profileKey}
                        tone="plain"
                        radius="md"
                        border="hairline"
                        padding="sm"
                        className="flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <Button
                            type="button"
                            variant="text"
                            size="sm"
                            onClick={() =>
                              onJumpToInvocations?.({
                                profileKey: item.profileKey === '直连指定模型' ? undefined : item.profileKey,
                              })
                            }
                          >
                            {label}
                          </Button>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                          <Text size="label" tone="muted" mono>
                            {item.calls.toLocaleString()} 次
                          </Text>
                          <Text size="label" tone="muted" mono>
                            TTFT P95 {item.ttftP95Ms !== null && item.ttftP95Ms !== undefined ? `${item.ttftP95Ms}ms` : '—'}
                          </Text>
                          <Text size="label" tone="muted" mono>
                            缓存 {formatBps(item.cacheHitRateBps)}
                          </Text>
                          <Text size="label" weight="medium" mono>
                            ¥{microsToYuanString(item.costMicros)}
                          </Text>
                        </div>
                      </Surface>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}

      {/* 第三层：按需显隐的灰度效果对比区 */}
      {activeCanaryProfiles.length > 0 ? (
        <CanaryCompareCard
          activeCanaryProfiles={activeCanaryProfiles}
          windowKey={windowKey}
          trafficSource={trafficSource}
          canManageGateway={canManageGateway}
          onOpenProfileConfig={(pk) => onOpenProfileConfig?.(pk)}
          onDrilldownFallback={(pk) =>
            onJumpToInvocations?.({ profileKey: pk, trafficLane: 'canary_fallback' })
          }
          onMutated={() => {
            void loadData();
            onGatewayMutated?.();
          }}
        />
      ) : null}
    </div>
  );
}
