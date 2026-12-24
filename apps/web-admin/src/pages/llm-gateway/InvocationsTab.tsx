import { useCallback, useEffect, useState } from 'react';
import {
  MODEL_BILLING_MODE_LABELS,
  type ModelBillingMode,
  type ModelInvocationStatus,
} from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  DataTable,
  InlineCallout,
  Pagination,
  SelectInput,
  StatusBadge,
  Surface,
  Tag,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import {
  adminModelGatewayApi,
  type AdminInvocationSummaryDto,
  type AdminSessionSummaryDto,
} from '../../api/model-gateway-api';
import { InvocationDetailModal } from './InvocationDetailModal';

const DEFAULT_PAGE_SIZE = 10;

const CAPABILITY_FAMILY_OPTIONS = [
  { value: '__all__', label: '全部能力类型' },
  { value: 'chat.invoke', label: '同步对话' },
  { value: 'chat.stream', label: '流式对话' },
  { value: 'embedding.embedBatch', label: '批量向量化' },
  { value: 'embedding.embed', label: '单条向量化' },
  { value: 'rerank.rerank', label: '结果重排' },
  { value: 'ocr.parse', label: '文档解析' },
  { value: 'moderation.check', label: '内容安全审核' },
  { value: 'media.image_gen', label: '图像生成' },
  { value: 'media.video_gen', label: '视频生成' },
  { value: 'speech.asr', label: '语音转写' },
  { value: 'speech.tts', label: '语音合成' },
];

const BILLING_MODE_OPTIONS = [
  { value: '__all__', label: '全部结算方式' },
  { value: 'CREDIT_HOLD_COMMIT', label: MODEL_BILLING_MODE_LABELS.CREDIT_HOLD_COMMIT },
  { value: 'AGGREGATED_SUB_CALL', label: MODEL_BILLING_MODE_LABELS.AGGREGATED_SUB_CALL },
  { value: 'COST_ONLY', label: MODEL_BILLING_MODE_LABELS.COST_ONLY },
];

const TRAFFIC_LANE_OPTIONS = [
  { value: 'all', label: '全部泳道' },
  { value: 'primary', label: '主链' },
  { value: 'canary', label: '灰度' },
  { value: 'canary_fallback', label: '灰度回退' },
  { value: 'jev_fallback', label: '语义分流降级' },
];

const STATUS_FILTER_OPTIONS = [
  { value: '__all__', label: '全部状态' },
  { value: 'SUCCEEDED', label: '成功' },
  { value: 'FAILED', label: '失败' },
  { value: 'ABORTED', label: '已中止' },
];

function formatTtftLatency(ttftMs: number | null, totalLatencyMs: number): string {
  const ttft = ttftMs !== null ? String(ttftMs) : '—';
  return `${ttft} / ${totalLatencyMs} ms`;
}

function formatModelDisplayName(modelKey: string): string {
  return modelKey.split('.').slice(2).join('.') || modelKey;
}

export interface InvocationsTabProps {
  readonly initialProfileKey?: string;
  readonly initialTrafficLane?: 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback';
  readonly initialStatus?: ModelInvocationStatus;
  readonly focusSeq?: number;
  readonly onJumpToAsyncJobs?: (opts?: { activeOnly?: boolean; jobId?: string }) => void;
}

/** Tab 4：调用明细（955 统一链路/会话/轮次检索 + 会话聚合摘要条 + 流量泳道与粘滞标识） */
export function InvocationsTab({
  initialProfileKey,
  initialTrafficLane,
  initialStatus,
  focusSeq = 0,
  onJumpToAsyncJobs,
}: InvocationsTabProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [profileKeyFilter, setProfileKeyFilter] = useState<string>(initialProfileKey ?? '');
  const [capabilityFilter, setCapabilityFilter] = useState('__all__');
  const [billingModeFilter, setBillingModeFilter] = useState<'__all__' | ModelBillingMode>('__all__');
  const [trafficLaneFilter, setTrafficLaneFilter] = useState<
    'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback'
  >(initialTrafficLane ?? 'all');
  const [statusFilter, setStatusFilter] = useState<'__all__' | ModelInvocationStatus>(
    initialStatus ?? '__all__',
  );
  const [keywordFilter, setKeywordFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [logs, setLogs] = useState<readonly AdminInvocationSummaryDto[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [sessionSummary, setSessionSummary] = useState<AdminSessionSummaryDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  useEffect(() => {
    if (focusSeq <= 0) return;
    setProfileKeyFilter(initialProfileKey ?? '');
    setTrafficLaneFilter(initialTrafficLane ?? 'all');
    setStatusFilter(initialStatus ?? '__all__');
    setPage(1);
  }, [focusSeq, initialProfileKey, initialTrafficLane, initialStatus]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const lRes = await adminModelGatewayApi.listInvocations({
        page,
        pageSize,
        window: windowKey,
        trafficSource,
        profileKey: profileKeyFilter || undefined,
        capabilityFamily: capabilityFilter === '__all__' ? undefined : capabilityFilter,
        billingMode: billingModeFilter === '__all__' ? undefined : billingModeFilter,
        trafficLane: trafficLaneFilter === 'all' ? undefined : trafficLaneFilter,
        status: statusFilter === '__all__' ? undefined : statusFilter,
        keyword: keywordFilter.trim() || undefined,
      });
      setLogs(lRes.items);
      setTotalLogs(lRes.pagination.total);
      setSessionSummary(lRes.sessionSummary ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载模型调用明细失败');
    } finally {
      setLoading(false);
    }
  }, [
    windowKey,
    trafficSource,
    profileKeyFilter,
    capabilityFilter,
    billingModeFilter,
    trafficLaneFilter,
    statusFilter,
    page,
    pageSize,
    keywordFilter,
  ]);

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
      header: '策略 / 泳道',
      cell: (r) => {
        const isCanary = r.trafficLane === 'canary';
        return (
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Text size="label">
                {r.profileDisplayName
                  ? r.profileArchived
                    ? `${r.profileDisplayName}（已归档）`
                    : r.profileDisplayName
                  : r.profileKey ?? '指定模型'}
              </Text>
              {r.resolvedTier ? (
                <Tag tone={r.resolvedTier === 'pro' ? 'blue' : 'gray'} size="sm">
                  {r.resolvedTier === 'pro' ? '旗舰' : '极速'}
                </Tag>
              ) : null}
              {isCanary ? (
                <Tag tone={r.canaryFallback ? 'orange' : 'blue'} size="sm">
                  {r.canaryFallback ? '灰度回退' : '灰度'}
                </Tag>
              ) : r.stickyHit === true ? (
                <Tag tone="turquoise" size="sm">
                  粘滞
                </Tag>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {r.profileKey ? (
                <Text size="label" tone="muted" mono>
                  {r.profileKey}
                </Text>
              ) : null}
              {r.agentTraceJson?.turnId ? (
                <Text size="label" tone="subtle" mono>
                  {r.agentTraceJson.turnId}
                  {r.agentTraceJson.stepSeq !== undefined ? ` · #${r.agentTraceJson.stepSeq}` : ''}
                </Text>
              ) : null}
            </div>
          </div>
        );
      },
    },
    {
      key: 'modelKey',
      header: '执行模型',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="label">
              {r.modelDisplayName
                ? r.modelArchived
                  ? `${r.modelDisplayName}（已归档）`
                  : r.modelDisplayName
                : formatModelDisplayName(r.modelKey)}
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted" mono>
              {r.modelKey}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'tenantName',
      header: '归属租户',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="label">{r.tenantName ?? r.tenantId}</Text>
          </div>
          <div>
            <Text size="label" tone="muted" mono>
              {r.tenantId}
            </Text>
          </div>
        </div>
      ),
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
      header: 'TTFT / 总耗时',
      numeric: true,
      cell: (r) => (
        <Text size="label" mono>
          {formatTtftLatency(r.ttftMs, r.totalLatencyMs)}
        </Text>
      ),
    },
    {
      key: 'cost',
      header: '采购成本 / 积分',
      numeric: true,
      cell: (r) => (
        <Text size="label" mono>
          ¥{microsToYuanString(r.costCnyMicros)} /{' '}
          {r.billingMode === 'AGGREGATED_SUB_CALL'
            ? `归因 ${r.computedPoints ?? 0} 点`
            : `${r.chargedPoints} 点`}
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

  return (
    <div className="gw-stage">
      <div className="gw-tools">
        <div className="w-32">
          <SelectInput
            aria-label="调用明细时间窗"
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
        </div>
        <div className="w-32">
          <SelectInput
            aria-label="调用明细流量来源"
            value={trafficSource}
            onValueChange={(v) => {
              setTrafficSource(v as 'all' | 'merchant' | 'platform');
              setPage(1);
            }}
            options={[
              { value: 'all', label: '全部流量' },
              { value: 'merchant', label: '商家计费' },
              { value: 'platform', label: '平台内部' },
            ]}
          />
        </div>
        <div className="w-32">
          <SelectInput
            aria-label="按调用状态筛选"
            value={statusFilter}
            onValueChange={(v) => {
              setStatusFilter(v as '__all__' | ModelInvocationStatus);
              setPage(1);
            }}
            options={STATUS_FILTER_OPTIONS}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按流量泳道筛选"
            value={trafficLaneFilter}
            onValueChange={(v) => {
              setTrafficLaneFilter(v as 'all' | 'primary' | 'canary' | 'canary_fallback' | 'jev_fallback');
              setPage(1);
            }}
            options={TRAFFIC_LANE_OPTIONS}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按能力类型筛选"
            value={capabilityFilter}
            onValueChange={(v) => {
              setCapabilityFilter(v);
              setPage(1);
            }}
            options={CAPABILITY_FAMILY_OPTIONS}
          />
        </div>
        <div className="w-36">
          <SelectInput
            aria-label="按结算方式筛选"
            value={billingModeFilter}
            onValueChange={(v) => {
              setBillingModeFilter(v as '__all__' | ModelBillingMode);
              setPage(1);
            }}
            options={BILLING_MODE_OPTIONS}
          />
        </div>
        <div className="min-w-48 flex-1 sm:max-w-64">
          <TextInput
            name="keywordFilter"
            autoComplete="off"
            spellCheck={false}
            aria-label="按链路、会话或轮次标识检索"
            placeholder="搜索链路 / 会话 / 轮次 ID…"
            value={keywordFilter}
            onChange={(e) => {
              setKeywordFilter(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div className="gw-tools-grow">
          {profileKeyFilter ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setProfileKeyFilter('');
                setPage(1);
              }}
            >
              清除策略筛选 ({profileKeyFilter})
            </Button>
          ) : null}
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新
          </Button>
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      {/* 955 FR-08：会话/轮次聚合摘要条（COPY-09） */}
      {sessionSummary ? (
        <Surface
          tone="selected"
          radius="md"
          border="hairline"
          padding="sm"
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <Text size="label">
            当前{sessionSummary.matchType === 'session' ? '会话' : '轮次'}检索共{' '}
            <Text weight="semibold" mono>
              {sessionSummary.totalCalls}
            </Text>{' '}
            次调用 · 缓存命中率{' '}
            <Text weight="semibold" mono>
              {sessionSummary.cacheHitRateBps !== null
                ? `${(sessionSummary.cacheHitRateBps / 100).toFixed(1)}%`
                : '—'}
            </Text>{' '}
            · 总输入{' '}
            <Text weight="semibold" mono>
              {sessionSummary.totalInputTokens.toLocaleString()}
            </Text>{' '}
            / 输出{' '}
            <Text weight="semibold" mono>
              {sessionSummary.totalOutputTokens.toLocaleString()}
            </Text>{' '}
            Token · 估算成本{' '}
            <Text weight="semibold" mono>
              ¥{microsToYuanString(sessionSummary.totalCostCnyMicros)}
            </Text>{' '}
            · 消耗{' '}
            <Text weight="semibold" mono>
              {sessionSummary.totalChargedPoints.toLocaleString()}
            </Text>{' '}
            点
          </Text>
          <Text size="label" tone="muted" mono>
            {sessionSummary.matchValue}
          </Text>
        </Surface>
      ) : null}

      <section className="gw-panel gw-sticky-actions space-y-4">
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
          pageSize={pageSize}
          total={totalLogs}
          onPageChange={setPage}
          onPageSizeChange={(next) => {
            setPageSize(next);
            setPage(1);
          }}
        />
      </section>

      <InvocationDetailModal
        invocationId={detailId}
        onClose={() => setDetailId(null)}
        onOpenAsyncJob={(jobId) => onJumpToAsyncJobs?.({ jobId })}
      />
    </div>
  );
}
