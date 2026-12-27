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
import { RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminAgentObservabilityApi } from '../../api/agent-observability-api';
import { resolveAgentDisplay } from './observability-helpers';

const AGENT_FILTER_OPTIONS = [
  { value: 'ALL', label: '全部数字员工' },
  ...Object.entries(OFFICIAL_AI_AGENT_CATALOG).map(([code, meta]) => ({
    value: code,
    label: meta.name,
  })),
];

type FilterMode = 'ALL' | 'ERROR' | 'ACTIVE' | 'DELEGATION' | 'HANDOFF';

export function SessionReplayListPanel({
  initialAgentCode,
  initialToolName,
  initialHasError,
  onClearToolName,
  onResetDrillFilters,
  onSelectSession,
}: {
  readonly initialAgentCode?: string;
  readonly initialToolName?: string;
  readonly initialHasError?: boolean;
  readonly onClearToolName?: () => void;
  readonly onResetDrillFilters?: () => void;
  readonly onSelectSession: (item: AdminAgentSessionListItemDto) => void;
}) {
  const [tenantKeyword, setTenantKeyword] = useState('');
  const [debouncedTenantKw, setDebouncedTenantKw] = useState('');
  const [agentCode, setAgentCode] = useState(initialAgentCode || 'ALL');
  const [toolName, setToolName] = useState(initialToolName || '');
  const [windowDays, setWindowDays] = useState<'1' | '7' | '30'>('30');
  const [traceId, setTraceId] = useState('');
  const [debouncedTraceId, setDebouncedTraceId] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>(initialHasError ? 'ERROR' : 'ALL');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<readonly AdminAgentSessionListItemDto[]>([]);
  const [total, setTotal] = useState(0);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedTenantKw(tenantKeyword.trim());
      setDebouncedTraceId(traceId.trim());
    }, 280);
    return () => window.clearTimeout(timer);
  }, [tenantKeyword, traceId]);

  useEffect(() => {
    setAgentCode(initialAgentCode || 'ALL');
    setToolName(initialToolName || '');
    setFilterMode(initialHasError ? 'ERROR' : 'ALL');
    setPage(1);
  }, [initialAgentCode, initialToolName, initialHasError]);

  const loadSessions = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const to = new Date();
      const from = new Date(to.getTime() - Number(windowDays) * 24 * 60 * 60 * 1_000);
      const res = await adminAgentObservabilityApi.listSessions({
        tenantKeyword: debouncedTenantKw || undefined,
        agentCode: agentCode === 'ALL' ? undefined : agentCode,
        toolName: toolName.trim() || undefined,
        traceId: debouncedTraceId || undefined,
        hasError: filterMode === 'ERROR' ? true : undefined,
        hasActiveRun: filterMode === 'ACTIVE' ? true : undefined,
        hasDelegation: filterMode === 'DELEGATION' ? true : undefined,
        hasHandoff: filterMode === 'HANDOFF' ? true : undefined,
        from: from.toISOString(),
        to: to.toISOString(),
        page,
        pageSize: 20,
      });
      if (seq !== reqSeqRef.current) return;
      setItems(res.items);
      setTotal(res.total);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      toast.error(err instanceof Error ? err.message : '加载会话列表失败');
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [debouncedTenantKw, agentCode, toolName, windowDays, debouncedTraceId, filterMode, page]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const handleReset = () => {
    setTenantKeyword('');
    setDebouncedTenantKw('');
    setAgentCode('ALL');
    setToolName('');
    setWindowDays('30');
    setTraceId('');
    setDebouncedTraceId('');
    setFilterMode('ALL');
    setPage(1);
    onResetDrillFilters?.();
  };

  const columns: DataTableColumn<AdminAgentSessionListItemDto>[] = [
    {
      key: 'tenantName',
      header: '租户与门店',
      cell: (r) => (
        <div className="space-y-0.5">
          <div>
            <Text size="body" weight="medium">
              {r.tenantName}
              {r.storeName ? ` · ${r.storeName}` : ''}
            </Text>
          </div>
          <div>
            <Text size="label" tone="muted" mono>
              {r.sessionId}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'title',
      header: '会话主题与数字员工',
      cell: (r) => {
        const meta = resolveAgentDisplay(r.agentCode, r.agentName);
        return (
          <div className="space-y-0.5">
            <div>
              <Text size="body">{r.title}</Text>
            </div>
            <div>
              <Text size="label" tone="muted">
                {meta.displayName} · 发起人：{r.creatorName}
              </Text>
            </div>
          </div>
        );
      },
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
        <Button
          variant="secondary"
          size="sm"
          aria-label={`查看「${r.title}」会话回放`}
          onClick={() => onSelectSession(r)}
        >
          查看回放
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-6">
        <TextInput
          name="tenantKeyword"
          autoComplete="off"
          aria-label="按租户名称搜索"
          placeholder="搜索租户名称或 ID…"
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
          aria-label="按时间范围筛选"
          value={windowDays}
          onValueChange={(val) => {
            setWindowDays(val as '1' | '7' | '30');
            setPage(1);
          }}
          options={[
            { value: '1', label: '近 24 小时' },
            { value: '7', label: '近 7 天' },
            { value: '30', label: '近 30 天' },
          ]}
        />
        <SelectInput
          aria-label="按状态与协同筛选"
          value={filterMode}
          onValueChange={(val) => {
            setFilterMode(val as FilterMode);
            setPage(1);
          }}
          options={[
            { value: 'ALL', label: '全部会话' },
            { value: 'ERROR', label: '仅看含异常' },
            { value: 'ACTIVE', label: '仅看运行中' },
            { value: 'DELEGATION', label: '含多员工协同' },
            { value: 'HANDOFF', label: '含跨会话交接' },
          ]}
        />
        <TextInput
          name="traceId"
          autoComplete="off"
          spellCheck={false}
          aria-label="按链路追踪 ID 筛选"
          placeholder="Trace ID 精确检索…"
          value={traceId}
          onChange={(e) => {
            setTraceId(e.target.value);
            setPage(1);
          }}
        />
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void loadSessions()}>
            查询
          </Button>
          <Button variant="ghost" size="sm" onClick={handleReset}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            重置
          </Button>
        </div>
      </div>

      {toolName ? (
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone="blue">已按工具筛选：{toolName}</StatusBadge>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setToolName('');
              setPage(1);
              onClearToolName?.();
            }}
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            清除工具条件
          </Button>
        </div>
      ) : null}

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
          description="请尝试放宽租户名称、数字员工、工具名或时间范围筛选条件。"
        />
      )}

      {total > 20 ? (
        <Pagination page={page} pageSize={20} total={total} onPageChange={setPage} />
      ) : null}
    </div>
  );
}
