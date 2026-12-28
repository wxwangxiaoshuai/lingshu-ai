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
  readonly onRetryDeconstruct: (row: ViralTaskSummaryView) => void;
  readonly onResume: (row: ViralTaskSummaryView) => void;
  readonly onReconcile: (row: ViralTaskSummaryView) => void;
  readonly onInspectPublishItems: (row: ViralTaskSummaryView) => void;
  readonly onPromoteGene: (row: ViralTaskSummaryView) => void;
  readonly onFeed: () => void;
}

/** 创作与发布任务表：全量状态筛选、拆解失败重试、发布明细弹窗与沉淀模板 */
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
      header: '形式与目标平台',
      cell: (row) => <Text size="label">{formatTaskShape(row)}</Text>,
    },
    {
      key: 'compliance',
      header: '合规检查',
      cell: (row) => (
        <StatusBadge tone={row.complianceStatus === 'BLOCKED' ? 'red' : row.complianceStatus === 'WARNING' ? 'orange' : 'green'}>
          {complianceLabel(row.complianceStatus)}
        </StatusBadge>
      ),
    },
    {
      key: 'status',
      header: '当前进度',
      cell: (row) => (
        <StatusBadge
          tone={
            row.status === 'PUBLISHED'
              ? 'green'
              : row.status === 'DECONSTRUCT_FAILED' || row.status === 'FAILED'
                ? 'red'
                : row.status === 'NEED_HUMAN' || row.status === 'NEEDS_RECONCILE' || row.status === 'PARTIAL_SUCCESS'
                  ? 'orange'
                  : 'blue'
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
        const publishCount = row.publishItems?.length ?? 0;
        const blocked =
          props.readOnly ||
          (!props.canPublish && (label === '继续发布' || label === '核实发布状态'));

        return (
          <div className="flex flex-wrap items-center gap-1.5">
            {publishCount > 0 ? (
              <ViralButton size="card" variant="ghost" onClick={() => props.onInspectPublishItems(row)}>
                发布明细 ({publishCount})
              </ViralButton>
            ) : null}
            {row.status === 'PUBLISHED' || row.status === 'PARTIAL_SUCCESS' ? (
              <ViralButton
                size="card"
                variant="ghost"
                disabled={props.readOnly}
                onClick={() => props.onPromoteGene(row)}
              >
                沉淀模板
              </ViralButton>
            ) : null}
            <ViralButton
              size="card"
              variant={label === '编辑与发布' || label === '生成并微调' ? 'primary' : 'secondary'}
              disabled={blocked}
              onClick={() => {
                if (label === '重新拆解') props.onRetryDeconstruct(row);
                else if (label === '继续发布') props.onResume(row);
                else if (label === '核实发布状态') props.onReconcile(row);
                else props.onOpen(row);
              }}
            >
              {label}
            </ViralButton>
          </div>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading level={2} size="viral-section">创作与发布列表</Heading>
        <ViralSelect
          aria-label="按状态筛选任务"
          value={props.statusFilter}
          onValueChange={props.onStatusFilter}
          options={[
            { value: 'all', label: '全部状态' },
            { value: 'READY', label: '待发布' },
            { value: 'DRAFTING', label: '草稿微调中' },
            { value: 'PENDING_APPROVAL', label: '待审批' },
            { value: 'PUBLISHING', label: '发布中' },
            { value: 'NEED_HUMAN', label: '待桌面验证' },
            { value: 'NEEDS_RECONCILE', label: '待核实' },
            { value: 'PUBLISHED', label: '已发布' },
            { value: 'PARTIAL_SUCCESS', label: '部分发布成功' },
            { value: 'DECONSTRUCT_FAILED', label: '拆解失败' },
            { value: 'FAILED', label: '发布失败' },
          ]}
        />
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title={props.statusFilter === 'all' ? '还没有追爆任务' : '当前筛选状态下暂无任务'}
          description="贴一条同行爆款链接或截图，系统会自动拆解结构并结合本店实拍生成多平台草稿。"
          action={
            props.statusFilter !== 'all' ? (
              <ViralButton variant="secondary" onClick={() => props.onStatusFilter('all')}>
                查看全部任务
              </ViralButton>
            ) : (
              <ViralButton variant="primary" disabled={props.readOnly} onClick={props.onFeed}>
                发起追爆
              </ViralButton>
            )
          }
        />
      ) : (
        <DataTable label="追爆任务列表" columns={columns} rows={rows} getRowKey={(r) => r.id} />
      )}
    </div>
  );
}
