import type { LeadId, LeadListItemDto } from '@lingshu/shared';
import { Button, Checkbox, StatusBadge, Text, type DataTableColumn } from '@lingshu/ui';
import {
  formatFollowUpLabel,
  formatHandoffStateLabel,
  formatRelativeActiveTime,
  STATUS_TONE,
} from './lead-ui-helpers';

export interface BuildLeadColumnsOptions {
  readonly canBatch: boolean;
  readonly canHandoff: boolean;
  readonly showStore: boolean;
  readonly currentItems: readonly LeadListItemDto[];
  readonly selectedIds: ReadonlySet<LeadId>;
  readonly onToggleAll: (checked: boolean) => void;
  readonly onToggleOne: (id: LeadId, checked: boolean) => void;
  readonly onOpenDetail: (id: LeadId) => void;
  readonly onRetryHandoff: (lead: LeadListItemDto) => void;
}

export function buildLeadTableColumns(opts: BuildLeadColumnsOptions): DataTableColumn<LeadListItemDto>[] {
  const {
    canBatch,
    canHandoff,
    showStore,
    currentItems,
    selectedIds,
    onToggleAll,
    onToggleOne,
    onOpenDetail,
    onRetryHandoff,
  } = opts;

  const allChecked = currentItems.length > 0 && currentItems.every((item) => selectedIds.has(item.id));
  const someChecked = !allChecked && currentItems.some((item) => selectedIds.has(item.id));

  return [
    ...(canBatch
      ? [
          {
            key: 'select',
            header: (
              <Checkbox
                aria-label="全选当前页线索"
                checked={allChecked ? true : someChecked ? 'indeterminate' : false}
                onCheckedChange={(checked) => onToggleAll(checked === true)}
              />
            ),
            sticky: 'left' as const,
            cell: (r: LeadListItemDto) => (
              <Checkbox
                aria-label={`选择线索 ${r.customerName}`}
                checked={selectedIds.has(r.id)}
                onCheckedChange={(checked) => onToggleOne(r.id, checked === true)}
              />
            ),
          },
        ]
      : []),
    {
      key: 'customer',
      header: '客户',
      cell: (r) => (
        <div className="space-y-0.5">
          <Text size="body" weight="medium" as="div">{r.customerName}</Text>
          <Text size="label" tone="muted" mono as="div">
            {r.phoneMasked ?? r.contactNote ?? '无联系方式'}
          </Text>
        </div>
      ),
    },
    {
      key: 'source',
      header: '来源与意向词',
      cell: (r) => (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Text size="label">{r.firstTouchChannelLabel}</Text>
            {r.touchpointCount > 1 ? (
              <Text size="label" tone="muted">· {r.touchpointCount} 次互动</Text>
            ) : null}
          </div>
          {r.lastTouchIntentTag || r.firstTouchIntentTag ? (
            <Text size="label" tone="muted" as="div">
              {r.lastTouchIntentTag ?? r.firstTouchIntentTag}
            </Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'intentLevel',
      header: '意向',
      cell: (r) =>
        r.intentLevel === 'A' ? (
          <StatusBadge tone="orange">{r.intentLevelLabel}</StatusBadge>
        ) : (
          <Text size="label" tone="muted">{r.intentLevelLabel}</Text>
        ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (r) => <StatusBadge tone={STATUS_TONE[r.status]}>{r.statusLabel}</StatusBadge>,
    },
    {
      key: 'handoff',
      header: '数字员工承接',
      cell: (r) => (
        <div className="space-y-0.5">
          {r.handoffState === 'DEGRADED' ? (
            <StatusBadge tone="orange">{formatHandoffStateLabel(r.handoffState)}</StatusBadge>
          ) : (
            <Text size="label" tone={r.handoffState === 'COMPLETED' ? 'default' : 'muted'}>
              {formatHandoffStateLabel(r.handoffState)}
            </Text>
          )}
          {r.handoffTargetAgentName ? (
            <Text size="label" tone="muted" as="div">{r.handoffTargetAgentName}</Text>
          ) : null}
        </div>
      ),
    },
    {
      key: 'nextFollowUpAt',
      header: '下次跟进',
      cell: (r) => {
        if (!r.nextFollowUpAt) return <Text size="label" tone="muted">—</Text>;
        const isActive = r.status === 'NEW' || r.status === 'CONTACTING' || r.status === 'QUALIFIED';
        const isOverdue = isActive && new Date(r.nextFollowUpAt).getTime() <= Date.now();
        const label = formatFollowUpLabel(r.nextFollowUpAt);
        return isOverdue ? (
          <StatusBadge tone="orange">已逾期 · {label}</StatusBadge>
        ) : (
          <Text size="label" mono>{label}</Text>
        );
      },
    },
    {
      key: 'lastTouchAt',
      header: '最近活跃',
      cell: (r) => (
        <Text size="label" tone="muted" mono title={new Date(r.lastTouchAt).toLocaleString('zh-CN')}>
          {formatRelativeActiveTime(r.lastTouchAt)}
        </Text>
      ),
    },
    {
      key: 'assignee',
      header: '跟进人',
      cell: (r) => <Text size="label">{r.assigneeName ?? '未指派'}</Text>,
    },
    ...(showStore
      ? [{ key: 'store', header: '归属门店', cell: (r: LeadListItemDto) => <Text size="label">{r.storeName}</Text> }]
      : []),
    {
      key: 'actions',
      header: '操作',
      sticky: 'right',
      cell: (r) => (
        <div className="flex items-center gap-1">
          <Button size="sm" variant="text" onClick={() => onOpenDetail(r.id)}>
            详情
          </Button>
          {canHandoff && r.handoffState === 'DEGRADED' ? (
            <Button size="sm" variant="text" onClick={() => onRetryHandoff(r)}>
              重派
            </Button>
          ) : null}
        </div>
      ),
    },
  ];
}
