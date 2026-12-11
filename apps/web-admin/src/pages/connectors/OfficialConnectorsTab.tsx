import {
  CONNECTOR_AUTH_SCOPE_LABELS,
  CONNECTOR_STATUS_LABELS,
  CONNECTOR_TRANSPORT_LABELS,
  type ConnectorDto,
} from '@lingshu/shared';
import {
  AlertDialog,
  Button,
  DataTable,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { Copy, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { adminCapabilityApi } from '../../api/capability-api';
import { ConnectorFormDrawer } from './ConnectorFormDrawer';
import { ConnectorSandboxDrawer } from './ConnectorSandboxDrawer';

interface OfficialConnectorsTabProps {
  readonly connectors: readonly ConnectorDto[];
  readonly loading: boolean;
  readonly error?: string;
  readonly canManage: boolean;
  readonly createTriggerCount: number;
  readonly onRefresh: () => void;
}

/** 管理端「官方连接器」Tab（FR-08：首列 sticky left 中文名+等宽 ID，操作列 sticky right + 紧急下线二次确认） */
export function OfficialConnectorsTab({
  connectors,
  loading,
  error,
  canManage,
  createTriggerCount,
  onRefresh,
}: OfficialConnectorsTabProps) {
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ConnectorDto | null>(null);
  const [sandboxTarget, setSandboxTarget] = useState<ConnectorDto | null>(null);
  const [suspendTarget, setSuspendTarget] = useState<ConnectorDto | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [lastTrigger, setLastTrigger] = useState(createTriggerCount);

  if (createTriggerCount !== lastTrigger) {
    setLastTrigger(createTriggerCount);
    setEditing(null);
    setFormOpen(true);
  }

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return connectors.filter((c) => {
      if (statusFilter !== 'ALL' && c.status !== statusFilter) return false;
      if (!kw) return true;
      return (
        c.name.toLowerCase().includes(kw) ||
        c.slug.toLowerCase().includes(kw) ||
        c.id.toLowerCase().includes(kw)
      );
    });
  }, [connectors, keyword, statusFilter]);

  const handleSync = async (c: ConnectorDto) => {
    setSyncingId(c.id);
    try {
      const updated = await adminCapabilityApi.syncTools(c.id);
      toast.success(`已同步「${c.name}」共 ${updated.toolCount} 个工具`);
      onRefresh();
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
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '紧急下线失败');
    }
  };

  const columns: readonly DataTableColumn<ConnectorDto>[] = [
    {
      key: 'name',
      header: '官方连接器',
      sticky: 'left',
      cell: (row) => (
        <div className="min-w-44 space-y-0.5">
          <Text as="p" size="body" weight="medium" className="truncate">
            {row.name}
          </Text>
          <div className="flex items-center gap-1">
            <Text as="span" size="label" tone="muted" mono>
              {row.slug} · {row.id}
            </Text>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`复制 ${row.name} 标识`}
              onClick={() => {
                void navigator.clipboard?.writeText(row.id).catch(() => {});
                toast.success('已复制连接器标识');
              }}
            >
              <Copy className="h-3 w-3" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ),
    },
    {
      key: 'transport',
      header: '协议类型',
      cell: (row) => <Text size="label">{CONNECTOR_TRANSPORT_LABELS[row.transportType]}</Text>,
    },
    {
      key: 'auth',
      header: '认证模式',
      cell: (row) => <Text size="label">{CONNECTOR_AUTH_SCOPE_LABELS[row.authScope]}</Text>,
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
                <Button
                  type="button"
                  variant="text"
                  size="sm"
                  loading={syncingId === row.id}
                  onClick={() => void handleSync(row)}
                >
                  同步
                </Button>
                {row.status !== 'SUSPENDED_BY_PLATFORM' ? (
                  <Button
                    type="button"
                    variant="danger-outline"
                    size="sm"
                    onClick={() => setSuspendTarget(row)}
                  >
                    紧急下线
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-44">
          <SelectInput
            aria-label="筛选连接器状态"
            value={statusFilter}
            onValueChange={setStatusFilter}
            options={[
              { value: 'ALL', label: '全部状态' },
              { value: 'ACTIVE', label: '已启用' },
              { value: 'DISABLED', label: '已停用 / 草稿' },
              { value: 'SUSPENDED_BY_PLATFORM', label: '平台维护中' },
            ]}
          />
        </div>
        <div className="w-full sm:w-64">
          <TextInput
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索连接器名称或标识…"
            prefixIcon={<Search className="h-4 w-4" aria-hidden="true" />}
            aria-label="搜索官方连接器"
          />
        </div>
      </div>

      <DataTable
        label="官方连接器列表"
        columns={columns}
        rows={filtered}
        getRowKey={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={onRefresh}
        emptyText="暂无官方连接器，点击右上角「新建官方连接器」开始配置。"
      />

      <ConnectorFormDrawer
        open={formOpen}
        onOpenChange={setFormOpen}
        editingConnector={editing}
        onSaved={onRefresh}
      />

      <ConnectorSandboxDrawer
        connector={sandboxTarget}
        open={Boolean(sandboxTarget)}
        onOpenChange={(open) => {
          if (!open) setSandboxTarget(null);
        }}
      />

      <AlertDialog
        open={Boolean(suspendTarget)}
        onOpenChange={(open) => {
          if (!open) setSuspendTarget(null);
        }}
        title="确认紧急下线官方连接器"
        description={`下线后所有正在使用「${suspendTarget?.name ?? ''}」的商家将立即暂停调用该连接器能力，已授权凭证会保留。`}
        confirmLabel="确认紧急下线"
        tone="danger"
        onConfirm={() => void handleConfirmSuspend()}
      />
    </div>
  );
}
