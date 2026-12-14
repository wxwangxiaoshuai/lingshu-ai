import { OFFICIAL_AI_AGENT_CATALOG, type AdminAgentSessionListItemDto } from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  Pagination,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useCallback, useEffect, useState } from 'react';
import { adminAgentObservabilityApi } from '../../api/agent-observability-api';

const AGENT_FILTER_OPTIONS = [
  { value: 'ALL', label: '全部数字员工' },
  ...Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(([code, meta]) => ({
    value: code,
    label: meta.name,
  })),
];

export function SessionReplayListPanel({
  initialAgentCode,
  initialHasError,
  onSelectSession,
}: {
  readonly initialAgentCode?: string;
  readonly initialHasError?: boolean;
  readonly onSelectSession: (item: AdminAgentSessionListItemDto) => void;
}) {
  const [tenantKeyword, setTenantKeyword] = useState('');
  const [agentCode, setAgentCode] = useState(initialAgentCode || 'ALL');
  const [traceId, setTraceId] = useState('');
  const [filterMode, setFilterMode] = useState<'ALL' | 'ERROR' | 'DELEGATION' | 'HANDOFF'>(
    initialHasError ? 'ERROR' : 'ALL',
  );
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<readonly AdminAgentSessionListItemDto[]>([]);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    if (initialAgentCode) setAgentCode(initialAgentCode);
    if (initialHasError) setFilterMode('ERROR');
  }, [initialAgentCode, initialHasError]);

  const loadSessions = useCallback(async () => {
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1_000);
      const res = await adminAgentObservabilityApi.listSessions({
        tenantKeyword: tenantKeyword.trim() || undefined,
        agentCode: agentCode === 'ALL' ? undefined : agentCode,
        traceId: traceId.trim() || undefined,
        hasError: filterMode === 'ERROR' ? true : undefined,
        hasDelegation: filterMode === 'DELEGATION' ? true : undefined,
        hasHandoff: filterMode === 'HANDOFF' ? true : undefined,
        from: from.toISOString(),
        to: to.toISOString(),
        page,
        pageSize: 20,
      });
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载会话列表失败');
    } finally {
      setLoading(false);
    }
  }, [tenantKeyword, agentCode, traceId, filterMode, page]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const columns: DataTableColumn<AdminAgentSessionListItemDto>[] = [
    {
      key: 'tenantName',
      header: '租户与门店',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body" weight="medium">
            {r.tenantName}
            {r.storeName ? ` · ${r.storeName}` : ''}
          </Text>
          <Text size="label" tone="muted" mono>
            {r.sessionId}
          </Text>
        </div>
      ),
    },
    {
      key: 'title',
      header: '会话主题与数字员工',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body">{r.title}</Text>
          <Text size="label" tone="muted">
            {r.agentName} · 发起人：{r.creatorName}
          </Text>
        </div>
      ),
    },
    {
      key: 'flags',
      header: '协同与状态',
      cell: (r) => (
        <div className="flex flex-wrap items-center gap-1.5">
          {r.hasActiveRun ? <StatusBadge tone="blue">运行中</StatusBadge> : null}
          {r.hasError ? <StatusBadge tone="red">含异常</StatusBadge> : <StatusBadge tone="green">正常</StatusBadge>}
          {r.delegationCount > 0 ? <StatusBadge tone="wathet">协同 {r.delegationCount}</StatusBadge> : null}
          {r.handoffCount > 0 ? <StatusBadge tone="turquoise">交接 {r.handoffCount}</StatusBadge> : null}
        </div>
      ),
    },
    {
      key: 'lastActiveAt',
      header: '最近活跃时间',
      cell: (r) => (
        <Text size="label" tone="muted" className="tabular-nums">
          {new Date(r.lastActiveAt).toLocaleString('zh-CN')}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <Button variant="primary" size="sm" onClick={() => onSelectSession(r)}>
          查看回放
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
        <TextInput
          aria-label="按租户名称搜索"
          placeholder="搜索租户名称或 ID"
          value={tenantKeyword}
          onChange={(e) => {
            setTenantKeyword(e.target.value);
            setPage(1);
          }}
        />
        <SelectInput
          aria-label="按数字员工筛选"
          value={agentCode}
          onValueChange={(val) => {
            setAgentCode(val);
            setPage(1);
          }}
          options={AGENT_FILTER_OPTIONS}
        />
        <SelectInput
          aria-label="按协同与异常筛选"
          value={filterMode}
          onValueChange={(val) => {
            setFilterMode(val as 'ALL' | 'ERROR' | 'DELEGATION' | 'HANDOFF');
            setPage(1);
          }}
          options={[
            { value: 'ALL', label: '全部会话' },
            { value: 'ERROR', label: '仅看含异常' },
            { value: 'DELEGATION', label: '含多员工协同' },
            { value: 'HANDOFF', label: '含跨会话交接' },
          ]}
        />
        <TextInput
          aria-label="按链路追踪 ID 筛选"
          placeholder="输入 Trace ID 精确检索"
          value={traceId}
          onChange={(e) => {
            setTraceId(e.target.value);
            setPage(1);
          }}
        />
        <Button variant="secondary" size="sm" onClick={() => void loadSessions()}>
          查询
        </Button>
      </div>

      {items.length > 0 || loading ? (
        <DataTable
          label="跨租户 Agent 会话列表"
          columns={columns}
          rows={[...items]}
          getRowKey={(r) => r.sessionId}
          loading={loading}
        />
      ) : (
        <EmptyState
          title="未找到匹配的会话记录"
          description="请尝试放宽租户名称、数字员工或异常筛选条件（默认检索近 30 天）。"
        />
      )}

      {total > 20 ? (
        <Pagination page={page} pageSize={20} total={total} onPageChange={setPage} />
      ) : null}
    </div>
  );
}
