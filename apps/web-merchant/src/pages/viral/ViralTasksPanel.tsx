import { VIRAL_SOURCE_TYPE_LABELS, VIRAL_TASK_STATUS_LABELS, type ViralSourceType, type ViralTaskStatus } from '@lingshu/shared';
import { DataTable, EmptyState, Heading, StatusBadge, Text, ViralButton, ViralSelect, type DataTableColumn } from '@lingshu/ui';
import type { ViralTaskSummaryView } from '../../api/viral';
import { complianceLabel, formatTaskShape, taskActionLabel } from './viral-page-helpers';

export interface ViralTasksPanelProps {
  readonly tasks: readonly ViralTaskSummaryView[];
  readonly storeNames: Readonly<Record<string, string>>;
  readonly showStore: boolean;
  readonly statusFilter: string;
  readonly readOnly: boolean;
  readonly canPublish: boolean;
  readonly onStatusFilter: (value: string) => void;
  readonly onOpen: (row: ViralTaskSummaryView) => void;
  readonly onResume: (row: ViralTaskSummaryView) => void;
  readonly onReconcile: (row: ViralTaskSummaryView) => void;
  readonly onFeed: () => void;
}

/** 追爆任务表：门店、形态、合规、状态与右侧固定操作列 */
export function ViralTasksPanel(props: ViralTasksPanelProps) {
  const rows = props.tasks.filter((row) => props.statusFilter === 'all' || row.status === props.statusFilter);
  const columns: readonly DataTableColumn<ViralTaskSummaryView>[] = [
    {
      key: 'title',
      header: '追爆任务',
      cell: (row) => (
        <div className="flex flex-col gap-0.5">
          <Text weight="medium">{row.title}</Text>
          <Text size="label" tone="muted">
            来源：{VIRAL_SOURCE_TYPE_LABELS[row.sourceType as ViralSourceType] ?? '手动发起'}
            {row.contentFormat ? ` · ${formatTaskShape(row).split(' · ')[0]}` : ''}
          </Text>
        </div>
      ),
    },
    ...(props.showStore
      ? [{
          key: 'store',
          header: '归属门店',
          cell: (row: ViralTaskSummaryView) => <Text>{props.storeNames[row.storeId] ?? '本店'}</Text>,
        }]
      : []),
    {
      key: 'shape',
      header: '形态与目标平台',
      cell: (row) => <Text size="label">{formatTaskShape(row)}</Text>,
    },
    {
      key: 'compliance',
      header: '合规态',
      cell: (row) => (
        <StatusBadge tone={row.complianceStatus === 'BLOCKED' ? 'red' : row.complianceStatus === 'WARNING' ? 'orange' : 'green'}>
          {complianceLabel(row.complianceStatus)}
        </StatusBadge>
      ),
    },
    {
      key: 'status',
      header: '当前状态',
      cell: (row) => (
        <StatusBadge
          tone={
            row.status === 'PUBLISHED' ? 'green' : row.status === 'NEED_HUMAN' || row.status === 'NEEDS_RECONCILE' ? 'orange' : 'blue'
          }
        >
          {VIRAL_TASK_STATUS_LABELS[row.status as ViralTaskStatus] ?? '处理中'}
        </StatusBadge>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (row) => {
        const label = taskActionLabel(row);
        const blocked = props.readOnly || (!props.canPublish && (label === '继续发布' || label === '核实发布状态'));
        return (
          <ViralButton
            size="card"
            variant={label === '微调并发布' ? 'primary' : 'secondary'}
            disabled={blocked}
            onClick={() => {
              if (label === '继续发布') props.onResume(row);
              else if (label === '核实发布状态') props.onReconcile(row);
              else props.onOpen(row);
            }}
          >
            {label}
          </ViralButton>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">最近任务</Heading>
        <ViralSelect
          aria-label="筛选任务"
          value={props.statusFilter}
          onValueChange={props.onStatusFilter}
          options={[
            { value: 'all', label: '全部状态' },
            { value: 'READY', label: '待微调' },
            { value: 'NEED_HUMAN', label: '需桌面验证' },
            { value: 'NEEDS_RECONCILE', label: '待核实' },
          ]}
        />
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title="还没有追爆任务"
          description="投喂一条同城爆款链接或口播文，系统将自动拆解结构并融合门店实拍素材生成多平台差异化草稿。"
          action={
            <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onFeed}>
              发起追爆
            </ViralButton>
          }
        />
      ) : (
        <DataTable label="追爆任务列表" columns={columns} rows={rows} getRowKey={(r) => r.id} />
      )}
    </div>
  );
}
