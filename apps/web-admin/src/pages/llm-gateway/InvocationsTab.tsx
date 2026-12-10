import { useCallback, useEffect, useState } from 'react';
import { MODEL_BILLING_MODE_LABELS, type ModelBillingMode } from '@lingshu/shared/model-runtime';
import { microsToYuanString } from '@lingshu/shared/money';
import {
  Button,
  Card,
  DataTable,
  InlineCallout,
  Pagination,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Tag,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminModelGatewayApi, type AdminInvocationSummaryDto } from '../../api/model-gateway-api';
import { InvocationDetailDrawer } from './InvocationDetailDrawer';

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

function formatModelDisplayName(modelKey: string): string {
  return modelKey.split('.').slice(2).join('.') || modelKey;
}

export interface InvocationsTabProps {
  readonly onJumpToAsyncJobs?: (opts?: { activeOnly?: boolean; jobId?: string }) => void;
}

/** Tab 2：调用明细（独立一屏高密度日志排查：单行水平筛选条 + 分页明细表 + 详情抽屉） */
export function InvocationsTab({ onJumpToAsyncJobs }: InvocationsTabProps) {
  const [windowKey, setWindowKey] = useState<'24h' | '7d' | '30d'>('24h');
  const [trafficSource, setTrafficSource] = useState<'all' | 'merchant' | 'platform'>('all');
  const [capabilityFilter, setCapabilityFilter] = useState('__all__');
  const [billingModeFilter, setBillingModeFilter] = useState<'__all__' | ModelBillingMode>('__all__');
  const [traceFilter, setTraceFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);

  const [logs, setLogs] = useState<readonly AdminInvocationSummaryDto[]>([]);
  const [totalLogs, setTotalLogs] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const lRes = await adminModelGatewayApi.listInvocations({
        page,
        pageSize,
        window: windowKey,
        trafficSource,
        capabilityFamily: capabilityFilter === '__all__' ? undefined : capabilityFilter,
        billingMode: billingModeFilter === '__all__' ? undefined : billingModeFilter,
        traceId: traceFilter.trim() || undefined,
      });
      setLogs(lRes.items);
      setTotalLogs(lRes.pagination.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载模型调用明细失败');
    } finally {
      setLoading(false);
    }
  }, [windowKey, trafficSource, capabilityFilter, billingModeFilter, page, pageSize, traceFilter]);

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
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Text size="label">
              {r.profileDisplayName
                ? r.profileArchived
                  ? `${r.profileDisplayName}（已归档）`
                  : r.profileDisplayName
                : r.profileKey ?? '指定模型'}
            </Text>
            {r.resolvedTier ? (
              <Tag tone={r.resolvedTier === 'pro' ? 'blue' : 'gray'}>
                {r.resolvedTier === 'pro' ? '旗舰' : '极速'}
              </Tag>
            ) : null}
          </div>
          {r.profileKey ? (
            <div>
              <Text size="label" tone="muted" mono>
                {r.profileKey}
              </Text>
            </div>
          ) : null}
        </div>
      ),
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
      header: '总耗时',
      numeric: true,
      cell: (r) => <Text size="label" mono>{r.totalLatencyMs} ms</Text>,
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SegmentedControl
            aria-label="调用明细时间窗"
            size="sm"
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
            aria-label="调用明细流量来源"
            size="sm"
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

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-36 shrink-0">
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
          <div className="w-36 shrink-0">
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
          <div className="w-56 shrink-0">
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
          <Button type="button" variant="secondary" size="sm" onClick={() => void loadData()}>
            刷新
          </Button>
        </div>
      </div>

      {error ? <InlineCallout tone="error">{error}</InlineCallout> : null}

      <Card padding="md" className="space-y-4">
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
      </Card>

      <InvocationDetailDrawer
        invocationId={detailId}
        onClose={() => setDetailId(null)}
        onOpenAsyncJob={(jobId) => onJumpToAsyncJobs?.({ jobId })}
      />
    </div>
  );
}
