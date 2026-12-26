import {
  DESKTOP_OS_LABELS,
  type AdminDesktopDeviceDetailDto,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  Modal,
  OpsKvRow,
  OpsStateDot,
  Text,
  type DataTableColumn,
} from '@lingshu/ui';
import { formatDateTime } from '../tenant-labels';

const SLOT_COLUMNS: readonly DataTableColumn<AdminDesktopDeviceDetailDto['slots'][number]>[] = [
  { key: 'platform', header: '平台', cell: (row) => row.platformLabel },
  { key: 'account', header: '账号', cell: (row) => row.accountLabel },
  { key: 'purpose', header: '用途', cell: (row) => row.purposeLabel },
  {
    key: 'health',
    header: '健康',
    cell: (row) => (
      <OpsStateDot tone={row.health === 'READY' ? 'ok' : row.health === 'BUSY' ? 'wait' : 'bad'}>
        {row.healthLabel}
      </OpsStateDot>
    ),
  },
];

const EXEC_COLUMNS: readonly DataTableColumn<AdminDesktopDeviceDetailDto['recentExecutions'][number]>[] = [
  { key: 'title', header: '任务', cell: (row) => row.taskTitle },
  { key: 'action', header: '动作', cell: (row) => row.actionLabel },
  { key: 'status', header: '状态', cell: (row) => row.statusLabel },
  { key: 'error', header: '失败原因', cell: (row) => row.errorMessage ?? '—' },
  {
    key: 'time',
    header: '时间',
    cell: (row) => <Text size="label" tone="muted" mono>{formatDateTime(row.finishedAt ?? row.createdAt)}</Text>,
  },
];

export function DesktopDeviceDetailModal(props: {
  readonly open: boolean;
  readonly detail: AdminDesktopDeviceDetailDto | null;
  readonly loading: boolean;
  readonly canUnbind: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onUnbind: () => void;
}) {
  const detail = props.detail;
  const revoked = detail?.status === 'REVOKED';
  return (
    <Modal
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={detail?.deviceName ?? '电脑详情'}
      size="lg"
      footer={
        props.canUnbind && detail && !revoked ? (
          <Button type="button" variant="danger-outline" onClick={props.onUnbind}>
            紧急解绑
          </Button>
        ) : null
      }
    >
      {props.loading || !detail ? (
        <Text tone="muted">正在加载电脑详情</Text>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1">
            <OpsKvRow label="商家" value={detail.tenantName} />
            <OpsKvRow label="门店" value={detail.storeName ?? '未指定门店'} />
            <OpsKvRow label="系统" value={`${DESKTOP_OS_LABELS[detail.platform] ?? detail.platform} ${detail.osVersion}`} />
            <OpsKvRow label="版本" value={detail.appVersion} mono />
            <OpsKvRow
              label="状态"
              value={
                revoked
                  ? '已解绑'
                  : `${detail.online ? '在线' : '离线'}${detail.paused ? ' · 已暂停' : ''}`
              }
            />
            <OpsKvRow label="最近心跳" value={detail.lastSeenAt ? formatDateTime(detail.lastSeenAt) : '—'} mono />
            <OpsKvRow label="设备编号" value={detail.id} mono />
          </div>
          <DataTable
            label="账号槽位"
            columns={SLOT_COLUMNS}
            rows={detail.slots}
            getRowKey={(row) => row.id}
            emptyText="这台电脑还没有账号槽位"
          />
          <DataTable
            label="最近任务"
            columns={EXEC_COLUMNS}
            rows={detail.recentExecutions}
            getRowKey={(row) => row.id}
            emptyText="还没有执行记录"
          />
        </div>
      )}
    </Modal>
  );
}
