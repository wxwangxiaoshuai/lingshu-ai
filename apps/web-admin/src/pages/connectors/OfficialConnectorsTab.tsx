import { AssetIcon } from '@lingshu/ui';
import {
  CONNECTOR_AUTH_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  CONNECTOR_TRANSPORT_LABELS,
  type ConnectorDto,
  type ConnectorStatus,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  Pagination,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';
import { ConnectorFormModal } from './ConnectorFormModal';
import { ConnectorSandboxModal } from './ConnectorSandboxModal';

interface OfficialConnectorsTabProps {
  readonly canManage: boolean;
  readonly createTriggerCount: number;
}

/** 管理端「官方连接器」Tab：后端真分页查询 + 托管凭证/沙箱/上下线治理 */
export function OfficialConnectorsTab({
  canManage,
  createTriggerCount,
}: OfficialConnectorsTabProps) {
  const [connectors, setConnectors] = useState<readonly ConnectorDto[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);

  const [keywordInput, setKeywordInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectorDto | null>(null);
  const [sandboxTarget, setSandboxTarget] = useState<ConnectorDto | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<ConnectorDto | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ConnectorDto | null>(null);
  const [refSummary, setRefSummary] = useState<string | null>(null);

  const loadConnRefs = (conn: ConnectorDto) => {
    setRefSummary(null);
    void adminCapabilityApi
      .getConnectorReferences(conn.id)
      .then((res) => {
        const parts: string[] = [];
        if (res.affectedPresets.length > 0) {
          parts.push(`数字员工：${res.affectedPresets.map((p) => p.agentName).join('、')}`);
        }
        if (res.affectedSkills.length > 0) {
          parts.push(`技能：${res.affectedSkills.map((s) => s.title).join('、')}`);
        }
        setRefSummary(parts.length > 0 ? parts.join('；') : null);
      })
      .catch(() => setRefSummary(null));
  };
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditing(null);
    setFormOpen(true);
  }

  const loadPage = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    try {
      const res = await adminCapabilityApi.listConnectors({
        page,
        pageSize,
        status: statusFilter === 'ALL' ? undefined : (statusFilter as ConnectorStatus),
        keyword: keyword || undefined,
      });
      setConnectors(res.items);
      setTotal(res.pagination?.total ?? res.items.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载官方连接器列表失败');
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, statusFilter, keyword]);

  useEffect(() => {
    void loadPage();
  }, [loadPage]);

  const liveEditing = useMemo(
    () => (editing ? (connectors.find((c) => c.id === editing.id) ?? editing) : null),
    [connectors, editing],
  );

  const handleSync = async (c: ConnectorDto) => {
    setSyncingId(c.id);
    try {
      const updated = await adminCapabilityApi.syncTools(c.id);
      toast.success(`已同步「${c.name}」共 ${updated.toolCount} 个工具`);
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '同步工具目录失败');
    } finally {
      setSyncingId(null);
    }
  };

  const handleConfirmSuspend = async () => {
    if (!suspendTarget) return;
    try {
      await adminCapabilityApi.updateConnector(suspendTarget.id, {
        status: 'SUSPENDED_BY_PLATFORM',
      });
      toast.success(`已紧急下线「${suspendTarget.name}」`);
      setSuspendTarget(null);
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '紧急下线失败');
    }
  };

  const handleRestore = async (c: ConnectorDto) => {
    setRestoringId(c.id);
    try {
      await adminCapabilityApi.updateConnector(c.id, { status: 'ACTIVE' });
      toast.success(`已恢复上线「${c.name}」`);
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复上线失败');
    } finally {
      setRestoringId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await adminCapabilityApi.deleteConnector(deleteTarget.id);
      toast.success(`已删除官方连接器「${deleteTarget.name}」`);
      setDeleteTarget(null);
      void loadPage();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除官方连接器失败');
    }
  };

  const columns: readonly DataTableColumn<ConnectorDto>[] = [
    {
      key: 'name',
      header: '官方连接器',
      sticky: 'left',
      cell: (row) => (
        <div className="flex min-w-52 max-w-64 items-center gap-2.5">
          <Surface
            tone="plain" border="hairline"
            radius="md"
            className="inline-flex size-8 shrink-0 items-center justify-center p-1.5"
          >
            <AssetIcon value={row.icon} fallback="plug" />
          </Surface>
          <div className="min-w-0 space-y-0.5">
            <Text as="p" size="body" weight="medium" className="truncate">
              {row.name}
            </Text>
            <Text as="p" size="label" tone="muted" mono className="truncate">
              {row.slug}
            </Text>
          </div>
        </div>
      ),
    },
    {
      key: 'transport',
      header: '协议类型',
      cell: (row) => (
        <Text size="label">{CONNECTOR_TRANSPORT_LABELS[row.transportType] ?? '已废弃协议'}</Text>
      ),
    },
    {
      key: 'auth',
      header: '认证模式',
      cell: (row) => (
        <div className="space-y-0.5">
          <Text as="p" size="label">{CONNECTOR_AUTH_SCOPE_LABELS[row.authScope]}</Text>
          {row.authScope === 'PLATFORM_SHARED' && row.authType !== 'NONE' ? (
            <Text
              as="p"
              size="label"
              tone={row.credentialStatus === 'CONFIGURED' ? 'muted' : 'warning'}
            >
              {row.credentialStatus === 'CONFIGURED' ? '凭证已托管' : '待配置凭证'}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'tools',
      header: '已同步工具',
      numeric: true,
      cell: (row) => <Text size="label" mono>{row.toolCount}</Text>,
    },
    {
      key: 'meters',
      header: '计费项绑定',
      numeric: true,
      cell: (row) => {
        const boundCount = row.toolsSnapshot.filter((t) => Boolean(t.meterKey)).length;
        return <Text size="label" mono>{boundCount}</Text>;
      },
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <StatusBadge
          tone={
            row.status === 'ACTIVE'
              ? 'green'
              : row.status === 'SUSPENDED_BY_PLATFORM'
                ? 'red'
                : 'gray'
          }
        >
          {CONNECTOR_STATUS_LABELS[row.status]}
        </StatusBadge>
      ),
    },
    ...(canManage
      ? [
          {
            key: 'actions',
            header: '操作',
            sticky: 'right' as const,
            align: 'right' as const,
            cell: (row: ConnectorDto) => (
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => setSandboxTarget(row)}
                >
                  试跑
                </Button>
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setEditing(row);
                    setFormOpen(true);
                  }}
                >
                  编辑
                </Button>
                {row.transportType === 'MCP_STREAMABLE_HTTP' ? (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    loading={syncingId === row.id}
                    onClick={() => void handleSync(row)}
                  >
                    同步
                  </Button>
                ) : null}
                {row.status === 'ACTIVE' ? (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() => {
                      setSuspendTarget(row);
                      loadConnRefs(row);
                    }}
                  >
                    <Text as="span" size="label" tone="danger">紧急下线</Text>
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    loading={restoringId === row.id}
                    onClick={() => void handleRestore(row)}
                  >
                    恢复上线
                  </Button>
                )}
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  onClick={() => {
                    setDeleteTarget(row);
                    loadConnRefs(row);
                  }}
                >
                  <Text as="span" size="label" tone="muted">删除</Text>
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="w-full sm:w-64">
          <TextInput
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                setKeyword(keywordInput.trim());
                setPage(1);
              }
            }}
            placeholder="搜索连接器名称或标识…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索官方连接器"
          />
        </div>
        <div className="w-40">
          <SelectInput
            aria-label="筛选连接器状态"
            value={statusFilter}
            onValueChange={(next) => {
              setStatusFilter(next);
              setPage(1);
            }}
            options={[
              { value: 'ALL', label: '全部状态' },
              { value: 'ACTIVE', label: '已启用' },
              { value: 'DISABLED', label: '已停用 / 草稿' },
              { value: 'SUSPENDED_BY_PLATFORM', label: '平台维护中' },
            ]}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => {
            setKeyword(keywordInput.trim());
            setPage(1);
          }}
        >
          查询
        </Button>
        {keyword || statusFilter !== 'ALL' ? (
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => {
              setKeywordInput('');
              setKeyword('');
              setStatusFilter('ALL');
              setPage(1);
            }}
          >
            重置
          </Button>
        ) : null}
        <Text size="label" tone="muted" className="ml-auto">
          共 {total} 个连接器
        </Text>
      </div>

      <DataTable
        label="官方连接器列表"
        columns={columns}
        rows={connectors}
        getRowKey={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadPage()}
        emptyText="暂无官方连接器，点击右上角「新建官方连接器」开始配置。"
      />

      {total > 0 ? (
        <Pagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
        />
      ) : null}

      <ConnectorFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        editingConnector={liveEditing}
        onSaved={() => void loadPage()}
      />

      <ConnectorSandboxModal
        connector={sandboxTarget}
        open={Boolean(sandboxTarget)}
        onOpenChange={(open) => {
          if (!open) setSandboxTarget(null);
        }}
      />

      <AlertDialog
        open={Boolean(suspendTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setSuspendTarget(null);
            setRefSummary(null);
          }
        }}
        title="确认紧急下线官方连接器"
        description={
          refSummary
            ? `连接器「${suspendTarget?.name ?? ''}」当前存在引用（${refSummary}）。下线后将自动清理关联引用，所有商家立即暂停调用，已授权凭证会保留。`
            : `下线后所有正在使用「${suspendTarget?.name ?? ''}」的商家将立即暂停调用该连接器能力，已授权凭证会保留。`
        }
        confirmLabel={refSummary ? '解除引用并紧急下线' : '确认紧急下线'}
        tone="danger"
        onConfirm={() => void handleConfirmSuspend()}
      />

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
            setRefSummary(null);
          }
        }}
        title="确认删除官方连接器"
        description={
          refSummary
            ? `连接器「${deleteTarget?.name ?? ''}」当前存在引用（${refSummary}）。删除后将自动解除所有引用且商家端不可见，此操作不可恢复。`
            : `删除「${deleteTarget?.name ?? ''}」后，商家端将不再可见且依赖该连接器的技能无法调用，此操作不可恢复。`
        }
        confirmLabel={refSummary ? '解除引用并删除' : '确认删除'}
        tone="danger"
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}
