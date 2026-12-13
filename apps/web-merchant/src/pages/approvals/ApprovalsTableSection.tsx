import {
  HITL_APPROVAL_STATUS_LABELS,
  HITL_LEVEL_LABELS,
  type HitlApprovalStatus,
  type HitlApprovalViewDto,
  type StoreId,
} from '@lingshu/shared';
import {
  Button,
  DataTable,
  EmptyState,
  Pagination,
  SelectInput,
  StatusBadge,
  Text,
  TextInput,
  type DataTableColumn,
} from '@lingshu/ui';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import type { StoreSummary } from '../../session/merchant-session';

function formatRemainingTtl(expiresAtIso: string, status: HitlApprovalStatus): { readonly label: string; readonly urgent: boolean } {
  if (status !== 'PENDING') return { label: '—', urgent: false };
  const diffMs = new Date(expiresAtIso).getTime() - Date.now();
  if (diffMs <= 0) return { label: '已超时', urgent: true };
  const mins = Math.ceil(diffMs / 60_000);
  if (mins < 60) return { label: `剩 ${mins} 分钟`, urgent: true };
  const hours = Math.floor(mins / 60);
  return { label: `剩 ${hours} 小时`, urgent: false };
}

function statusTone(status: HitlApprovalStatus): 'orange' | 'green' | 'red' | 'gray' {
  if (status === 'PENDING') return 'orange';
  if (status === 'APPROVED' || status === 'APPROVED_WITH_EDITS') return 'green';
  if (status === 'REJECTED') return 'red';
  return 'gray';
}

export interface ApprovalsTableSectionProps {
  readonly items: readonly HitlApprovalViewDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly loading: boolean;
  readonly mode: 'pending' | 'all' | 'mine';
  readonly isMultiStore: boolean;
  readonly isOwner: boolean;
  readonly stores: readonly StoreSummary[];
  readonly selectedStoreId: string;
  readonly selectedStatus: string;
  readonly keyword: string;
  readonly onStoreChange: (storeId: StoreId | '') => void;
  readonly onStatusChange: (status: HitlApprovalStatus | '') => void;
  readonly onKeywordChange: (val: string) => void;
  readonly onPageChange: (page: number) => void;
  readonly onRefresh: () => void;
  readonly onOpenDetail: (item: HitlApprovalViewDto) => void;
}

/** 审批中心表格区块（支持多店门店筛选、关键词检索、临期倒计时与操作列 sticky 固定） */
export function ApprovalsTableSection(props: ApprovalsTableSectionProps) {
  const columns: DataTableColumn<HitlApprovalViewDto>[] = [
    {
      key: 'title',
      header: '待审操作',
      cell: (row) => (
        <div className="space-y-0.5 min-w-0">
          <Text weight="semibold" size="label" className="block truncate">
            {row.title}
          </Text>
          <Text size="label" tone="muted" className="block truncate">
            {row.actionLabel} · 发起人：{row.requestedByName}
          </Text>
        </div>
      ),
    },
    ...(props.isMultiStore
      ? [
          {
            key: 'storeName',
            header: '所属门店',
            cell: (row: HitlApprovalViewDto) => <Text size="label">{row.storeName ?? '全企业'}</Text>,
          } satisfies DataTableColumn<HitlApprovalViewDto>,
        ]
      : []),
    {
      key: 'agentName',
      header: '数字员工',
      cell: (row) => <Text size="label">{row.agentName}</Text>,
    },
    {
      key: 'level',
      header: '确认等级',
      cell: (row) => (
        <StatusBadge tone={row.level === 'L3_STRONG_APPROVAL' ? 'orange' : 'blue'}>
          {HITL_LEVEL_LABELS[row.level]}
        </StatusBadge>
      ),
    },
    {
      key: 'points',
      header: '预计积分',
      align: 'right',
      numeric: true,
      cell: (row) => (
        <Text size="label" mono>
          {row.estimatedCreditPoints !== null ? `${row.estimatedCreditPoints}` : '—'}
        </Text>
      ),
    },
    {
      key: 'status',
      header: props.mode === 'pending' ? '剩余有效期' : '状态',
      cell: (row) => {
        if (props.mode === 'pending') {
          const ttl = formatRemainingTtl(row.expiresAt, row.status);
          return <StatusBadge tone={ttl.urgent ? 'orange' : 'gray'}>{ttl.label}</StatusBadge>;
        }
        return <StatusBadge tone={statusTone(row.status)}>{HITL_APPROVAL_STATUS_LABELS[row.status]}</StatusBadge>;
      },
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      sticky: 'right',
      cell: (row) => (
        <Button
          type="button"
          variant="text"
          size="sm"
          onClick={() => props.onOpenDetail(row)}
        >
          {row.canDecide && row.status === 'PENDING' ? '立即审批' : '查看详情'}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="w-60">
          <TextInput
            aria-label="搜索审批标题或摘要"
            placeholder="搜索操作标题或摘要…"
            value={props.keyword}
            onChange={(e) => props.onKeywordChange(e.target.value)}
          />
        </div>

        {props.mode !== 'pending' ? (
          <div className="w-40">
            <SelectInput
              aria-label="按审批状态筛选"
              value={props.selectedStatus || '__ALL__'}
              onValueChange={(v) => props.onStatusChange(v === '__ALL__' ? '' : (v as HitlApprovalStatus))}
              options={[
                { value: '__ALL__', label: '全部状态' },
                { value: 'PENDING', label: HITL_APPROVAL_STATUS_LABELS.PENDING },
                { value: 'APPROVED', label: HITL_APPROVAL_STATUS_LABELS.APPROVED },
                { value: 'APPROVED_WITH_EDITS', label: HITL_APPROVAL_STATUS_LABELS.APPROVED_WITH_EDITS },
                { value: 'REJECTED', label: HITL_APPROVAL_STATUS_LABELS.REJECTED },
                { value: 'EXPIRED', label: HITL_APPROVAL_STATUS_LABELS.EXPIRED },
                { value: 'CANCELLED', label: HITL_APPROVAL_STATUS_LABELS.CANCELLED },
              ]}
            />
          </div>
        ) : null}

        {props.isMultiStore && props.isOwner ? (
          <div className="w-44">
            <SelectInput
              aria-label="按门店筛选"
              value={props.selectedStoreId || '__ALL__'}
              onValueChange={(v) => props.onStoreChange(v === '__ALL__' ? '' : (v as StoreId))}
              options={[
                { value: '__ALL__', label: '全部门店' },
                ...props.stores.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
          </div>
        ) : null}

        <Button type="button" variant="secondary" size="sm" onClick={props.onRefresh} disabled={props.loading}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          刷新
        </Button>
      </div>

      {!props.loading && props.items.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 className="h-6 w-6" aria-hidden="true" />}
          title={props.mode === 'pending' ? '当前没有待审批事项' : '暂无审批记录'}
          description={
            props.mode === 'pending'
              ? '所有需要人工确认的经营动作均已处理完毕。'
              : '调整筛选条件或刷新列表查看历史审批记录。'
          }
          action={
            <Button type="button" variant="secondary" size="sm" onClick={props.onRefresh}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              刷新列表
            </Button>
          }
        />
      ) : (
        <DataTable
          label="审批记录列表"
          columns={columns}
          rows={props.items}
          getRowKey={(row) => row.id}
          loading={props.loading}
          emptyText={props.mode === 'pending' ? '当前没有待审批事项' : '暂无审批记录'}
        />
      )}

      {props.total > props.pageSize ? (
        <Pagination
          page={props.page}
          pageSize={props.pageSize}
          total={props.total}
          onPageChange={props.onPageChange}
        />
      ) : null}
    </div>
  );
}
