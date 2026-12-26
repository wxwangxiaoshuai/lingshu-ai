import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DESKTOP_OS_LABELS,
  type AdminDesktopDeviceListItemDto,
  type AdminDesktopDeviceListQuery,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  MetricCapsule,
  OpsEntityCell,
  OpsStateDot,
  PageContainer,
  PageSkeleton,
  Pagination,
  SelectInput,
  Text,
  TextInput,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { adminDesktopApi } from '../../api/desktop-nodes-api';
import { useAdminSession } from '../../session/admin-session';
import { formatDateTime } from '../tenant-labels';
import { DesktopDeviceDetailModal } from './DesktopDeviceDetailModal';
import { DesktopForceUnbindDialog } from './DesktopForceUnbindDialog';

type ListQuery = {
  q: string;
  status: AdminDesktopDeviceListQuery['status'];
  paused: AdminDesktopDeviceListQuery['paused'];
  platform?: 'macos' | 'windows';
  appVersion?: string;
  attention?: AdminDesktopDeviceListQuery['attention'];
  page: number;
};

function readQuery(sp: URLSearchParams): ListQuery {
  const status = sp.get('status');
  const paused = sp.get('paused');
  const platform = sp.get('platform');
  const attention = sp.get('attention');
  return {
    q: sp.get('q') ?? '',
    status: status === 'online' || status === 'offline' ? status : 'all',
    paused: paused === 'paused' || paused === 'active' ? paused : 'all',
    platform: platform === 'macos' || platform === 'windows' ? platform : undefined,
    appVersion: sp.get('appVersion') ?? undefined,
    attention:
      attention === 'queued' || attention === 'running' || attention === 'login_expired' || attention === 'need_human'
        ? attention
        : undefined,
    page: Math.max(1, Number(sp.get('page') ?? '1') || 1),
  };
}

function writeQuery(query: ListQuery): URLSearchParams {
  const sp = new URLSearchParams();
  if (query.q) sp.set('q', query.q);
  if (query.status !== 'all') sp.set('status', query.status);
  if (query.paused !== 'all') sp.set('paused', query.paused);
  if (query.platform) sp.set('platform', query.platform);
  if (query.appVersion) sp.set('appVersion', query.appVersion);
  if (query.attention) sp.set('attention', query.attention);
  if (query.page > 1) sp.set('page', String(query.page));
  return sp;
}

export function DesktopNodesPage() {
  const session = useAdminSession();
  const canUnbind = session.permissions.includes('admin.tenants.manage');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useMemo(() => readQuery(searchParams), [searchParams]);
  const [draftQ, setDraftQ] = useState(query.q);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [unbindOpen, setUnbindOpen] = useState(false);
  const [unbindLoading, setUnbindLoading] = useState(false);
  const [unbindError, setUnbindError] = useState<string | null>(null);

  const fleet = useQuery({ queryKey: ['admin-desktop-fleet'], queryFn: () => adminDesktopApi.getFleetSummary() });
  const list = useQuery({
    queryKey: ['admin-desktop-devices', query],
    queryFn: () => adminDesktopApi.listDevices({ ...query, pageSize: 20 }),
  });
  const detail = useQuery({
    queryKey: ['admin-desktop-device', detailId],
    queryFn: () => adminDesktopApi.getDeviceDetail(detailId!),
    enabled: Boolean(detailId),
  });

  const apply = (patch: Partial<ListQuery>) => {
    const next = { ...query, ...patch, page: patch.page ?? 1 };
    setSearchParams(writeQuery(next));
  };

  const columns: readonly DataTableColumn<AdminDesktopDeviceListItemDto>[] = [
    {
      key: 'device',
      header: '电脑 / 商家',
      sticky: 'left',
      cell: (row) => (
        <OpsEntityCell
          markName={row.deviceName}
          name={
            <>
              {row.deviceName}
              <Text size="label" tone="muted"> · {row.tenantName}</Text>
            </>
          }
          sub={row.id}
        />
      ),
    },
    { key: 'store', header: '门店', cell: (row) => row.storeName ?? '未指定门店' },
    {
      key: 'os',
      header: '系统与版本',
      cell: (row) => `${DESKTOP_OS_LABELS[row.platform] ?? row.platform} · ${row.appVersion}`,
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <div className="flex flex-col gap-1">
          <OpsStateDot tone={row.status === 'REVOKED' ? 'dim' : row.online ? 'ok' : 'bad'}>
            {row.status === 'REVOKED' ? '已解绑' : row.online ? '在线' : '离线'}
          </OpsStateDot>
          {row.paused ? <OpsStateDot tone="wait">已暂停</OpsStateDot> : null}
        </div>
      ),
    },
    {
      key: 'slots',
      header: '槽位',
      cell: (row) =>
        row.unhealthySlotCount > 0 ? `${row.slotCount} 个，${row.unhealthySlotCount} 个需处理` : `${row.slotCount} 个`,
    },
    {
      key: 'seen',
      header: '最近心跳',
      cell: (row) => <Text size="label" tone="muted" mono>{row.lastSeenAt ? formatDateTime(row.lastSeenAt) : '—'}</Text>,
    },
    {
      key: 'ops',
      header: '操作',
      sticky: 'right',
      cell: (row) => (
        <Button type="button" variant="text" size="sm" onClick={() => setDetailId(row.id)}>
          查看详情
        </Button>
      ),
    },
  ];

  const hasFilters = Boolean(query.q || query.status !== 'all' || query.paused !== 'all' || query.platform || query.appVersion || query.attention);
  const fleetFailed = fleet.isError || list.isError;
  const emptyFleet = !fleet.isPending && (fleet.data?.activeCount ?? 0) === 0 && !hasFilters;

  return (
    <PageContainer
      title="桌面端与节点"
      actions={
        <Button type="button" variant="secondary" onClick={() => { void fleet.refetch(); void list.refetch(); }}>
          刷新
        </Button>
      }
    >
      {fleet.isPending || list.isPending ? (
        <PageSkeleton variant="table" label="正在加载桌面执行端" />
      ) : fleetFailed ? (
        <EmptyState
          title="桌面执行端状态加载失败，请重试。"
          actionLabel="重试"
          onAction={() => { void fleet.refetch(); void list.refetch(); }}
        />
      ) : (
        <div className="admin-ops space-y-4">
          <div className="grid gap-3 md:grid-cols-4">
            <MetricCapsule label="在役电脑" value={String(fleet.data?.activeCount ?? 0)} onClick={() => apply({ status: 'all', paused: 'all', attention: undefined })} />
            <MetricCapsule label="在线" value={String(fleet.data?.onlineCount ?? 0)} active={query.status === 'online'} onClick={() => apply({ status: 'online', attention: undefined })} />
            <MetricCapsule label="离线" value={String(fleet.data?.offlineCount ?? 0)} active={query.status === 'offline'} onClick={() => apply({ status: 'offline', attention: undefined })} />
            <MetricCapsule label="已暂停" value={String(fleet.data?.pausedCount ?? 0)} active={query.paused === 'paused'} onClick={() => apply({ paused: 'paused', attention: undefined })} />
            <MetricCapsule label="待领任务" value={String(fleet.data?.queuedTaskCount ?? 0)} active={query.attention === 'queued'} onClick={() => apply({ attention: 'queued', status: 'all' })} />
            <MetricCapsule label="执行中任务" value={String(fleet.data?.runningTaskCount ?? 0)} active={query.attention === 'running'} onClick={() => apply({ attention: 'running', status: 'all' })} />
            <MetricCapsule label="待登录槽位" value={String(fleet.data?.loginExpiredSlotCount ?? 0)} active={query.attention === 'login_expired'} onClick={() => apply({ attention: 'login_expired', status: 'all' })} />
            <MetricCapsule label="需本机验证槽位" value={String(fleet.data?.needHumanSlotCount ?? 0)} active={query.attention === 'need_human'} onClick={() => apply({ attention: 'need_human', status: 'all' })} />
          </div>

          <form
            className="admin-ops-query"
            onSubmit={(event) => {
              event.preventDefault();
              apply({ q: draftQ.trim() });
            }}
          >
            <div className="admin-ops-search">
              <TextInput
                aria-label="搜索商家、电脑或设备编号"
                placeholder="搜索商家、电脑或设备编号"
                autoComplete="off"
                value={draftQ}
                onChange={(event) => setDraftQ(event.target.value)}
              />
            </div>
            <div className="admin-ops-filter">
              <SelectInput aria-label="在线状态" value={query.status} onValueChange={(value) => apply({ status: value as ListQuery['status'] })} options={[{ value: 'all', label: '全部状态' }, { value: 'online', label: '在线' }, { value: 'offline', label: '离线' }]} />
            </div>
            <div className="admin-ops-filter">
              <SelectInput aria-label="暂停状态" value={query.paused} onValueChange={(value) => apply({ paused: value as ListQuery['paused'] })} options={[{ value: 'all', label: '全部暂停状态' }, { value: 'paused', label: '已暂停' }, { value: 'active', label: '未暂停' }]} />
            </div>
            <div className="admin-ops-filter">
              <SelectInput aria-label="系统" value={query.platform ?? 'all'} onValueChange={(value) => apply({ platform: value === 'macos' || value === 'windows' ? value : undefined })} options={[{ value: 'all', label: '全部系统' }, { value: 'macos', label: 'macOS' }, { value: 'windows', label: 'Windows' }]} />
            </div>
            <div className="admin-ops-filter">
              <SelectInput
                aria-label="客户端版本"
                value={query.appVersion ?? 'all'}
                onValueChange={(value) => apply({ appVersion: value === 'all' ? undefined : value })}
                options={[{ value: 'all', label: '全部版本' }, ...(fleet.data?.appVersions ?? []).map((version) => ({ value: version, label: version }))]}
              />
            </div>
            <Button type="submit" variant="secondary">查询</Button>
          </form>

          {emptyFleet ? (
            <EmptyState title="还没有在役电脑" description="商家完成配对后，电脑会出现在这里。" />
          ) : (list.data?.items.length ?? 0) === 0 && !list.isPending ? (
            <EmptyState title="没有符合条件的电脑" actionLabel="清除筛选" onAction={() => { setDraftQ(''); setSearchParams(new URLSearchParams()); }} />
          ) : (
            <>
              <DataTable
                label="桌面执行端"
                columns={columns}
                rows={list.data?.items ?? []}
                getRowKey={(row) => row.id}
                loading={list.isPending}
                emptyText="没有符合条件的电脑"
              />
              <Pagination
                page={query.page}
                pageSize={20}
                total={list.data?.pagination.total ?? 0}
                onPageChange={(page) => apply({ page })}
              />
            </>
          )}
        </div>
      )}

      <DesktopDeviceDetailModal
        open={Boolean(detailId)}
        detail={detail.data ?? null}
        loading={detail.isPending}
        canUnbind={canUnbind}
        onOpenChange={(open) => { if (!open) setDetailId(null); }}
        onUnbind={() => { setUnbindError(null); setUnbindOpen(true); }}
      />
      <DesktopForceUnbindDialog
        open={unbindOpen}
        deviceName={detail.data?.deviceName ?? ''}
        tenantName={detail.data?.tenantName ?? ''}
        loading={unbindLoading}
        error={unbindError}
        onOpenChange={setUnbindOpen}
        onConfirm={async (reason) => {
          if (!detailId) return;
          setUnbindLoading(true);
          setUnbindError(null);
          try {
            const result = await adminDesktopApi.forceUnbind(detailId, reason);
            toast.success(result.alreadyRevoked ? '该电脑已解绑' : '已紧急解绑');
            setUnbindOpen(false);
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ['admin-desktop-fleet'] }),
              queryClient.invalidateQueries({ queryKey: ['admin-desktop-devices'] }),
              queryClient.invalidateQueries({ queryKey: ['admin-desktop-device', detailId] }),
            ]);
          } catch (err) {
            setUnbindError(err instanceof Error ? err.message : '紧急解绑失败，请重试');
          } finally {
            setUnbindLoading(false);
          }
        }}
      />
    </PageContainer>
  );
}
