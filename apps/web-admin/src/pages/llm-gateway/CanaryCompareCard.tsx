import { useCallback, useEffect, useState } from 'react';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  AlertDialog,
  Button,
  Heading,
  InlineCallout,
  SegmentedControl,
  SelectInput,
  Surface,
  Tag,
  Text,
  toast,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminCanaryCompareDto,
  type AdminCanaryLaneStatsDto,
  type AdminOverviewMetricsDto,
} from '../../api/model-gateway-api';

type ActiveCanaryItem = NonNullable<AdminOverviewMetricsDto['activeCanaryProfiles']>[number];

export interface CanaryCompareCardProps {
  readonly activeCanaryProfiles: readonly ActiveCanaryItem[];
  readonly windowKey: '24h' | '7d' | '30d';
  readonly trafficSource: 'all' | 'merchant' | 'platform';
  readonly canManageGateway: boolean;
  readonly onOpenProfileConfig: (profileKey: string) => void;
  readonly onDrilldownFallback: (profileKey: string) => void;
  readonly onMutated: () => void;
}

function formatBps(bps: number | null): string {
  if (bps === null) return '—';
  return `${(bps / 100).toFixed(1)}%`;
}

function formatMs(ms: number | null): string {
  if (ms === null) return '—';
  return `${ms.toLocaleString()} ms`;
}

function formatTpot(tpot: number | null): string {
  if (tpot === null) return '—';
  return `${tpot.toFixed(1)} tok/s`;
}

function formatAvgCost(micros: number | null): string {
  if (micros === null) return '—';
  return `¥${microsToYuanString(micros)}`;
}

const CANARY_START_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatStartedAt(iso: string | null): string {
  if (!iso) return '当前时间窗';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '当前时间窗';
  return `自 ${CANARY_START_FORMATTER.format(d).replace(/\//g, '-')} 起`;
}

function LaneMetricGrid({
  title,
  modelName,
  stats,
  isCanary,
  onClickFallback,
}: {
  readonly title: string;
  readonly modelName: string;
  readonly stats: AdminCanaryLaneStatsDto;
  readonly isCanary: boolean;
  readonly onClickFallback?: () => void;
}) {
  const rows = [
    { label: '调用量', value: stats.calls.toLocaleString() },
    { label: '成功率', value: formatBps(stats.successRateBps) },
    { label: '首字延迟 P95', value: formatMs(stats.ttftP95Ms) },
    { label: '输出吞吐 P50', value: formatTpot(stats.tpotP50TokensPerSec) },
    { label: '缓存命中率', value: formatBps(stats.cacheHitRateBps) },
    { label: 'JSON 修复率', value: formatBps(stats.jsonRepairRateBps) },
    { label: '单次均价', value: formatAvgCost(stats.avgCostCnyMicros) },
  ];

  return (
    <Surface
      tone={isCanary ? 'selected' : 'subtle'}
      radius="md"
      border="hairline"
      padding="md"
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-2">
            <Tag tone={isCanary ? 'blue' : 'gray'} size="sm">
              {title}
            </Tag>
            <Text size="body" weight="semibold" truncate>
              {modelName}
            </Text>
          </div>
        </div>
        {isCanary && stats.fallbackCalls > 0 && onClickFallback ? (
          <Button type="button" variant="text" size="sm" onClick={onClickFallback}>
            灰度回退 {stats.fallbackCalls} 次 →
          </Button>
        ) : isCanary ? (
          <Text size="label" tone="muted" mono>
            回退 0 次
          </Text>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4">
        {rows.map((r) => (
          <div key={r.label} className="space-y-0.5">
            <Text as="div" size="label" tone="muted">
              {r.label}
            </Text>
            <Text as="div" size="body" weight="semibold" mono>
              {r.value}
            </Text>
          </div>
        ))}
      </div>
    </Surface>
  );
}

/** 955 第三层：Canary 按档位主链 vs 灰度效果对比与安全切主/停止闭环 */
export function CanaryCompareCard({
  activeCanaryProfiles,
  windowKey,
  trafficSource,
  canManageGateway,
  onOpenProfileConfig,
  onDrilldownFallback,
  onMutated,
}: CanaryCompareCardProps) {
  const [selectedProfileKey, setSelectedProfileKey] = useState<string>(
    activeCanaryProfiles[0]?.profileKey ?? '',
  );
  const selectedMeta =
    activeCanaryProfiles.find((p) => p.profileKey === selectedProfileKey) ?? activeCanaryProfiles[0];

  const defaultTier: 'fixed' | 'fast' | 'pro' =
    selectedMeta?.routingMode === 'auto_tier'
      ? selectedMeta.hasFastCanary
        ? 'fast'
        : 'pro'
      : 'fixed';

  const [tier, setTier] = useState<'fixed' | 'fast' | 'pro'>(defaultTier);
  const [compare, setCompare] = useState<AdminCanaryCompareDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const [mutating, setMutating] = useState(false);

  useEffect(() => {
    if (!selectedMeta) return;
    if (selectedMeta.profileKey !== selectedProfileKey) {
      setSelectedProfileKey(selectedMeta.profileKey);
    }
    if (selectedMeta.routingMode === 'fixed' && tier !== 'fixed') {
      setTier('fixed');
    } else if (selectedMeta.routingMode === 'auto_tier' && tier === 'fixed') {
      setTier(selectedMeta.hasFastCanary ? 'fast' : 'pro');
    }
  }, [selectedMeta, selectedProfileKey, tier]);

  const loadCompare = useCallback(async () => {
    if (!selectedMeta) return;
    setLoading(true);
    try {
      const res = await adminModelGatewayApi.getCanaryCompare({
        profileKey: selectedMeta.profileKey,
        tier: selectedMeta.routingMode === 'fixed' ? 'fixed' : tier === 'fixed' ? 'fast' : tier,
        window: windowKey,
        trafficSource,
      });
      setCompare(res);
    } catch {
      setCompare(null);
    } finally {
      setLoading(false);
    }
  }, [selectedMeta, tier, windowKey, trafficSource]);

  useEffect(() => {
    void loadCompare();
  }, [loadCompare]);

  if (!selectedMeta) return null;

  const tierLabel = tier === 'fast' ? '极速档' : tier === 'pro' ? '旗舰档' : '';

  async function handlePromote() {
    if (!selectedMeta) return;
    setMutating(true);
    try {
      await adminModelGatewayApi.promoteCanary(selectedMeta.profileKey, tier);
      toast.success(`已将灰度模型切为「${selectedMeta.displayName}」${tierLabel}主模型，原主模型已顺延为第一备选`);
      setPromoteOpen(false);
      onMutated();
      void loadCompare();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '全量切主失败');
    } finally {
      setMutating(false);
    }
  }

  async function handleStop() {
    if (!selectedMeta) return;
    setMutating(true);
    try {
      await adminModelGatewayApi.stopCanary(selectedMeta.profileKey);
      toast.success(`已停止「${selectedMeta.displayName}」的灰度分流，全部流量回归主链`);
      setStopOpen(false);
      onMutated();
      void loadCompare();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '停止灰度失败');
    } finally {
      setMutating(false);
    }
  }

  return (
    <section className="gw-panel space-y-4" aria-label="灰度效果对比">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <Heading level={3} size="section">
            灰度效果对比
          </Heading>
          <div className="w-48">
            <SelectInput
              aria-label="选择灰度对比策略"
              value={selectedMeta.profileKey}
              onValueChange={setSelectedProfileKey}
              options={activeCanaryProfiles.map((p) => ({
                value: p.profileKey,
                label: p.displayName,
              }))}
            />
          </div>
          {selectedMeta.routingMode === 'auto_tier' ? (
            <SegmentedControl
              aria-label="选择灰度对比档位"
              size="sm"
              value={tier === 'fixed' ? 'fast' : tier}
              onValueChange={(v) => setTier(v as 'fast' | 'pro')}
              options={[
                { value: 'fast', label: '极速档' },
                { value: 'pro', label: '旗舰档' },
              ]}
            />
          ) : null}
          <Tag tone="wathet" size="sm">
            {formatStartedAt(compare?.startedAt ?? selectedMeta.canaryStartedAt)} ·{' '}
            {compare?.ruleSummary ?? `${selectedMeta.percent}% + ${selectedMeta.whitelistCount} 家测试商家`}
          </Tag>
        </div>

        {canManageGateway ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => onOpenProfileConfig(selectedMeta.profileKey)}
            >
              调整灰度
            </Button>
            {selectedMeta.enabled ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setStopOpen(true)}
                >
                  停止灰度
                </Button>
                {compare?.canaryModel ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setPromoteOpen(true)}
                  >
                    {tierLabel ? `${tierLabel}全量切主` : '全量切主'}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {loading && !compare ? (
        <Text size="body" tone="muted">
          正在加载本轮灰度对比数据…
        </Text>
      ) : compare ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <LaneMetricGrid
            title="主链"
            modelName={compare.primaryModel?.modelDisplayName ?? '未配置主模型'}
            stats={compare.primary}
            isCanary={false}
          />
          <LaneMetricGrid
            title="灰度"
            modelName={compare.canaryModel?.modelDisplayName ?? '该档未配置灰度模型'}
            stats={compare.canary}
            isCanary
            onClickFallback={() => onDrilldownFallback(selectedMeta.profileKey)}
          />
        </div>
      ) : null}

      <AlertDialog
        open={promoteOpen}
        onOpenChange={setPromoteOpen}
        title={`确认${tierLabel}全量切主`}
        description={`确认将「${compare?.canaryModel?.modelDisplayName ?? ''}」设为「${selectedMeta.displayName}」${tierLabel}的主模型？原主模型「${compare?.primaryModel?.modelDisplayName ?? ''}」将顺延为第一备选用于容灾兜底，并关闭当前灰度。进行中会话将在粘滞热窗内平滑过渡，新会话立即生效。`}
        confirmLabel="确认全量切主"
        loading={mutating}
        onConfirm={handlePromote}
      >
        {compare && (compare.lowSampleWarning || compare.highFallbackWarning) ? (
          <InlineCallout tone="warn">
            {compare.lowSampleWarning ? '当前灰度样本量不足 50 次，统计波动较大；' : ''}
            {compare.highFallbackWarning ? '当前灰度回退率超过 5%，建议排查异常后再切主。' : ''}
          </InlineCallout>
        ) : null}
      </AlertDialog>

      <AlertDialog
        open={stopOpen}
        onOpenChange={setStopOpen}
        title="确认停止灰度分流"
        description={`确认停止「${selectedMeta.displayName}」的灰度分流？停止后全部流量将立即回归主链。`}
        confirmLabel="确认停止灰度"
        tone="danger"
        loading={mutating}
        onConfirm={handleStop}
      />
    </section>
  );
}
